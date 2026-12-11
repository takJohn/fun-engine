import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { GameAdapter, WorkspaceIsolator } from "../core/interfaces.js";
import type {
  ParameterOverrides,
  StageProgressionTarget,
  StageRole,
} from "../core/types.js";
import type { PlaywrightPlaytester } from "../playtesters/playwright.js";
import {
  createInitialLearningState,
  HumanLikeController,
} from "./human-model.js";
import type {
  BehavioralRunMetrics,
  DifferentiationCheck,
  NumericDistribution,
  PlayerProfile,
  PopulationRunReport,
  ProfileDistributionSummary,
  StageProgressionAssessment,
  StatisticalComparison,
} from "./types.js";

/**
 * Game-agnostic default target clear-rate bands [min, max] per skill tier
 * based on the role a level plays in a game's progression arc.
 * Used as a soft diagnostic signal — NEVER as a hard optimizer to trivialise fun.
 */
export const STAGE_ROLE_PRESETS: Record<
  StageRole,
  {
    beginner: [number, number];
    intermediate: [number, number];
    expert: [number, number];
  }
> = {
  opening_stage: {
    beginner: [0.0, 0.35],
    intermediate: [0.55, 0.95],
    expert: [0.85, 1.0],
  },
  mid_game: {
    beginner: [0.0, 0.15],
    intermediate: [0.35, 0.7],
    expert: [0.75, 1.0],
  },
  endgame: {
    beginner: [0.0, 0.05],
    intermediate: [0.05, 0.3],
    expert: [0.45, 0.85],
  },
};

export function assessStageProgression(
  summaries: readonly ProfileDistributionSummary[],
  target?: StageProgressionTarget,
): StageProgressionAssessment | undefined {
  if (!target) return undefined;
  const bands = target.targetClearRates ?? STAGE_ROLE_PRESETS[target.stageRole];
  const byId = new Map(summaries.map((s) => [s.profileId, s]));
  const beg = byId.get("beginner");
  const inter = byId.get("intermediate");
  const exp = byId.get("expert");

  const clearRatesBySkill: StageProgressionAssessment["clearRatesBySkill"] = {
    beginner: beg?.clearRate,
    intermediate: inter?.clearRate,
    expert: exp?.clearRate,
  };

  const diagnostics: string[] = [];
  let punishingFlags = 0;
  let forgivingFlags = 0;
  const roleLabel = target.stageRole.replace(/_/g, " ");

  // If every run ended by timer cap ("timeout"), skip clear-rate band warnings
  // rather than misreading a short time-capped check as 0% clear rate.
  const allRuns = summaries.flatMap((s) => s.runs ?? []);
  if (allRuns.length > 0 && allRuns.every((r) => r.outcome === "timeout")) {
    return {
      stageRole: target.stageRole,
      status: "aligned",
      diagnostics: [
        `Timer-capped check on ${roleLabel} (no runs reached Stage Clear or Game Over within the duration cap) — run with --duration 0 to measure true full-stage clear rates.`,
      ],
      clearRatesBySkill,
    };
  }

  if (inter && inter.clearRate !== undefined) {
    const [lo, hi] = bands.intermediate;
    if (inter.clearRate < lo) {
      punishingFlags++;
      diagnostics.push(
        `Stage role (${roleLabel}) may be too punishing for Intermediate players: ${Math.round(inter.clearRate * 100)}% clear rate (target ${Math.round(lo * 100)}–${Math.round(hi * 100)}%). Consider tuning pacing/readability without softening Expert mastery.`,
      );
    } else if (inter.clearRate > hi) {
      forgivingFlags++;
      diagnostics.push(
        `Stage role (${roleLabel}) may be slightly forgiving for Intermediate players: ${Math.round(inter.clearRate * 100)}% clear rate (target ${Math.round(lo * 100)}–${Math.round(hi * 100)}%).`,
      );
    }
  }

  if (exp && exp.clearRate !== undefined) {
    const [lo, hi] = bands.expert;
    if (exp.clearRate < lo) {
      punishingFlags++;
      diagnostics.push(
        `Expert clear rate (${Math.round(exp.clearRate * 100)}%) is below the ${roleLabel} target band (${Math.round(lo * 100)}–${Math.round(hi * 100)}%) — check for unavoidable damage or unfair spikes.`,
      );
    } else if (exp.clearRate > hi) {
      forgivingFlags++;
      diagnostics.push(
        `Expert clear rate (${Math.round(exp.clearRate * 100)}%) exceeds the ${roleLabel} target band (${Math.round(lo * 100)}–${Math.round(hi * 100)}%) — verify endgame tension remains challenging.`,
      );
    }
  }

  if (beg && beg.clearRate !== undefined) {
    const [, hi] = bands.beginner;
    if (beg.clearRate > hi) {
      forgivingFlags++;
      diagnostics.push(
        `Beginner clear rate (${Math.round(beg.clearRate * 100)}%) exceeds the ${roleLabel} target ceiling (${Math.round(hi * 100)}%) — check that core challenge was not trivialised.`,
      );
    }
  }

  if (diagnostics.length === 0) {
    diagnostics.push(
      `Clear rates align well with the ${roleLabel} progression curve across tested skill tiers.`,
    );
  }

  const status: StageProgressionAssessment["status"] =
    punishingFlags > 0 && forgivingFlags > 0
      ? "mixed"
      : punishingFlags > 0
        ? "too_punishing"
        : forgivingFlags > 0
          ? "too_forgiving"
          : "aligned";

  return {
    stageRole: target.stageRole,
    status,
    diagnostics,
    clearRatesBySkill,
  };
}

