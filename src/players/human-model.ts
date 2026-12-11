import type {
  PlayerActionIntent,
  PlayerLearningState,
  PlayerProfile,
  VisibleEntity,
  VisibleObservation,
} from "./types.js";

function createPrng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createInitialLearningState(
  profile: PlayerProfile,
): PlayerLearningState {
  return {
    profileId: profile.id,
    attemptsCompleted: 0,
    patternFamiliarity: {},
    adaptationLevel: 0,
  };
}

/**
 * Game-agnostic human-like controller built around an expert-capable
 * unified planner (dodging, trajectory prediction, combat alignment,
 * heat/resource management, and positioning) degraded ONLY by realistic
 * human limitations:
 *
 * - Perception reaction delay + jitter (delayed observation ring buffer)
 * - Decision-update cadence (`decisionIntervalMs` — slower cognitive re-planning)
 * - Prediction horizon (`predictionHorizonSec`) & velocity estimation noise
 * - Limited simultaneous threat capacity (`maxSimultaneousThreats` -> overload)
 * - Unfamiliar enemy pattern recognition latency
 * - Aiming/positioning imprecision (`aimImprecisionPx`)
 * - Heat/resource management mastery (`heatManagementSkill`)
 * - Learning and adaptation across repeated attempts (`learningRate`)
 *
 * NO artificial random mistake injection and NO hidden game state.
 */
export class HumanLikeController {
  private readonly rand: () => number;
  private readonly observationBuffer: VisibleObservation[] = [];
  private exploreTargetX: number | null = null;
  private exploreTargetY: number | null = null;
  private exploreRetargetAtMs = 0;
  private lastDecisionAtMs = -9999;
  private lastMoveX: -1 | 0 | 1 = 0;
  private lastMoveY: -1 | 0 | 1 = 0;
  private lastSecondaryPressedMs = -9999;
  private lastSpecialPressedMs = -9999;
  private attemptFocusFactor: number;

  // Per-run diagnostic accumulators
  public overloadTicks = 0;
  public totalTicks = 0;
  public redZoneTicks = 0;
  public familiaritySum = 0;
  public moveTicks = 0;
  public directionReversals = 0;

  constructor(
    public readonly profile: PlayerProfile,
    public readonly learningState: PlayerLearningState,
    seed: number,
  ) {
    this.rand = createPrng(
      seed ^ (learningState.attemptsCompleted * 2654435761),
    );
    const variance = (1 - profile.executionConsistency) * 0.25;
    this.attemptFocusFactor = 1 + (this.rand() * 2 - 1) * variance;
  }

  getMovementEfficiency(): number {
    if (this.moveTicks === 0) return 1;
    const smoothRatio = 1 - this.directionReversals / Math.max(1, this.moveTicks);
    return Number(Math.max(0, Math.min(1, smoothRatio)).toFixed(3));
  }

  getRedZoneRatio(): number {
    if (this.totalTicks === 0) return 0;
    return Number((this.redZoneTicks / this.totalTicks).toFixed(3));
  }

