import { randomUUID } from "node:crypto";
import type { LLMProvider } from "../core/interfaces.js";
import type { GameDescriptor, ParameterOverrides } from "../core/types.js";
import type { HumanFeedbackStore } from "../human/store.js";
import type {
  ExperimentalArea,
  ResearchHypothesis,
  ResearchIterationRecord,
} from "./types.js";

interface SeededIdea {
  area: ExperimentalArea;
  targetVariable: string;
  value: number | string;
  title: string;
  observation: string;
  proposedChange: string;
  expectedHumanImpact: string;
  rationaleForHumanEnjoyment: string;
  risks: string[];
}

/**
 * Diverse catalog of single-variable OVERHEAT design hypotheses spanning all
 * Phase 4 experimental areas, used when running offline (MockLLMProvider) or
 * as a fallback if an LLM provider returns an invalid multi-variable edit.
 */
const OVERHEAT_HYPOTHESIS_CATALOG: readonly SeededIdea[] = [
  {
    area: "overheating",
    targetVariable: "heatGainMult",
    value: 1.2,
    title: "Faster Red Zone Entry (+20% Heat Gain)",
    observation:
      "Baseline evaluation showed ~20–29% Red Zone uptime; newer players rarely experience the white-hot 2x Red Zone rhythm before dying.",
    proposedChange: "Increase heatGainMult from 1.0 to 1.2 (single variable).",
    expectedHumanImpact:
      "Players enter the exciting 80–100% Red Zone faster, experiencing more frequent risk-reward decisions around Overheat Specials.",
    rationaleForHumanEnjoyment:
      "Accelerating access to OVERHEAT's signature mechanic makes early waves feel more distinctive without weakening enemies.",
    risks: ["Could make Red Zone feel automatic rather than earned if too fast."],
  },
  {
    area: "overheating",
    targetVariable: "lockoutDurationMult",
    value: 0.75,
    title: "Snappier Post-Special Recovery (-25% Lockout)",
    observation:
      "Baseline damage clustering (38.7%) suggests players can get caught vulnerable during the 1.35s post-special lockout.",
    proposedChange:
      "Reduce lockoutDurationMult from 1.0 to 0.75 (single variable).",
    expectedHumanImpact:
      "Triggering an Overheat Special feels punchier and less punishing while preserving a real tactical pause.",
    rationaleForHumanEnjoyment:
      "Reduces frustrating follow-up hits right after a heroic special without removing the risk of mistiming.",
    risks: ["Too short a lockout could diminish the tactical weight of venting."],
  },
  {
    area: "bullet_density",
    targetVariable: "bulletSpeedMult",
    value: 0.88,
    title: "More Readable Bullet Arcs (-12% Bullet Speed)",
    observation:
      "Beginner cognitive overload reached 82–94% during overlapping bullet spreads while Experts took <1 hit.",
    proposedChange:
      "Reduce bulletSpeedMult from 1.0 to 0.88 (single variable).",
    expectedHumanImpact:
      "Bullet arcs remain dense and dramatic, but players get slightly more time to spot gaps and perform intentional grazes.",
    rationaleForHumanEnjoyment:
      "Improves perceived fairness and bullet readability without reducing enemy presence or trivializing patterns.",
    risks: ["Slower bullets stay on screen longer, potentially increasing density."],
  },
  {
    area: "enemy_attack_patterns",
    targetVariable: "enemyFireRateMult",
    value: 0.85,
    title: "Slightly Cleaner Volley Rhythm (-15% Enemy Fire Rate)",
    observation:
      "Rapid damage clustering (38.7%) and high beginner overload suggest overlapping enemy volleys can snowball quickly.",
    proposedChange:
      "Reduce enemyFireRateMult from 1.0 to 0.85 (single variable).",
    expectedHumanImpact:
      "Creates clearer rhythm between dodging bursts and counter-attacking.",
    rationaleForHumanEnjoyment:
      "Stronger tension-and-release phrasing makes dodging feel more deliberate and musical.",
    risks: ["Could lower challenge ceiling for Experts if patterns become too sparse."],
  },
  {
    area: "enemy_attack_patterns",
    targetVariable: "enemyFireRateMult",
    value: 1.2,
    title: "Higher-Intensity Arcade Pressure (+20% Enemy Fire Rate)",
    observation:
      "Experts survived 45s with 0.0–0.9 hits; testing whether higher enemy cadence deepens mastery and graze opportunities.",
    proposedChange:
      "Increase enemyFireRateMult from 1.0 to 1.2 (single variable).",
    expectedHumanImpact:
      "Heightens adrenaline and bullet-grazing opportunities for experienced players.",
    rationaleForHumanEnjoyment:
      "Tests whether pushing challenge upward deepens flow for skilled players (explicitly testing non-easier directions).",
    risks: ["Likely increases Beginner overload and early-wave deaths."],
  },
  {
    area: "weapon_mechanics",
    targetVariable: "shoulderCdMult",
    value: 0.75,
    title: "More Expressive Shoulder Bursts (-25% Cooldown)",
    observation:
      "Shoulder weapons (Lock-On Missiles / Rail-Lance / Siege Mortar) give high kinesthetic punch and build heat spikes.",
    proposedChange:
      "Reduce shoulderCdMult from 1.0 to 0.75 (single variable).",
    expectedHumanImpact:
      "Encourages rhythmic weaving between primary fire and heavy shoulder bursts.",
    rationaleForHumanEnjoyment:
      "Richer two-button combat cadence elevates game feel and meaningful weapon decisions.",
    risks: ["Could overshadow primary aiming if shoulder bursts dominate DPS."],
  },
  {
    area: "risk_and_reward",
    targetVariable: "grazeHeatVentMult",
    value: 1.5,
    title: "Stronger Bullet-Graze Payoff (+50% Graze Reward)",
    observation:
      "Grazing within 8px of enemy bullets is a high-skill risk-reward mechanic that Cautious players currently underuse.",
    proposedChange:
      "Increase grazeHeatVentMult from 1.0 to 1.5 (single variable).",
    expectedHumanImpact:
      "Rewards daring micro-dodges with stronger heat control and score feedback.",
    rationaleForHumanEnjoyment:
      "Amplifies the thrill of close calls and encourages emergent graze-surfing playstyles.",
    risks: ["Could inflate scores if accidental near-misses pay out too much."],
  },
  {
    area: "scoring",
    targetVariable: "redZoneScoreMult",
    value: 2.5,
    title: "Higher Red Zone Mastery Multiplier (2.5x vs 2.0x)",
    observation:
      "Holding 80–100% heat is OVERHEAT's signature risk-reward hook; testing a sharper scoring incentive.",
    proposedChange:
      "Increase redZoneScoreMult from 2.0 to 2.5 (single variable).",
    expectedHumanImpact:
      "Makes staying white-hot feel even more exhilarating for score chasers.",
    rationaleForHumanEnjoyment:
      "Deepens the decision between holding Red Zone for score vs. popping Overheat Special for safety.",
    risks: ["Pure score inflation must not substitute for real gameplay improvement."],
  },
  {
    area: "spawn_timing",
    targetVariable: "spawnIntervalMult",
    value: 1.15,
    title: "Micro-Breathers Between Waves (+15% Spawn Spacing)",
    observation:
      "Continuous wave overlap drives high Beginner overload while limiting recovery moments.",
    proposedChange:
      "Increase spawnIntervalMult from 1.0 to 1.15 (single variable).",
    expectedHumanImpact:
      "Introduces crisp beat-by-beat pacing between enemy formations without softening individual waves.",
    rationaleForHumanEnjoyment:
      "Better tension-and-release rhythm helps players register kills, heat state, and incoming formations.",
    risks: ["Could introduce unwanted lulls if waves clear too quickly for Experts."],
  },
  {
    area: "risk_and_reward",
    targetVariable: "pickupFrequencyMult",
    value: 1.4,
    title: "More Comeback Opportunities (+40% Supply Pods)",
    observation:
      "Baseline recovery ratio was 0.15 heals/hit; testing whether slightly more supply pods sustain comeback tension.",
    proposedChange:
      "Increase pickupFrequencyMult from 1.0 to 1.4 (single variable).",
    expectedHumanImpact:
      "Creates exciting mid-fight decisions to dart out for repair/upgrade pods after taking a hit.",
    rationaleForHumanEnjoyment:
      "Turns mistakes into recoverable tension arcs rather than hopeless death spirals.",
    risks: ["Too many heals can erase survival stakes."],
  },
  {
    area: "weapon_mechanics",
    targetVariable: "rateMult",
    value: 1.15,
    title: "Crisper Primary Fire Cadence (+15% Fire Rate)",
    observation:
      "Testing whether slightly faster primary cycling improves responsiveness and kill-chain momentum.",
    proposedChange: "Increase rateMult from 1.0 to 1.15 (single variable).",
    expectedHumanImpact:
      "Sharper gunfeel and smoother chain maintenance across fast swooper waves.",
    rationaleForHumanEnjoyment:
      "Boosts tactile combat satisfaction if enemies still retain meaningful threat.",
    risks: ["May reduce challenge if enemies melt before firing their patterns."],
  },
  {
    area: "audiovisual_feedback",
    targetVariable: "hitstopMult",
    value: 1.3,
    title: "Punchier Kinesthetic Impact (+30% Hitstop & Shake)",
    observation:
      "Phase 3 flagged Game Feel as high-uncertainty; testing slightly stronger impact punctuation on kills and specials.",
    proposedChange:
      "Increase hitstopMult from 1.0 to 1.3 (single variable).",
    expectedHumanImpact:
      "Heavy kills and Overheat Specials feel weightier and more visceral to human players.",
    rationaleForHumanEnjoyment:
      "Stronger impact feedback enhances sensory satisfaction without altering game difficulty.",
    risks: ["Excessive shake/hitstop can hurt bullet readability for humans."],
  },
  {
    area: "difficulty_progression",
    targetVariable: "speedMult",
    value: 1.12,
    title: "More Nimble Mech Handling (+12% Speed & Accel)",
    observation:
      "Testing whether slightly snappier mech movement improves micro-dodging feel and spatial agency.",
    proposedChange: "Increase speedMult from 1.0 to 1.12 (single variable).",
    expectedHumanImpact:
      "Weaving through tight bullet arcs feels more responsive and expressive.",
    rationaleForHumanEnjoyment:
      "Tighter movement control reduces feeling sluggish without nerfing enemy patterns.",
    risks: ["Too much speed can cause overshooting for Beginners."],
  },
  {
    area: "overheating",
    targetVariable: "heatGainMult",
    value: 0.8,
    title: "Deliberate Heat Build (-20% Heat Gain)",
    observation:
      "Contrast test: slower heat build makes reaching 80% Red Zone a rarer, more earned climax.",
    proposedChange: "Reduce heatGainMult from 1.0 to 0.8 (single variable).",
    expectedHumanImpact:
      "Makes Red Zone entry feel like a hard-won streak reward.",
    rationaleForHumanEnjoyment:
      "Tests whether scarcity makes the Red Zone more exciting or starves players of specials.",
    risks: ["Beginners may rarely reach Overheat Special before dying."],
  },
  {
    area: "bullet_density",
    targetVariable: "bulletSpeedMult",
    value: 1.15,
    title: "Faster Arcade Projectiles (+15% Bullet Speed)",
    observation:
      "Contrast test: faster bullets clear the screen sooner (reducing lingering clutter) while demanding sharper reflexes.",
    proposedChange:
      "Increase bulletSpeedMult from 1.0 to 1.15 (single variable).",
    expectedHumanImpact:
      "Snappier, higher-adrenaline dodging with less slow-moving screen clutter.",
    rationaleForHumanEnjoyment:
      "Tests whether faster, cleaner bullets feel sharper for skilled players.",
    risks: ["Likely punishes Beginners with slower reaction times."],
  },
  {
    area: "risk_and_reward",
    targetVariable: "gameMode",
    value: "graze_vampire",
    title: "Graze Vampire Mode (Close Dodges Vent 1.75x & Sustain)",
    observation:
      "Close bullet grazing is a thrilling shmup staple that rewards courage without weakening enemy formations.",
    proposedChange:
      'Set gameMode to "graze_vampire" (single structural variable).',
    expectedHumanImpact:
      "Rewards daring micro-dodging near lethal bullets with sharper heat venting and comeback sustain.",
    rationaleForHumanEnjoyment:
      "Creates an exhilarating offensive-dodging loop that preserves bullet-hell intensity while deepening mastery.",
    risks: ["Could over-reward accidental grazes if sustain is too generous."],
  },
  {
    area: "overheating",
    targetVariable: "gameMode",
    value: "bullet_time_vent",
    title: "Bullet-Time Vent Mode (Tactical Slowdown Release)",
    observation:
      "Popping an Overheat Special should feel like a decisive, heroic turning point in dense bullet patterns.",
    proposedChange:
      'Set gameMode to "bullet_time_vent" (single structural variable).',
    expectedHumanImpact:
      "Gives players a crisp tactical window to thread dense patterns cleanly around special releases.",
    rationaleForHumanEnjoyment:
      "Elevates Overheat Specials into memorable, skillful bullet-hell punctuation moments.",
    risks: ["Must not trivialise dense boss curtains."],
  },
  {
    area: "overheating",
    targetVariable: "gameMode",
    value: "overdrive_blitz",
    title: "Overdrive Blitz Mode (Rapid Heat-Burst Rhythm)",
    observation:
      "Testing a higher-tempo Red Zone cycle where heat builds faster and vent recovery is snappier.",
    proposedChange:
      'Set gameMode to "overdrive_blitz" (single structural variable).',
    expectedHumanImpact:
      "Intensifies the musical build-heat -> Red Zone burst -> vent rhythm throughout Stage 1.",
    rationaleForHumanEnjoyment:
      "Gives OVERHEAT's signature mechanic even stronger stage-wide momentum and replayability.",
    risks: ["Faster heat turnover could reduce the tension of holding Red Zone."],
  },
  {
    area: "enemy_attack_patterns",
    targetVariable: "enemyBehaviorMod",
    value: "telegraphed_burst",
    title: "Telegraphed Burst Enemy AI (Crisp Tension & Release)",
    observation:
      "Spaced, slightly faster bursts create clearer arcade call-and-response than constant trickle fire.",
    proposedChange:
      'Set enemyBehaviorMod to "telegraphed_burst" (single structural variable).',
    expectedHumanImpact:
      "Volleys feel sharper and more readable, giving players clear moments to dodge and counter-attack.",
    rationaleForHumanEnjoyment:
      "Improves perceived fairness and pattern readability without reducing bullet-hell lethality.",
    risks: ["Faster individual projectiles may catch unready beginners."],
  },
  {
    area: "difficulty_progression",
    targetVariable: "controlSchemeMod",
    value: "snap_dodge_boost",
    title: "Snap-Dodge Counter-Thrust Handling",
    observation:
      "STG micro-dodging shines when directional reversals feel instantaneous and precise.",
    proposedChange:
      'Set controlSchemeMod to "snap_dodge_boost" (single structural variable).',
    expectedHumanImpact:
      "Makes threading tight bullet lanes feel crisper and more responsive.",
    rationaleForHumanEnjoyment:
      "Directly upgrades kinesthetic control feel and player agency during dense patterns.",
    risks: ["Higher responsiveness may feel twitchy if players overshoot narrow gaps."],
  },
  {
    area: "weapon_mechanics",
    targetVariable: "controlSchemeMod",
    value: "twin_pulse_focus",
    title: "Twin-Pulse Focus Fire Scheme",
    observation:
      "Rewarding deliberate lane alignment with snappier weapon cadence deepens positioning decisions.",
    proposedChange:
      'Set controlSchemeMod to "twin_pulse_focus" (single structural variable).',
    expectedHumanImpact:
      "Holding a risky firing line against priority enemies pays off with punchier kill speed.",
    rationaleForHumanEnjoyment:
      "Strengthens the classic shmup tension between safe dodging and aggressive target alignment.",
    risks: ["Could shorten enemy encounters if DPS climbs too high."],
  },
  {
    area: "difficulty_progression",
    targetVariable: "gameMode",
    value: "glass_cannon",
    title: "Glass Cannon Arcade Mode (+38% Firepower / -2 Armor)",
    observation:
      "Testing a bold, non-easier bullet-hell variant with higher firepower and tighter survival margin.",
    proposedChange:
      'Set gameMode to "glass_cannon" (single structural variable).',
    expectedHumanImpact:
      "Every dodge carries razor-sharp stakes while weapons feel devastating.",
    rationaleForHumanEnjoyment:
      "Tests whether pure high-stakes arcade lethality deepens replayability for veteran players.",
    risks: ["High likelihood of punishing Beginners harshly."],
  },
  {
    area: "spawn_timing",
    targetVariable: "spawnIntervalMult",
    value: 0.88,
    title: "Tighter Arcade Wave Tempo (-12% Spawn Spacing)",
    observation:
      "Contrast test against slower spacing: keeps screen momentum brisk with fewer quiet lulls.",
    proposedChange:
      "Reduce spawnIntervalMult from 1.0 to 0.88 (single variable).",
    expectedHumanImpact:
      "Maintains relentless arcade flow and continuous kill-chain opportunities.",
    rationaleForHumanEnjoyment:
      "Tests whether tighter pacing sustains flow better for experienced players.",
    risks: ["May raise beginner cognitive overload during overlapping waves."],
  },
];

