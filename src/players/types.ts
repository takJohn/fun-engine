import type { ParameterOverrides, StageRole } from "../core/types.js";

/**
 * Visible-only entity representation: strictly limited to what a human player
 * can see on screen (position, rough velocity/radius, visual category).
 * Never exposes hidden internal state such as exact enemy HP, spawn timers,
 * or future scripted patterns.
 */
export interface VisibleEntity {
  id: string;
  kind: "enemy" | "bullet" | "pickup" | "obstacle";
  visualType: string;
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  radius?: number;
}

/**
 * Visible-only snapshot of a single game frame, normalized to what a human
 * player can observe on the screen and HUD.
 */
export interface VisibleObservation {
  timestampMs: number;
  screenWidth: number;
  screenHeight: number;
  player: {
    x: number;
    y: number;
    hp: number;
    maxHp: number;
    resource: number; // e.g., Reactor Heat 0..100
    resourceHighZone: boolean; // e.g., Red Zone 80..100%
    specialReady: boolean; // e.g., 100% Overheat Special Ready
    secondaryReady: boolean; // e.g., Shoulder Weapon off cooldown
  };
  hud: {
    score: number;
    phase: number;
    stageTimeSec: number;
  };
  /** Entities currently visible inside the viewport only. */
  visibleEntities: VisibleEntity[];
  isTerminal: boolean;
  outcome?: "completed" | "failed";
}

/**
 * Game-agnostic action intent emitted by a player controller.
 */
export interface PlayerActionIntent {
  moveX: -1 | 0 | 1;
  moveY: -1 | 0 | 1;
  primaryAction: boolean;
  secondaryAction: boolean;
  specialAction: boolean;
  cognitiveMeta?: {
    visibleThreatCount: number;
    trackedThreatCount: number;
    overloaded: boolean;
    effectiveReactionDelayMs: number;
    familiarityScore: number;
    inHighResourceZone: boolean;
  };
}

export type SkillLevelId = "beginner" | "intermediate" | "expert";
export type PersonalityId = "balanced" | "aggressive" | "cautious" | "exploratory";
export type MotivationArchetype =
  | "learning"
  | "balanced"
  | "mastery"
  | "aggression"
  | "survival"
  | "exploration";

/**
 * Orthogonal Skill Axis: defines cognitive, perceptual, predictive, and motor
 * capabilities — completely independent of personality/playstyle.
 * Lower skill levels emerge naturally from slower perception, shorter
 * prediction horizons, smaller threat-tracking capacity, noisier estimation,
 * and less disciplined resource management (NO artificial random mistake injection).
 */
export interface SkillPreset {
  id: SkillLevelId;
  name: string;
  description: string;
  /** Base perception-to-action delay in milliseconds. */
  reactionDelayMs: number;
  /** Timing jitter on reaction delay (ms). */
  reactionJitterMs: number;
  /** Minimum interval between full tactical re-evaluations (ms). */
  decisionIntervalMs: number;
  /** How far ahead (seconds) the player predicts moving bullets/enemies (0.05..0.40). */
  predictionHorizonSec: number;
  /** Fractional noise on estimating visible entity velocities (0.05 expert .. 0.65 beginner). */
  velocityEstimationNoise: number;
  /** Aiming/positioning imprecision in logical pixels. */
  aimImprecisionPx: number;
  /** Maximum simultaneous threats tracked before cognitive overload. */
  maxSimultaneousThreats: number;
  /** Extra reaction delay (ms) on first encounter with an unfamiliar enemy type. */
  unfamiliarPatternPenaltyMs: number;
  /** Execution consistency [0..1] affecting sustained firing & timing smoothness. */
  executionConsistency: number;
  /** Ability to intentionally manage heat/Red Zone & time Overheat Specials [0..1]. */
  heatManagementSkill: number;
  /** Rate [0..0.4] at which familiarity and adaptation improve across repeated attempts. */
  learningRate: number;
}

/**
 * Orthogonal Personality Axis: defines playstyle, positioning preference,
 * risk appetite, and exploration drive — can be combined with ANY skill level
 * (e.g., beginner-aggressive vs expert-aggressive).
 */
export interface PersonalityPreset {
  id: PersonalityId;
  name: string;
  motivation: MotivationArchetype;
  description: string;
  /** Willingness to stay near danger / push forward [0..1]. */
  riskTolerance: number;
  /** Preferred horizontal lane as a fraction of screen width [0.1..0.55]. */
  preferredXFraction: number;
  /** Tendency to chase high-risk resource bonuses (Red Zone, grazes, pickups) [0..1]. */
  riskRewardChase: number;
  /** Tendency to roam across the playfield [0..1]. */
  explorationDrive: number;
  /** Relative willingness to weave secondary weapons [0..1]. */
  secondaryAffinity: number;
  /** Relative willingness to pop specials offensively vs defensively [0..1]. */
  specialAggression: number;
}