  decide(currentObs: VisibleObservation): PlayerActionIntent {
    this.totalTicks++;
    if (currentObs.player.resourceHighZone) {
      this.redZoneTicks++;
    }

    this.observationBuffer.push(currentObs);
    while (
      this.observationBuffer.length > 1 &&
      currentObs.timestampMs - this.observationBuffer[0]!.timestampMs > 2000
    ) {
      this.observationBuffer.shift();
    }

    // 1. Update pattern familiarity for visible enemies
    const visibleEnemies = currentObs.visibleEntities.filter(
      (e) => e.kind === "enemy",
    );
    let avgFamiliarity = 1.0;
    if (visibleEnemies.length > 0) {
      let sum = 0;
      for (const enemy of visibleEnemies) {
        const key = enemy.visualType;
        const prev = this.learningState.patternFamiliarity[key] ?? 0.1;
        const next = Math.min(
          1.0,
          prev + 0.004 * (0.5 + this.profile.learningRate * 2),
        );
        this.learningState.patternFamiliarity[key] = next;
        sum += prev;
      }
      avgFamiliarity = sum / visibleEnemies.length;
    }
    this.familiaritySum += avgFamiliarity;

    // 2. Count visible threats & detect cognitive overload
    const visibleThreats = currentObs.visibleEntities.filter(
      (e) => e.kind === "bullet" || e.kind === "enemy" || e.kind === "obstacle",
    );
    const overloaded =
      visibleThreats.length > this.profile.maxSimultaneousThreats;
    if (overloaded) {
      this.overloadTicks++;
    }

    // 3. Effective reaction delay (base + jitter + unfamiliarity + overload - learning)
    const learningReduction = 1 - this.learningState.adaptationLevel * 0.3;
    const jitter =
      (this.rand() * 2 - 1) * this.profile.reactionJitterMs * learningReduction;
    const unfamiliarDelay =
      (1 - avgFamiliarity) *
      this.profile.unfamiliarPatternPenaltyMs *
      learningReduction;
    const overloadDelay = overloaded
      ? Math.min(
          260,
          (visibleThreats.length - this.profile.maxSimultaneousThreats) * 32,
        )
      : 0;
    const effectiveReactionDelayMs = Math.max(
      85,
      Math.round(
        (this.profile.reactionDelayMs * learningReduction +
          jitter +
          unfamiliarDelay +
          overloadDelay) *
          this.attemptFocusFactor,
      ),
    );

    // 4. Perceive the delayed observation from the buffer
    const perceivedObs = this.getDelayedObservation(
      currentObs.timestampMs - effectiveReactionDelayMs,
    );
    const px = perceivedObs.player.x;
    const py = perceivedObs.player.y;

    // 5. Attention filter: track only up to maxSimultaneousThreats threats.
    // Skilled players naturally ignore bullets that have already passed behind
    // them (and are moving away) so their attention stays on incoming threats.
    const ignorePassedBullets = this.profile.predictionHorizonSec >= 0.2;
    const trackedThreats = perceivedObs.visibleEntities
      .filter((e) => {
        if (e.kind !== "bullet" && e.kind !== "enemy" && e.kind !== "obstacle") {
          return false;
        }
        if (
          ignorePassedBullets &&
          e.kind === "bullet" &&
          e.x < px - 10 &&
          (e.vx ?? -1) <= 0
        ) {
          return false;
        }
        return true;
      })
      .map((e) => ({
        entity: e,
        dist: Math.hypot(e.x - px, e.y - py),
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, this.profile.maxSimultaneousThreats);

    // 6. Decision cadence: lower-skill players re-plan less frequently, naturally
    // committing slightly longer to previous movement before correcting.
    const effectiveDecisionInterval = Math.max(
      25,
      this.profile.decisionIntervalMs *
        learningReduction *
        (overloaded ? 1.35 : 1.0),
    );

    let moveX: -1 | 0 | 1 = this.lastMoveX;
    let moveY: -1 | 0 | 1 = this.lastMoveY;
    let corneredByBullets = false;

    if (
      currentObs.timestampMs - this.lastDecisionAtMs >=
      effectiveDecisionInterval
    ) {
      this.lastDecisionAtMs = currentObs.timestampMs;

      const aimNoise =
        (this.rand() * 2 - 1) *
        this.profile.aimImprecisionPx *
        learningReduction *
        (overloaded ? 1.35 : 1.0);

      // Compute offensive / positioning goal from personality + skill
      let goalX = perceivedObs.screenWidth * this.profile.preferredXFraction;
      let goalY: number | null = null;

      // Exploratory personality roams across the screen
      if (this.profile.explorationDrive > 0.65) {
        if (
          this.exploreTargetX === null ||
          currentObs.timestampMs >= this.exploreRetargetAtMs
        ) {
          this.exploreTargetX =
            perceivedObs.screenWidth * (0.12 + this.rand() * 0.62);
          this.exploreTargetY =
            34 + this.rand() * (perceivedObs.screenHeight - 90);
          this.exploreRetargetAtMs =
            currentObs.timestampMs + 1300 + this.rand() * 1400;
        }
        goalX = this.exploreTargetX;
        goalY = this.exploreTargetY;
      }

      // Safe pickup pursuit (prioritized when injured or high risk-reward/exploration)
      const visiblePickups = perceivedObs.visibleEntities.filter(
        (e) => e.kind === "pickup" && e.x < perceivedObs.screenWidth * 0.48,
      );
      if (
        visiblePickups.length > 0 &&
        (perceivedObs.player.hp < perceivedObs.player.maxHp ||
          this.profile.explorationDrive > 0.5 ||
          this.profile.riskRewardChase > 0.6)
      ) {
        const pk = visiblePickups[0]!;
        goalX = Math.min(perceivedObs.screenWidth * 0.42, pk.x);
        goalY = pk.y;
      }

      // Target selection: skilled players chain enemies closest in Y for fast kills & Red Zone
      if (goalY === null) {
        const enemiesAhead = trackedThreats
          .filter((t) => t.entity.kind === "enemy" && t.entity.x > px - 6)
          .sort((a, b) => {
            const weight = 0.25 + (1 - this.profile.heatManagementSkill) * 0.75;
            const sA = Math.abs(a.entity.y - py) + a.dist * weight;
            const sB = Math.abs(b.entity.y - py) + b.dist * weight;
            return sA - sB;
          });
        const targetEnemy = enemiesAhead[0]?.entity;
        if (targetEnemy) {
          goalY = targetEnemy.y + aimNoise;
        } else {
          goalY =
            perceivedObs.screenHeight * 0.48 +
            Math.sin(currentObs.timestampMs / 800) * 32;
        }
      }

      // Unified 9-direction predictive planner scaled smoothly by skill parameters:
      // - predictionHorizonSec (0.08s beginner -> 0.40s expert)
      // - velocityEstimationNoise (0.60 beginner -> 0.06 expert)
      // - maxSimultaneousThreats (2 beginner -> 14 expert)
      const candidates: Array<{ mx: -1 | 0 | 1; my: -1 | 0 | 1 }> = [
        { mx: 0, my: 0 },
        { mx: 0, my: -1 },
        { mx: 0, my: 1 },
        { mx: -1, my: 0 },
        { mx: 1, my: 0 },
        { mx: -1, my: -1 },
        { mx: -1, my: 1 },
        { mx: 1, my: -1 },
        { mx: 1, my: 1 },
      ];

      const horizon = Math.min(
        0.44,
        this.profile.predictionHorizonSec *
          (1 + this.learningState.adaptationLevel * 0.2),
      );
      const sampleTimes =
        horizon <= 0.12
          ? [horizon * 0.5, horizon]
          : [horizon * 0.12, horizon * 0.3, horizon * 0.55, horizon * 0.8, horizon];

      const lagSec =
        this.profile.predictionHorizonSec >= 0.2
          ? Math.min(0.18, effectiveReactionDelayMs / 1000)
          : 0;
      const velNoiseScale =
        this.profile.velocityEstimationNoise *
        learningReduction *
        (overloaded ? 1.4 : 1.0);
      const moveSpeed = 172;
      const minY = 24;
      const maxY = perceivedObs.screenHeight - 54;
      const minX = 18;
      const maxX =
        perceivedObs.screenWidth *
        Math.min(0.62, this.profile.preferredXFraction + 0.28);

      // Estimate perceived velocities once per decision tick (with skill-scaled noise)
      const estimatedThreats = trackedThreats.map((t) => {
        const baseVx =
          t.entity.vx ?? (t.entity.kind === "enemy" ? -75 : -125);
        const baseVy = t.entity.vy ?? 0;
        const estVx =
          baseVx * (1 + (this.rand() * 2 - 1) * velNoiseScale);
        const estVy =
          baseVy + (this.rand() * 2 - 1) * 90 * velNoiseScale;
        return { entity: t.entity, estVx, estVy };
      });

      let bestScore = -Infinity;
      let bestMinDist = Infinity;
      let bestCand = candidates[0]!;

      // Safety weight scales with caution & skill; collision avoidance stays primary
      const safetyWeight = 1.0 + (1 - this.profile.riskTolerance) * 0.7;

      for (const cand of candidates) {
        let minClearance = Infinity;
        let safetyPenalty = 0;

        for (const dtStep of sampleTimes) {
          const nx = Math.max(
            minX,
            Math.min(maxX, px + cand.mx * moveSpeed * dtStep),
          );
          const ny = Math.max(
            minY,
            Math.min(maxY, py + cand.my * moveSpeed * dtStep),
          );

          for (const et of estimatedThreats) {
            const totalT = lagSec + dtStep;
            const tx = et.entity.x + et.estVx * totalT;
            const ty = et.entity.y + et.estVy * totalT;
            const hitboxPad =
              et.entity.kind === "obstacle"
                ? 18
                : et.entity.kind === "enemy"
                  ? 16
                  : 12;
            const radius =
              (et.entity.radius ??
                (et.entity.kind === "obstacle"
                  ? 16
                  : et.entity.kind === "enemy"
                    ? 14
                    : 4)) +
              hitboxPad;
            const d = Math.hypot(tx - nx, ty - ny) - radius;
            if (d < minClearance) minClearance = d;
            if (d < 0) {
              const hazardBoost = et.entity.kind === "obstacle" ? 1.6 : 1.0;
              safetyPenalty +=
                (1200 + Math.abs(d) * 60) * safetyWeight * hazardBoost;
            } else if (d < 26) {
              safetyPenalty +=
                (26 - d) * (dtStep <= 0.18 ? 14 : 6) * safetyWeight;
            }
          }
        }

        const evalT = Math.min(0.18, horizon);
        const evalX = Math.max(
          minX,
          Math.min(maxX, px + cand.mx * moveSpeed * evalT),
        );
        const evalY = Math.max(
          minY,
          Math.min(maxY, py + cand.my * moveSpeed * evalT),
        );

        const edgeMargin = Math.min(
          evalY - minY,
          maxY - evalY,
          evalX - minX,
        );
        const edgePenalty = edgeMargin < 16 ? (16 - edgeMargin) * 4 : 0;

        // Smoothness preference: avoid jittery reversals unless dodging
        const reversalPenalty =
          (cand.my !== 0 && cand.my === -this.lastMoveY ? 6 : 0) +
          (cand.mx !== 0 && cand.mx === -this.lastMoveX ? 6 : 0);

        const distToGoalY = Math.abs(evalY - goalY);
        const distToGoalX = Math.abs(evalX - goalX);
        const goalReward = -(distToGoalY * 1.45 + distToGoalX * 0.75);

        const score =
          goalReward -
          safetyPenalty -
          edgePenalty -
          reversalPenalty +
          Math.min(40, minClearance) * 0.8;

        if (score > bestScore) {
          bestScore = score;
          bestMinDist = minClearance;
          bestCand = cand;
        }
      }

      moveX = bestCand.mx;
      moveY = bestCand.my;
      if (bestMinDist < 4 && trackedThreats.length > 0) {
        corneredByBullets = true;
      }
    }

    // Track movement efficiency (purposeful motion vs jittery reversals)
    if (moveX !== 0 || moveY !== 0) {
      this.moveTicks++;
      if (
        (moveY !== 0 && this.lastMoveY !== 0 && moveY === -this.lastMoveY) ||
        (moveX !== 0 && this.lastMoveX !== 0 && moveX === -this.lastMoveX)
      ) {
        this.directionReversals++;
      }
    }
    this.lastMoveX = moveX;
    this.lastMoveY = moveY;

    // 7. Combat & Heat Management
    // Skilled players keep guns hot to enter and sustain the 80-100% Red Zone
    // (+35% fire rate, +25% damage, 2x score) while beginners have execution gaps.
    const fireProb =
      0.45 +
      this.profile.executionConsistency * 0.54 +
      (perceivedObs.player.resourceHighZone
        ? this.profile.heatManagementSkill * 0.1
        : 0);
    const primaryAction =
      this.profile.executionConsistency >= 0.92
        ? true
        : visibleEnemies.length > 0
          ? this.rand() < Math.min(1, fireProb)
          : this.rand() < fireProb * 0.55;

    // Shoulder weapon builds fast heat bursts into Red Zone & clears tough targets
    const secondaryAction =
      perceivedObs.player.secondaryReady &&
      currentObs.timestampMs - this.lastSecondaryPressedMs > 900 &&
      visibleEnemies.length > 0 &&
      this.rand() < this.profile.secondaryUsageRate;
    if (secondaryAction) {
      this.lastSecondaryPressedMs = currentObs.timestampMs;
    }

    // Heat / Overheat Special mastery:
    // - Defensive bullet-cancel when cornered (scales with heatManagementSkill)
    // - Offensive cluster burst when threats >= threshold (scales with personality)
    // - Skilled players deliberately hold 100% Red Zone 2x score until high payoff or danger!
    const defensiveCancel =
      corneredByBullets &&
      this.rand() < 0.25 + this.profile.heatManagementSkill * 0.75;
    const offensiveThreshold =
      this.profile.riskRewardChase > 0.8 ? 4 : 6;
    const offensiveBurst =
      visibleThreats.length >= offensiveThreshold &&
      this.rand() < this.profile.specialUsageRate;
    const lowHpEmergency =
      perceivedObs.player.hp <= 2 &&
      visibleThreats.length >= 3 &&
      this.rand() < 0.4 + this.profile.heatManagementSkill * 0.55;

    const specialAction =
      perceivedObs.player.specialReady &&
      currentObs.timestampMs - this.lastSpecialPressedMs > 1800 &&
      (defensiveCancel || offensiveBurst || lowHpEmergency);
    if (specialAction) {
      this.lastSpecialPressedMs = currentObs.timestampMs;
    }

    return {
      moveX,
      moveY,
      primaryAction,
      secondaryAction,
      specialAction,
      cognitiveMeta: {
        visibleThreatCount: visibleThreats.length,
        trackedThreatCount: trackedThreats.length,
        overloaded,
        effectiveReactionDelayMs,
        familiarityScore: Number(avgFamiliarity.toFixed(3)),
        inHighResourceZone: currentObs.player.resourceHighZone,
      },
    };
  }

  finishAttempt(): void {
    this.learningState.attemptsCompleted += 1;
    const remaining = 1 - this.learningState.adaptationLevel;
    this.learningState.adaptationLevel = Number(
      (
        this.learningState.adaptationLevel +
        remaining * this.profile.learningRate
      ).toFixed(4),
    );
    for (const key of Object.keys(this.learningState.patternFamiliarity)) {
      const cur = this.learningState.patternFamiliarity[key] ?? 0;
      this.learningState.patternFamiliarity[key] = Math.min(
        1.0,
        Number((cur + (1 - cur) * this.profile.learningRate * 0.6).toFixed(4)),
      );
    }
  }

  private getDelayedObservation(targetTimestampMs: number): VisibleObservation {
    for (let i = this.observationBuffer.length - 1; i >= 0; i--) {
      if (this.observationBuffer[i]!.timestampMs <= targetTimestampMs) {
        return this.observationBuffer[i]!;
      }
    }
    return this.observationBuffer[0]!;
  }
}

export function filterVisibleEntities(
  entities: VisibleEntity[],
  screenWidth: number,
  screenHeight: number,
): VisibleEntity[] {
  return entities.filter(
    (e) =>
      e.x >= 0 && e.x <= screenWidth && e.y >= 0 && e.y <= screenHeight,
  );
}
