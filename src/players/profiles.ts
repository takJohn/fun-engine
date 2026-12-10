import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  PersonalityId,
  PersonalityPreset,
  PlayerProfile,
  SkillLevelId,
  SkillPreset,
} from "./types.js";

/**
 * Orthogonal Skill Presets.
 * Skill differences emerge strictly from realistic human cognitive, perceptual,
 * predictive, and motor limitations — never from artificial random mistakes.
 */
export const SKILL_PRESETS: Record<SkillLevelId, SkillPreset> = {
  beginner: {
    id: "beginner",
    name: "Beginner",
    description:
      "Slow perception-to-action loop, very short trajectory prediction, small simultaneous-threat capacity (easily overloaded), noisy velocity estimation, wider aiming imprecision, and unoptimized heat management.",
    reactionDelayMs: 420,
    reactionJitterMs: 110,
    decisionIntervalMs: 240,
    predictionHorizonSec: 0.08,
    velocityEstimationNoise: 0.6,
    aimImprecisionPx: 26,
    maxSimultaneousThreats: 2,
    unfamiliarPatternPenaltyMs: 240,
    executionConsistency: 0.52,
    heatManagementSkill: 0.2,
    learningRate: 0.22,
  },
  intermediate: {
    id: "intermediate",
    name: "Intermediate",
    description:
      "Moderate reaction speed and trajectory foresight, tracks up to 5 simultaneous threats, solid aiming and basic Red Zone / Overheat Special usage.",
    reactionDelayMs: 250,
    reactionJitterMs: 55,
    decisionIntervalMs: 120,
    predictionHorizonSec: 0.22,
    velocityEstimationNoise: 0.28,
    aimImprecisionPx: 13,
    maxSimultaneousThreats: 5,
    unfamiliarPatternPenaltyMs: 120,
    executionConsistency: 0.76,
    heatManagementSkill: 0.58,
    learningRate: 0.16,
  },
  expert: {
    id: "expert",
    name: "Expert",
    description:
      "Fast arcade reflexes, full multi-step bullet trajectory foresight, high pattern-chunking capacity, crisp target-chaining precision, and disciplined Red Zone / Overheat Special mastery.",
    reactionDelayMs: 130,
    reactionJitterMs: 20,
    decisionIntervalMs: 35,
    predictionHorizonSec: 0.4,
    velocityEstimationNoise: 0.06,
    aimImprecisionPx: 4,
    maxSimultaneousThreats: 14,
    unfamiliarPatternPenaltyMs: 40,
    executionConsistency: 0.95,
    heatManagementSkill: 0.95,
    learningRate: 0.1,
  },
};

/**
 * Orthogonal Personality Presets.
 * Any personality can be combined with any skill level (e.g., beginner-aggressive
 * vs expert-aggressive, beginner-cautious vs expert-cautious).
 */
export const PERSONALITY_PRESETS: Record<PersonalityId, PersonalityPreset> = {
  balanced: {
    id: "balanced",
    name: "Balanced",
    motivation: "balanced",
    description:
      "Maintains an effective mid-left combat lane, balancing survival with steady offense and pickups.",
    riskTolerance: 0.52,
    preferredXFraction: 0.21,
    riskRewardChase: 0.65,
    explorationDrive: 0.25,
    secondaryAffinity: 0.78,
    specialAggression: 0.65,
  },
  aggressive: {
    id: "aggressive",
    name: "Aggressive",
    motivation: "aggression",
    description:
      "Pushes far forward into danger, aggressively chases Red Zone heat, bullet grazes, and offensive specials.",
    riskTolerance: 0.9,
    preferredXFraction: 0.44,
    riskRewardChase: 0.95,
    explorationDrive: 0.28,
    secondaryAffinity: 0.95,
    specialAggression: 0.95,
  },
  cautious: {
    id: "cautious",
    name: "Cautious",
    motivation: "survival",
    description:
      "Hugs the far-left safety edge, prioritizes wide dodge clearance over DPS, and saves specials defensively.",
    riskTolerance: 0.12,
    preferredXFraction: 0.11,
    riskRewardChase: 0.18,
    explorationDrive: 0.12,
    secondaryAffinity: 0.45,
    specialAggression: 0.25,
  },
  exploratory: {
    id: "exploratory",
    name: "Exploratory",
    motivation: "exploration",
    description:
      "Roams across the screen testing varied positions, pickups, and angles, exhibiting high spatial coverage.",
    riskTolerance: 0.58,
    preferredXFraction: 0.34,
    riskRewardChase: 0.55,
    explorationDrive: 0.95,
    secondaryAffinity: 0.72,
    specialAggression: 0.6,
  },
};

/**
 * Composes any SkillPreset with any PersonalityPreset into a PlayerProfile.
 * Allows e.g. `composePlayerProfile("beginner", "aggressive")` and
 * `composePlayerProfile("expert", "aggressive")` without duplicating code.
 */