/**
 * Composed player profile combining a SkillPreset and a PersonalityPreset.
 */
export interface PlayerProfile {
  id: string;
  name: string;
  skillTier: SkillLevelId;
  personalityId: PersonalityId;
  motivation: MotivationArchetype;
  description: string;

  // --- Skill parameters (natural cognitive/perceptual/motor limits) ---
  reactionDelayMs: number;
  reactionJitterMs: number;
  decisionIntervalMs: number;
  predictionHorizonSec: number;
  velocityEstimationNoise: number;
  aimImprecisionPx: number;
  maxSimultaneousThreats: number;
  unfamiliarPatternPenaltyMs: number;
  executionConsistency: number;
  heatManagementSkill: number;
  learningRate: number;

  // --- Personality parameters ---
  riskTolerance: number;
  preferredXFraction: number;
  riskRewardChase: number;
  explorationDrive: number;
  secondaryUsageRate: number;
  specialUsageRate: number;
}

export interface PlayerLearningState {
  profileId: string;
  attemptsCompleted: number;
  patternFamiliarity: Record<string, number>;
  adaptationLevel: number;
}

export interface BehavioralRunMetrics {
  attemptNumber: number;
  seed: number;
  score: number;
  survivalSec: number;
  phaseReached: number;
  outcome: "completed" | "failed" | "aborted" | "timeout";
  avgPlayerX: number;
  spatialCoverage: number;
  /** Ratio of net purposeful movement to total oscillation/jitter [0..1]. */
  movementEfficiency: number;
  /** Fraction of active gameplay spent in 80-100% Red Zone [0..1]. */
  redZoneRatio: number;
  primaryActionRate: number;
  secondaryUses: number;
  specialUses: number;
  hitsTaken: number;
  grazes: number;
  overloadRate: number;
  avgFamiliarity: number;
}

export interface NumericDistribution {
  count: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  stdDev: number;
  p25: number;
  p75: number;
}

export interface ProfileDistributionSummary {
  profileId: string;
  profileName: string;
  skillTier: SkillLevelId;
  personalityId: PersonalityId;
  motivation: MotivationArchetype;
  attempts: number;
  /** Fraction of runs that completed/cleared the stage [0..1]. */
  clearRate?: number;
  score: NumericDistribution;
  survivalSec: NumericDistribution;
  phaseReached: NumericDistribution;
  avgPlayerX: NumericDistribution;
  spatialCoverage: NumericDistribution;
  movementEfficiency: NumericDistribution;
  redZoneRatio: NumericDistribution;
  hitsTaken: NumericDistribution;
  specialUses: NumericDistribution;
  overloadRate: NumericDistribution;
  learningScoreDelta: number;
  learningFamiliarityDelta: number;
  runs: BehavioralRunMetrics[];
}

export interface StatisticalComparison {
  metric: string;
  groupA: string;
  groupB: string;
  meanA: number;
  meanB: number;
  /** Cohen's d effect size (|d| >= 0.8 = large effect). */
  cohensD: number;
  /** Approximate Welch t-statistic. */
  welchT: number;
  effectMagnitude: "negligible" | "small" | "medium" | "large";
}

export interface DifferentiationCheck {
  name: string;
  passed: boolean;
  details: string;
}

export interface HumanCalibrationSample {
  id: string;
  gameId: string;
  playerLabel: string;
  selfReportedSkill: SkillLevelId;
  recordedAt: string;
  seed: number;
  metrics: BehavioralRunMetrics;
  notes?: string;
}

export interface StageProgressionAssessment {
  stageRole: StageRole;
  status: "aligned" | "too_punishing" | "too_forgiving" | "mixed";
  diagnostics: string[];
  clearRatesBySkill: {
    beginner?: number;
    intermediate?: number;
    expert?: number;
  };
}

export interface PopulationRunReport {
  id: string;
  gameId: string;
  createdAt: string;
  mode: "simulated" | "browser";
  attemptsPerProfile: number;
  seeds: number[];
  parameterOverrides: ParameterOverrides;
  approximateHumanModelNotice: string;
  profiles: ProfileDistributionSummary[];
  statisticalComparisons: StatisticalComparison[];
  differentiationChecks: DifferentiationCheck[];
  allDifferentiationChecksPassed: boolean;
  /** Optional game-agnostic progression assessment against the adapter's stageRole. */
  stageProgressionAssessment?: StageProgressionAssessment;
}