const DESIGNER_SYSTEM_PROMPT = `You are the Game Designer agent in Fun Engine ("Powered by AI. Optimised for humans.").
Propose ONE single-variable testable game design hypothesis to make the game genuinely more enjoyable, fair, satisfying, or engaging for humans — NEVER simply easier or trivially beatable.
Rules:
1. Change EXACTLY ONE tunable parameter (single-variable discipline).
2. Do NOT repeat an already-tested (parameter, value) pair from history.
3. Return strict JSON: { "area", "targetVariable", "value", "title", "observation", "proposedChange", "expectedHumanImpact", "rationaleForHumanEnjoyment", "risks": [] }.`;

export class ResearchDesignerRole {
  readonly roleName = "Game Designer";

  constructor(
    private readonly llm: LLMProvider,
    private readonly humanFeedbackStore?: HumanFeedbackStore,
  ) {}

  get providerLabel(): string {
    return `${this.llm.name}/${this.llm.model}`;
  }

  /**
   * Proposes the next untested single-variable hypothesis.
   * Uses the configured LLMProvider when live (within coordinator budget) and
   * falls back cleanly to the curated single-variable catalog offline.
   */
  async proposeNext(input: {
    game: GameDescriptor;
    priorIterations: ResearchIterationRecord[];
    alreadyAppliedOverrides?: ParameterOverrides[];
    allowLLMCall: boolean;
  }): Promise<{ hypothesis: ResearchHypothesis | null; usedLLM: boolean }> {
    const testedSignatures = new Set([
      ...input.priorIterations.map((it) =>
        JSON.stringify(it.parameterOverrides),
      ),
      ...(input.alreadyAppliedOverrides ?? []).map((ov) => JSON.stringify(ov)),
    ]);

    const humanState = this.humanFeedbackStore
      ? await this.humanFeedbackStore.getState()
      : null;

    if (input.allowLLMCall && this.llm.name !== "mock") {
      try {
        const res = await this.llm.complete({
          messages: [
            { role: "system", content: DESIGNER_SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify(
                {
                  game: {
                    id: input.game.id,
                    name: input.game.name,
                    mechanicsSummary: input.game.mechanicsSummary,
                    tunableParameters: input.game.tunableParameters.filter(
                      (p) => p.key !== "mechId",
                    ),
                  },
                  alreadyTested: input.priorIterations.map((it) => ({
                    overrides: it.parameterOverrides,
                    decision: it.decision,
                    reason: it.decisionReason,
                  })),
                  humanPreferenceGuidance: humanState
                    ? {
                        ethicsGuardrail: humanState.ethicsGuardrail,
                        areaAffinity: humanState.areaAffinity,
                        beliefs: humanState.beliefs.map((b) => b.statement),
                        unreliableMetrics: humanState.unreliableMetrics.map(
                          (m) => m.metric,
                        ),
                      }
                    : undefined,
                },
                null,
                2,
              ),
            },
          ],
          responseFormat: "json",
          temperature: 0.75,
        });

        const parsed = JSON.parse(res.content) as Partial<SeededIdea>;
        if (
          parsed.targetVariable &&
          typeof parsed.value === "number" &&
          !testedSignatures.has(
            JSON.stringify({ [parsed.targetVariable]: parsed.value }),
          )
        ) {
          return {
            hypothesis: this.toHypothesis(input.game.id, {
              area: (parsed.area as ExperimentalArea) ?? "risk_and_reward",
              targetVariable: parsed.targetVariable,
              value: parsed.value,
              title:
                parsed.title ??
                `Tune ${parsed.targetVariable} to ${parsed.value}`,
              observation: parsed.observation ?? "Observed in baseline.",
              proposedChange:
                parsed.proposedChange ??
                `Set ${parsed.targetVariable} = ${parsed.value}.`,
              expectedHumanImpact:
                parsed.expectedHumanImpact ?? "Improve human gameplay feel.",
              rationaleForHumanEnjoyment:
                parsed.rationaleForHumanEnjoyment ??
                parsed.expectedHumanImpact ??
                "Improve human enjoyment.",
              risks: Array.isArray(parsed.risks) ? parsed.risks : [],
            }),
            usedLLM: true,
          };
        }
      } catch {
        // Fall through to catalog
      }
    }

    // Rank untested catalog ideas by learned human area affinity (while keeping
    // neutral/unexplored areas eligible so exploration never collapses).
    const untestedIdeas = OVERHEAT_HYPOTHESIS_CATALOG.filter(
      (idea) =>
        !testedSignatures.has(
          JSON.stringify({ [idea.targetVariable]: idea.value }),
        ),
    );
    if (humanState && Object.keys(humanState.areaAffinity).length > 0) {
      untestedIdeas.sort(
        (a, b) =>
          (humanState.areaAffinity[b.area] ?? 0) -
          (humanState.areaAffinity[a.area] ?? 0),
      );
    }
    const nextIdea = untestedIdeas[0];
    if (nextIdea) {
      return {
        hypothesis: this.toHypothesis(input.game.id, nextIdea),
        usedLLM: false,
      };
    }

    return { hypothesis: null, usedLLM: false };
  }

  private toHypothesis(gameId: string, idea: SeededIdea): ResearchHypothesis {
    const overrides: ParameterOverrides = {
      [idea.targetVariable]: idea.value,
    };
    return {
      id: `hyp-${randomUUID().slice(0, 8)}`,
      gameId,
      area: idea.area,
      targetVariable: idea.targetVariable,
      title: idea.title,
      observation: idea.observation,
      proposedChange: idea.proposedChange,
      expectedHumanImpact: idea.expectedHumanImpact,
      rationaleForHumanEnjoyment: idea.rationaleForHumanEnjoyment,
      risks: idea.risks,
      parameterOverrides: overrides,
      authoredBy: "ai",
      createdAt: new Date().toISOString(),
    };
  }
}

export function assertSingleVariableOverride(
  overrides: ParameterOverrides,
): string {
  const keys = Object.keys(overrides);
  if (keys.length !== 1) {
    throw new Error(
      `Phase 4 single-variable constraint violated: expected exactly 1 parameter override, got ${keys.length} (${keys.join(", ") || "none"}).`,
    );
  }
  return keys[0]!;
}