export function composePlayerProfile(
  skillId: SkillLevelId,
  personalityId: PersonalityId,
  overrides?: { id?: string; name?: string },
): PlayerProfile {
  const skill = SKILL_PRESETS[skillId];
  const personality = PERSONALITY_PRESETS[personalityId];
  const id = overrides?.id ?? `${skillId}-${personalityId}`;
  const name =
    overrides?.name ??
    (personalityId === "balanced"
      ? skill.name
      : `${skill.name} (${personality.name})`);

  return {
    id,
    name,
    skillTier: skill.id,
    personalityId: personality.id,
    motivation:
      personalityId === "balanced"
        ? skillId === "beginner"
          ? "learning"
          : skillId === "expert"
            ? "mastery"
            : "balanced"
        : personality.motivation,
    description: `${skill.name} skill (${skill.description}) with ${personality.name} personality (${personality.description})`,

    reactionDelayMs: skill.reactionDelayMs,
    reactionJitterMs: skill.reactionJitterMs,
    decisionIntervalMs: skill.decisionIntervalMs,
    predictionHorizonSec: skill.predictionHorizonSec,
    velocityEstimationNoise: skill.velocityEstimationNoise,
    aimImprecisionPx: skill.aimImprecisionPx,
    maxSimultaneousThreats: skill.maxSimultaneousThreats,
    unfamiliarPatternPenaltyMs: skill.unfamiliarPatternPenaltyMs,
    executionConsistency: skill.executionConsistency,
    heatManagementSkill: skill.heatManagementSkill,
    learningRate: skill.learningRate,

    riskTolerance: personality.riskTolerance,
    preferredXFraction: personality.preferredXFraction,
    riskRewardChase: personality.riskRewardChase,
    explorationDrive: personality.explorationDrive,
    secondaryUsageRate: Number(
      (
        0.25 +
        skill.heatManagementSkill * 0.45 +
        personality.secondaryAffinity * 0.3
      ).toFixed(3),
    ),
    specialUsageRate: Number(
      (
        0.2 +
        skill.heatManagementSkill * 0.5 +
        personality.specialAggression * 0.3
      ).toFixed(3),
    ),
  };
}

/**
 * Built-in default population covering the 6 canonical profiles (plus
 * dynamic composition via `skill-personality` IDs such as `expert-aggressive`
 * or `beginner-cautious`).
 */
export const BUILTIN_PLAYER_PROFILES: readonly PlayerProfile[] = [
  composePlayerProfile("beginner", "balanced", {
    id: "beginner",
    name: "Beginner",
  }),
  composePlayerProfile("intermediate", "balanced", {
    id: "intermediate",
    name: "Intermediate",
  }),
  composePlayerProfile("expert", "balanced", {
    id: "expert",
    name: "Expert",
  }),
  composePlayerProfile("intermediate", "aggressive", {
    id: "aggressive",
    name: "Aggressive",
  }),
  composePlayerProfile("intermediate", "cautious", {
    id: "cautious",
    name: "Cautious",
  }),
  composePlayerProfile("intermediate", "exploratory", {
    id: "exploratory",
    name: "Exploratory",
  }),
];

/**
 * Extensible registry for player profiles.
 * Supports:
 * - Built-in canonical profiles (`beginner`, `intermediate`, `expert`, `aggressive`, `cautious`, `exploratory`)
 * - On-the-fly orthogonal composition (`<skill>-<personality>`, e.g., `beginner-aggressive`, `expert-cautious`)
 * - Custom JSON profiles loaded from `.fun-engine/profiles/*.json`
 */
export class PlayerProfileRegistry {
  private readonly profiles = new Map<string, PlayerProfile>();

  constructor(
    initialProfiles: readonly PlayerProfile[] = BUILTIN_PLAYER_PROFILES,
  ) {
    for (const p of initialProfiles) {
      this.profiles.set(p.id, p);
    }
  }

  register(profile: PlayerProfile): void {
    this.validateProfile(profile);
    this.profiles.set(profile.id, profile);
  }

  get(id: string): PlayerProfile | undefined {
    const existing = this.profiles.get(id);
    if (existing) return existing;

    // Support dynamic orthogonal `<skill>-<personality>` composition
    const parts = id.split("-");
    if (parts.length === 2) {
      const [skillPart, persPart] = parts;
      if (
        skillPart &&
        persPart &&
        skillPart in SKILL_PRESETS &&
        persPart in PERSONALITY_PRESETS
      ) {
        return composePlayerProfile(
          skillPart as SkillLevelId,
          persPart as PersonalityId,
        );
      }
    }
    return undefined;
  }

  require(id: string): PlayerProfile {
    const p = this.get(id);
    if (!p) {
      throw new Error(
        `Unknown player profile "${id}". Available: ${this.listIds().join(", ")} (or any <beginner|intermediate|expert>-<balanced|aggressive|cautious|exploratory>)`,
      );
    }
    return p;
  }

  list(): PlayerProfile[] {
    return [...this.profiles.values()];
  }

  listIds(): string[] {
    return [...this.profiles.keys()];
  }

  async loadFromDirectory(dirPath: string): Promise<PlayerProfile[]> {
    let entries: string[];
    try {
      entries = await readdir(dirPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw err;
    }

    const loaded: PlayerProfile[] = [];
    for (const file of entries) {
      if (!file.endsWith(".json")) continue;
      const raw = await readFile(path.join(dirPath, file), "utf8");
      const parsed = JSON.parse(raw) as PlayerProfile | PlayerProfile[];
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const profile of list) {
        this.register(profile);
        loaded.push(profile);
      }
    }
    return loaded;
  }

  private validateProfile(p: PlayerProfile): void {
    if (!p.id || typeof p.id !== "string") {
      throw new Error("PlayerProfile must have a non-empty string id.");
    }
    if (p.reactionDelayMs < 50 || p.reactionDelayMs > 2000) {
      throw new Error(
        `PlayerProfile "${p.id}" reactionDelayMs (${p.reactionDelayMs}) out of range [50, 2000].`,
      );
    }
    if (p.maxSimultaneousThreats < 1) {
      throw new Error(
        `PlayerProfile "${p.id}" maxSimultaneousThreats must be >= 1.`,
      );
    }
  }
}