export const APPROXIMATE_HUMAN_MODEL_NOTICE =
  "Simulated players are approximate models of human behaviour and limitations, not accurate substitutes for real human playtesters.";

export function computeDistribution(values: number[]): NumericDistribution {
  if (values.length === 0) {
    return {
      count: 0,
      mean: 0,
      median: 0,
      min: 0,
      max: 0,
      stdDev: 0,
      p25: 0,
      p75: 0,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const count = sorted.length;
  const mean = sorted.reduce((acc, v) => acc + v, 0) / count;
  const variance =
    sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / count;
  const stdDev = Math.sqrt(variance);

  const percentile = (p: number) => {
    const idx = (count - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo]!;
    return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
  };

  const r = (v: number) => Number(v.toFixed(3));
  return {
    count,
    mean: r(mean),
    median: r(percentile(0.5)),
    min: r(sorted[0]!),
    max: r(sorted[count - 1]!),
    stdDev: r(stdDev),
    p25: r(percentile(0.25)),
    p75: r(percentile(0.75)),
  };
}

export function computeStatisticalComparison(
  metric: string,
  groupA: string,
  valuesA: number[],
  groupB: string,
  valuesB: number[],
): StatisticalComparison {
  const mean = (arr: number[]) =>
    arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const sampleVar = (arr: number[], m: number) =>
    arr.length > 1
      ? arr.reduce((acc, v) => acc + (v - m) ** 2, 0) / (arr.length - 1)
      : 0;

  const mA = mean(valuesA);
  const mB = mean(valuesB);
  const vA = sampleVar(valuesA, mA);
  const vB = sampleVar(valuesB, mB);
  const pooledSd = Math.sqrt((vA + vB) / 2);
  const cohensD =
    pooledSd > 1e-6 ? Number(((mA - mB) / pooledSd).toFixed(3)) : 0;

  const se = Math.sqrt(
    vA / Math.max(1, valuesA.length) + vB / Math.max(1, valuesB.length),
  );
  const welchT = se > 1e-6 ? Number(((mA - mB) / se).toFixed(3)) : 0;

  const absD = Math.abs(cohensD);
  const effectMagnitude: StatisticalComparison["effectMagnitude"] =
    absD >= 0.8
      ? "large"
      : absD >= 0.5
        ? "medium"
        : absD >= 0.2
          ? "small"
          : "negligible";

  return {
    metric,
    groupA,
    groupB,
    meanA: Number(mA.toFixed(2)),
    meanB: Number(mB.toFixed(2)),
    cohensD,
    welchT,
    effectMagnitude,
  };
}

export function computePopulationComparisons(
  summaries: ProfileDistributionSummary[],
): StatisticalComparison[] {
  const byId = new Map(summaries.map((s) => [s.profileId, s]));
  const comparisons: StatisticalComparison[] = [];

  const comparePair = (
    idA: string,
    idB: string,
    metric: string,
    extract: (r: BehavioralRunMetrics) => number,
  ) => {
    const a = byId.get(idA);
    const b = byId.get(idB);
    if (!a || !b) return;
    comparisons.push(
      computeStatisticalComparison(
        metric,
        idA,
        a.runs.map(extract),
        idB,
        b.runs.map(extract),
      ),
    );
  };

  // Canonical skill ladder
  comparePair("expert", "beginner", "score", (r) => r.score);
  comparePair("expert", "beginner", "survivalSec", (r) => r.survivalSec);
  comparePair("expert", "beginner", "hitsTaken", (r) => r.hitsTaken);
  comparePair("expert", "beginner", "redZoneRatio", (r) => r.redZoneRatio);
  comparePair("expert", "intermediate", "score", (r) => r.score);
  comparePair("intermediate", "beginner", "score", (r) => r.score);

  // Personality separation
  comparePair("aggressive", "cautious", "avgPlayerX", (r) => r.avgPlayerX);
  comparePair(
    "exploratory",
    "cautious",
    "spatialCoverage",
    (r) => r.spatialCoverage,
  );

  // Orthogonal Skill x Personality separation (if present)
  comparePair(
    "expert-aggressive",
    "beginner-aggressive",
    "score",
    (r) => r.score,
  );
  comparePair(
    "expert-cautious",
    "beginner-cautious",
    "score",
    (r) => r.score,
  );

  return comparisons;
}

export function validateProfileDifferentiation(
  summaries: ProfileDistributionSummary[],
): DifferentiationCheck[] {
  const byId = new Map(summaries.map((s) => [s.profileId, s]));
  const checks: DifferentiationCheck[] = [];

  const beginner = byId.get("beginner");
  const intermediate = byId.get("intermediate");
  const expert = byId.get("expert");
  const aggressive = byId.get("aggressive");
  const cautious = byId.get("cautious");
  const exploratory = byId.get("exploratory");

  if (expert && beginner) {
    const passed = expert.score.mean > beginner.score.mean;
    checks.push({
      name: "Skill Hierarchy (Expert > Beginner Score)",
      passed,
      details: `Expert mean=${expert.score.mean} vs Beginner mean=${beginner.score.mean}`,
    });

    const expHitsPerMin =
      (expert.hitsTaken.mean / Math.max(1, expert.survivalSec.mean)) * 60;
    const begHitsPerMin =
      (beginner.hitsTaken.mean / Math.max(1, beginner.survivalSec.mean)) * 60;
    const survPassed =
      expert.survivalSec.mean >= beginner.survivalSec.mean &&
      (expert.hitsTaken.mean <= beginner.hitsTaken.mean ||
        expHitsPerMin < begHitsPerMin * 0.75);
    checks.push({
      name: "Survivability (Expert >= Beginner Survival & Lower Hit Rate)",
      passed: survPassed,
      details: `Expert surv=${expert.survivalSec.mean}s (${expHitsPerMin.toFixed(1)} hits/min) vs Beginner surv=${beginner.survivalSec.mean}s (${begHitsPerMin.toFixed(1)} hits/min)`,
    });

    const overloadPassed =
      beginner.overloadRate.mean >= expert.overloadRate.mean;
    checks.push({
      name: "Cognitive Overload (Beginner >= Expert)",
      passed: overloadPassed,
      details: `Beginner overload=${beginner.overloadRate.mean} vs Expert overload=${expert.overloadRate.mean}`,
    });
  }

  if (intermediate && beginner) {
    const passed =
      intermediate.score.mean > beginner.score.mean ||
      intermediate.survivalSec.mean > beginner.survivalSec.mean;
    checks.push({
      name: "Skill Progression (Intermediate > Beginner)",
      passed,
      details: `Intermediate score=${intermediate.score.mean}, surv=${intermediate.survivalSec.mean}s vs Beginner score=${beginner.score.mean}, surv=${beginner.survivalSec.mean}s`,
    });
  }

  if (aggressive && cautious) {
    const passed = aggressive.avgPlayerX.mean > cautious.avgPlayerX.mean;
    checks.push({
      name: "Positioning Style (Aggressive Forward vs Cautious Back)",
      passed,
      details: `Aggressive avgX=${aggressive.avgPlayerX.mean}px vs Cautious avgX=${cautious.avgPlayerX.mean}px`,
    });
  }

  if (exploratory && cautious) {
    const passed =
      exploratory.spatialCoverage.mean > cautious.spatialCoverage.mean;
    checks.push({
      name: "Spatial Exploration (Exploratory > Cautious Coverage)",
      passed,
      details: `Exploratory cells=${exploratory.spatialCoverage.mean} vs Cautious cells=${cautious.spatialCoverage.mean}`,
    });
  }

  if (beginner && beginner.attempts >= 2) {
    const passed = beginner.learningFamiliarityDelta > 0;
    checks.push({
      name: "Learning Across Repeated Attempts (Pattern Familiarity)",
      passed,
      details: `Beginner familiarity delta=+${beginner.learningFamiliarityDelta}`,
    });
  }

  // Orthogonal Skill x Personality check if both are in the study
  const expAgg = byId.get("expert-aggressive");
  const begAgg = byId.get("beginner-aggressive");
  if (expAgg && begAgg) {
    checks.push({
      name: "Orthogonal Skill x Personality (Expert-Aggressive > Beginner-Aggressive)",
      passed: expAgg.score.mean > begAgg.score.mean,
      details: `Expert-Aggressive score=${expAgg.score.mean} vs Beginner-Aggressive score=${begAgg.score.mean}`,
    });
  }

  return checks;
}

export interface PopulationRunOptions {
  profiles: readonly PlayerProfile[];
  attemptsPerProfile?: number;
  baseSeed?: number;
  /** Optional explicit seed list (overrides baseSeed + i*101 generation). */
  seeds?: readonly number[];
  /** Optional git commit ref to pin the isolated worktree to a recorded baseline commit. */
  commitRef?: string;
  mode?: "simulated" | "browser";
  maxDurationMs?: number;
  parameterOverrides?: ParameterOverrides;
  playwright?: PlaywrightPlaytester;
  onProgress?: (event: {
    phase: "start" | "finish";
    runIndex: number;
    totalRuns: number;
    profileId: string;
    attemptNumber: number;
    attemptsPerProfile: number;
    seed: number;
    behavior?: BehavioralRunMetrics;
  }) => void;
}

export class PopulationRunner {
  private readonly populationsDir: string;

  constructor(
    private readonly dataDir: string,
    private readonly isolator: WorkspaceIsolator,
  ) {
    this.populationsDir = path.join(dataDir, "populations");
  }

  async run(
    adapter: GameAdapter,
    options: PopulationRunOptions,
  ): Promise<PopulationRunReport> {
    const mode = options.mode ?? "simulated";
    const baseSeed = options.baseSeed ?? 2026;
    const overrides = adapter.validateOverrides(
      options.parameterOverrides ?? {},
    );
    const seeds =
      options.seeds && options.seeds.length > 0
        ? [...options.seeds]
        : Array.from(
            { length: options.attemptsPerProfile ?? 6 },
            (_, i) => baseSeed + i * 101,
          );
    const attemptsPerProfile = seeds.length;

    const reportId = `pop-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
    const workspace = await this.isolator.isolate(
      reportId,
      adapter.descriptor,
      options.commitRef ? { commitRef: options.commitRef } : undefined,
    );
    const target = await adapter.prepareSession(reportId, workspace, overrides, {
      serve: mode === "browser",
    });

    const summaries: ProfileDistributionSummary[] = [];
    const totalRuns = options.profiles.length * attemptsPerProfile;
    let runIndex = 0;

    try {
      for (const profile of options.profiles) {
        const learningState = createInitialLearningState(profile);
        const runs: BehavioralRunMetrics[] = [];

        for (let attemptIdx = 0; attemptIdx < attemptsPerProfile; attemptIdx++) {
          runIndex++;
          const seed = seeds[attemptIdx]!;
          const controller = new HumanLikeController(
            profile,
            learningState,
            seed,
          );

          options.onProgress?.({
            phase: "start",
            runIndex,
            totalRuns,
            profileId: profile.id,
            attemptNumber: attemptIdx + 1,
            attemptsPerProfile,
            seed,
          });

          let behavior: BehavioralRunMetrics;
          if (mode === "browser") {
            if (!options.playwright) {
              throw new Error(
                "PopulationRunner browser mode requires options.playwright.",
              );
            }
            const res = await options.playwright.runWithController(
              adapter,
              target,
              controller,
              { seed, maxDurationMs: options.maxDurationMs },
            );
            behavior = res.behavior;
          } else {
            if (!adapter.simulateWithController) {
              throw new Error(
                `Adapter "${adapter.descriptor.id}" does not implement simulateWithController().`,
              );
            }
            const res = await adapter.simulateWithController(
              controller,
              target,
              seed,
            );
            behavior = res.behavior;
          }

          runs.push(behavior);
          options.onProgress?.({
            phase: "finish",
            runIndex,
            totalRuns,
            profileId: profile.id,
            attemptNumber: attemptIdx + 1,
            attemptsPerProfile,
            seed,
            behavior,
          });
        }

        const mid = Math.max(1, Math.floor(runs.length / 2));
        const firstHalfMean =
          runs.slice(0, mid).reduce((a, r) => a + r.score, 0) / mid;
        const secondHalf = runs.slice(mid);
        const secondHalfMean =
          secondHalf.length > 0
            ? secondHalf.reduce((a, r) => a + r.score, 0) / secondHalf.length
            : firstHalfMean;

        const firstFam = runs[0]?.avgFamiliarity ?? 0;
        const lastFam = runs.at(-1)?.avgFamiliarity ?? 0;

        const clearRate = Number(
          (
            runs.filter((r) => r.outcome === "completed").length /
            Math.max(1, runs.length)
          ).toFixed(3),
        );

        summaries.push({
          profileId: profile.id,
          profileName: profile.name,
          skillTier: profile.skillTier,
          personalityId: profile.personalityId,
          motivation: profile.motivation,
          attempts: runs.length,
          clearRate,
          score: computeDistribution(runs.map((r) => r.score)),
          survivalSec: computeDistribution(runs.map((r) => r.survivalSec)),
          phaseReached: computeDistribution(runs.map((r) => r.phaseReached)),
          avgPlayerX: computeDistribution(runs.map((r) => r.avgPlayerX)),
          spatialCoverage: computeDistribution(
            runs.map((r) => r.spatialCoverage),
          ),
          movementEfficiency: computeDistribution(
            runs.map((r) => r.movementEfficiency),
          ),
          redZoneRatio: computeDistribution(runs.map((r) => r.redZoneRatio)),
          hitsTaken: computeDistribution(runs.map((r) => r.hitsTaken)),
          specialUses: computeDistribution(runs.map((r) => r.specialUses)),
          overloadRate: computeDistribution(runs.map((r) => r.overloadRate)),
          learningScoreDelta: Number((secondHalfMean - firstHalfMean).toFixed(1)),
          learningFamiliarityDelta: Number((lastFam - firstFam).toFixed(3)),
          runs,
        });
      }
    } finally {
      await target.cleanup();
      await this.isolator.cleanup(workspace);
    }

    const statisticalComparisons = computePopulationComparisons(summaries);
    const differentiationChecks = validateProfileDifferentiation(summaries);
    const stageNumOverride = Number(overrides.stageNum ?? 0);
    const resolvedProgressionTarget =
      stageNumOverride === 2
        ? {
            ...adapter.descriptor.progressionTarget,
            stageRole: "mid_game" as const,
          }
        : stageNumOverride === 3
          ? {
              ...adapter.descriptor.progressionTarget,
              stageRole: "endgame" as const,
            }
          : adapter.descriptor.progressionTarget;
    const stageProgressionAssessment = assessStageProgression(
      summaries,
      resolvedProgressionTarget,
    );
    const report: PopulationRunReport = {
      id: reportId,
      gameId: adapter.descriptor.id,
      createdAt: new Date().toISOString(),
      mode,
      attemptsPerProfile,
      seeds,
      parameterOverrides: overrides,
      approximateHumanModelNotice: APPROXIMATE_HUMAN_MODEL_NOTICE,
      profiles: summaries,
      statisticalComparisons,
      differentiationChecks,
      allDifferentiationChecksPassed: differentiationChecks.every(
        (c) => c.passed,
      ),
      stageProgressionAssessment,
    };

    await this.saveReport(report);
    return report;
  }

  async saveReport(report: PopulationRunReport): Promise<void> {
    await mkdir(this.populationsDir, { recursive: true });
    await writeFile(
      path.join(this.populationsDir, `${report.id}.json`),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  async listReports(): Promise<PopulationRunReport[]> {
    try {
      const files = await readdir(this.populationsDir);
      const reports: PopulationRunReport[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.populationsDir, f), "utf8");
        reports.push(JSON.parse(raw) as PopulationRunReport);
      }
      reports.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return reports;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}
