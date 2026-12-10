import type { PopulationRunReport } from "../players/types.js";
import type { HoldoutIntegrityCheck } from "./dimensions.js";

/**
 * Reserved holdout seeds that should NEVER be used during iterative tuning
 * or automated optimization. Running promising experiments against these
 * independent seeds detects overfitting and metric gaming.
 */
export const DEFAULT_HOLDOUT_SEEDS: readonly number[] = [
  9001, 9137, 9277, 9419, 9551,
];

/**
 * Evaluates a population report (and optional baseline comparison) for signs
 * of metric gaming, proxy divergence, or trivialization.
 */
export function runHoldoutIntegrityCheck(input: {
  population?: PopulationRunReport;
  baselinePopulation?: PopulationRunReport;
  holdoutSeeds?: readonly number[];
}): HoldoutIntegrityCheck {
  const holdoutSeeds = [...(input.holdoutSeeds ?? DEFAULT_HOLDOUT_SEEDS)];
  const warnings: string[] = [];

  const pop = input.population;
  const checkedAgainstHoldout = Boolean(
    pop && holdoutSeeds.some((s) => pop.seeds.includes(s)),
  );

  if (!checkedAgainstHoldout) {
    warnings.push(
      "Current evaluation has not yet been verified on the independent holdout seed set — run holdout validation before promoting any future experimental change.",
    );
  }

  if (pop) {
    const byId = new Map(pop.profiles.map((p) => [p.profileId, p]));
    const beg = byId.get("beginner");
    const exp = byId.get("expert");

    if (beg && exp) {
      // Anti-pattern: trivializing difficulty so beginners perform like experts
      const ratio = exp.score.mean / Math.max(1, beg.score.mean);
      if (ratio < 1.2) {
        warnings.push(
          `Skill compression detected (Expert/Beginner score ratio = ${ratio.toFixed(2)}x) — game may be too trivial or RNG-dominated.`,
        );
      }
      if (beg.hitsTaken.mean === 0 && exp.hitsTaken.mean === 0) {
        warnings.push(
          "Zero hits taken across both Beginner and Expert profiles — check whether challenge was accidentally removed.",
        );
      }
    }

    // Compare against baseline if provided to catch score inflation without real improvement
    if (input.baselinePopulation && exp && beg) {
      const baseExp = input.baselinePopulation.profiles.find(
        (p) => p.profileId === "expert",
      );
      const baseBeg = input.baselinePopulation.profiles.find(
        (p) => p.profileId === "beginner",
      );
      if (baseExp && baseBeg) {
        const expScoreUp = exp.score.mean > baseExp.score.mean * 1.25;
        const baseRatio = baseExp.score.mean / Math.max(1, baseBeg.score.mean);
        const newRatio = exp.score.mean / Math.max(1, beg.score.mean);
        if (expScoreUp && newRatio < baseRatio * 0.75) {
          warnings.push(
            "Possible metric gaming / score inflation: scores rose >25% while skill differentiation shrank by >25%.",
          );
        }
      }
    }
  }

  return {
    holdoutSeeds,
    checkedAgainstHoldout,
    metricGamingWarnings: warnings,
    notes: checkedAgainstHoldout
      ? "Verified against independent holdout seeds reserved outside tuning loops."
      : "Baseline evaluation established; reserve holdout seeds [9001..9551] for independent verification of Phase 4 experiments.",
  };
}
