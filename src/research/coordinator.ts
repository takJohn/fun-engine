import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ExperimentStore,
  GameAdapter,
  WorkspaceIsolator,
} from "../core/interfaces.js";
import type { ExperimentRecord } from "../core/types.js";
import { computeStatisticalComparison } from "../players/runner.js";
import type { PopulationRunReport } from "../players/types.js";
import { BlindGameCriticRole } from "./blind-critic.js";
import { ResearchDesignerRole } from "./designer.js";
import { ResearchDeveloperRole } from "./developer.js";
import { ResearchPlaytesterRole } from "./playtester.js";
import type {
  CoordinatorDecision,
  ResearchBatchReport,
  ResearchBudgetLimits,
  ResearchBudgetUsage,
  ResearchIterationRecord,
} from "./types.js";

const ESTIMATED_USD_PER_LLM_CALL = 0.004;

export const DEFAULT_RESEARCH_LIMITS: ResearchBudgetLimits = {
  maxIterations: 12,
  maxDurationMs: 180_000, // 3 minutes
  maxTotalRuns: 1500,
  maxLLMCalls: 24,
  maxEstimatedCostUsd: 1.0,
};

export interface ResearchCoordinatorOptions {
  dataDir: string;
  store: ExperimentStore;
  isolator: WorkspaceIsolator;
  designer: ResearchDesignerRole;
  developer: ResearchDeveloperRole;
  playtester: ResearchPlaytesterRole;
  critic: BlindGameCriticRole;
}

export interface RunBatchOptions {
  attemptsPerProfile?: number;
  baseSeed?: number;
  limits?: Partial<ResearchBudgetLimits>;
  onProgress?: (msg: string) => void;
}

/**
 * Autonomous Research Coordinator (Phase 4).
 *
 * Orchestrates batches of 10-20 single-variable experiments across independent
 * Designer, Developer, Playtester, and Blind Game Critic roles under strict
 * time, compute, and API spending limits.
 *
 * Safety & rigor invariants:
 * - Never modifies or auto-merges into the production game.
 * - Blinds the critic to which variant is baseline vs experiment.
 * - Verifies promising candidates on independent holdout seeds and rejects
 *   previously promising ideas that fail holdout verification.
 * - Retains every experiment (including abandoned/rejected ones) permanently.
 */
export class ResearchCoordinator {
  private readonly batchesDir: string;

  constructor(private readonly opts: ResearchCoordinatorOptions) {
    this.batchesDir = path.join(opts.dataDir, "batches");
  }

  async runBatch(
    adapter: GameAdapter,
    options: RunBatchOptions = {},
  ): Promise<ResearchBatchReport> {
    const startMs = Date.now();
    const createdAt = new Date().toISOString();
    const batchId = `batch-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
    const attemptsPerProfile = options.attemptsPerProfile ?? 6;
    const baseSeed = options.baseSeed ?? 2026;
    const limits: ResearchBudgetLimits = {
      ...DEFAULT_RESEARCH_LIMITS,
      ...options.limits,
    };

    const usage: ResearchBudgetUsage = {
      iterationsCompleted: 0,
      elapsedMs: 0,
      totalRunsExecuted: 0,
      llmCallsMade: 0,
      estimatedCostUsd: 0,
      stoppedReason: "completed_iterations",
    };

    options.onProgress?.(
      `Establishing baseline screening (${attemptsPerProfile} seeds/profile) and independent holdout baseline...`,
    );

    // 1. Establish comparable baseline screening + independent holdout baseline
    const baselineWorkspace = await this.opts.isolator.isolate(
      `base-${batchId}`,
      adapter.descriptor,
    );
    const baselineVersion = baselineWorkspace.sourceCommit ?? "unversioned";
    await this.opts.isolator.cleanup(baselineWorkspace);

    const baselinePop = await this.opts.playtester.runScreening(
      adapter,
      {},
      attemptsPerProfile,
      baseSeed,
    );
    usage.totalRunsExecuted +=
      baselinePop.profiles.length * baselinePop.attemptsPerProfile;

    const baselineHoldoutPop = await this.opts.playtester.runHoldout(
      adapter,
      {},
    );
    usage.totalRunsExecuted +=
      baselineHoldoutPop.profiles.length *
      baselineHoldoutPop.attemptsPerProfile;

    const baselineExpId = `base-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
    const baselineRecord: ExperimentRecord = {
      id: baselineExpId,
      gameId: adapter.descriptor.id,
      isBaseline: true,
      baselineVersion,
      status: "evaluated",
      changesMade: ["Baseline (no experimental changes)"],
      parameterOverrides: {},
      playtestRuns: [],
      humanFeedback: [],
      conclusions: `Phase 4 batch baseline (${batchId}). Screening: ${baselinePop.id}, Holdout: ${baselineHoldoutPop.id}.`,
      createdAt,
      updatedAt: createdAt,
    };
    await this.opts.store.saveExperiment(baselineRecord);

    const priorApplied = (
      await this.opts.store.listExperiments({ gameId: adapter.descriptor.id })
    )
      .filter((e) => !e.isBaseline && e.status === "promoted_candidate")
      .map((e) => e.parameterOverrides);

    const iterations: ResearchIterationRecord[] = [];
    const keptWorkspaces = new Map<string, ExperimentRecord>();

    // 2. Run autonomous single-variable experiment loop within budgets
    for (let i = 1; i <= limits.maxIterations; i++) {
      usage.elapsedMs = Date.now() - startMs;
      if (usage.elapsedMs >= limits.maxDurationMs) {
        usage.stoppedReason = "time_limit";
        break;
      }
      if (usage.totalRunsExecuted >= limits.maxTotalRuns) {
        usage.stoppedReason = "compute_limit";
        break;
      }

      const canCallLLM =
        usage.llmCallsMade < limits.maxLLMCalls &&
        usage.estimatedCostUsd + ESTIMATED_USD_PER_LLM_CALL <=
          limits.maxEstimatedCostUsd;

      const { hypothesis, usedLLM: designerUsedLLM } =
        await this.opts.designer.proposeNext({
          game: adapter.descriptor,
          priorIterations: iterations,
          alreadyAppliedOverrides: priorApplied,
          allowLLMCall: canCallLLM,
        });

      if (designerUsedLLM) {
        usage.llmCallsMade++;
        usage.estimatedCostUsd = Number(
          (usage.estimatedCostUsd + ESTIMATED_USD_PER_LLM_CALL).toFixed(4),
        );
      }

      if (!hypothesis) {
        usage.stoppedReason = "no_more_hypotheses";
        break;
      }

      const expId = `exp-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
      options.onProgress?.(
        `  [${i}/${limits.maxIterations}] Testing "${hypothesis.title}" (${JSON.stringify(hypothesis.parameterOverrides)})...`,
      );

      // Step 4: Implement isolated experimental change
      const build = await this.opts.developer.implement(
        expId,
        adapter,
        hypothesis,
      );

      // Step 5-6: Fast screening across all 6 profiles under identical seeds
      const expPop = await this.opts.playtester.runScreening(
        adapter,
        build.validatedOverrides,
        attemptsPerProfile,
        baseSeed,
      );
      usage.totalRunsExecuted +=
        expPop.profiles.length * expPop.attemptsPerProfile;

      // Step 7: Independent Blind Critic comparison (Variant A vs Variant B)
      const canCallCriticLLM =
        usage.llmCallsMade < limits.maxLLMCalls &&
        usage.estimatedCostUsd + ESTIMATED_USD_PER_LLM_CALL <=
          limits.maxEstimatedCostUsd;

      const { verdict, usedLLM: criticUsedLLM } =
        await this.opts.critic.compareBlind({
          baselinePop,
          experimentPop: expPop,
          seed: baseSeed + i * 31,
          allowLLMCall: canCallCriticLLM,
          area: hypothesis.area,
          targetVariable: hypothesis.targetVariable,
        });

      if (criticUsedLLM) {
        usage.llmCallsMade++;
        usage.estimatedCostUsd = Number(
          (usage.estimatedCostUsd + ESTIMATED_USD_PER_LLM_CALL).toFixed(4),
        );
      }

      const statisticalDeltas = computeExperimentDeltas(baselinePop, expPop);

      // Step 10: Decide refine / further_investigate / abandon — with independent holdout gate!
      let decision: CoordinatorDecision;
      let decisionReason: string;
      let holdoutPopulationId: string | undefined;
      let holdoutPassed: boolean | undefined;
      let previouslyPromisingRejected = false;

      if (verdict.unblindedPreference === "experiment") {
        // Promising on screening -> verify on independent holdout seeds!
        const holdoutPop = await this.opts.playtester.runHoldout(
          adapter,
          build.validatedOverrides,
        );
        usage.totalRunsExecuted +=
          holdoutPop.profiles.length * holdoutPop.attemptsPerProfile;
        holdoutPopulationId = holdoutPop.id;

        const { verdict: holdoutVerdict } =
          await this.opts.critic.compareBlind({
            baselinePop: baselineHoldoutPop,
            experimentPop: holdoutPop,
            seed: baseSeed + i * 97 + 1,
            allowLLMCall: false, // fast deterministic holdout gate
          });

        if (
          holdoutVerdict.unblindedPreference === "experiment" &&
          holdoutPop.allDifferentiationChecksPassed
        ) {
          holdoutPassed = true;
          decision = "further_investigate";
          decisionReason = `Blind critic preferred experiment on screening AND confirmed on independent holdout seeds. Shortlisted for human playtesting.`;
        } else if (
          holdoutVerdict.unblindedPreference === "tie" &&
          holdoutPop.allDifferentiationChecksPassed
        ) {
          holdoutPassed = false;
          decision = "inconclusive_on_holdout";
          decisionReason = `Promising on screening, but tied on independent holdout seeds — the screening advantage did not reproduce (inconclusive). Still playable for human feel check, but not holdout-confirmed.`;
        } else {
          // Reject previously promising idea that failed holdout!
          holdoutPassed = false;
          previouslyPromisingRejected = true;
          decision = "rejected_on_holdout";
          decisionReason = `Promising on screening, but REJECTED after failing independent holdout check (${holdoutVerdict.rationale}).`;
        }
      } else if (
        verdict.unblindedPreference === "tie" &&
        hypothesis.area === "audiovisual_feedback"
      ) {
        decision = "further_investigate";
        decisionReason =
          "Audiovisual/game-feel change produces neutral automated proxies as expected; requires direct human playtest with audio to evaluate.";
      } else if (verdict.unblindedPreference === "tie") {
        decision = "refine";
        decisionReason = `Blind critic rated tie vs baseline (${verdict.rationale}); worth refining magnitude or testing with humans.`;
      } else {
        decision = "abandon";
        decisionReason = `Blind critic preferred baseline over experiment (${verdict.rationale}).`;
      }

      const keepIsolated =
        decision === "further_investigate" ||
        decision === "inconclusive_on_holdout";
      if (!keepIsolated) {
        await this.opts.isolator.cleanup(build.workspace);
      }

      const expRecord: ExperimentRecord = {
        id: expId,
        gameId: adapter.descriptor.id,
        isBaseline: false,
        baselineId: baselineExpId,
        baselineVersion,
        status: keepIsolated
          ? "awaiting_human_review"
          : decision === "refine"
            ? "evaluated"
            : "rejected",
        hypothesis,
        changesMade: build.changesMade,
        testConditions: {
          mode: "simulated",
          personas: expPop.profiles.map((p) => p.profileId),
          seeds: expPop.seeds,
          deterministicSeeded: true,
          baselineCommit: baselineVersion,
        },
        workspace: keepIsolated ? build.workspace : undefined,
        parameterOverrides: build.validatedOverrides,
        playtestRuns: [],
        humanFeedback: [],
        conclusions: `${decision.toUpperCase()}: ${decisionReason} | Improvements: ${verdict.improvements.join("; ") || "none"} | Regressions: ${verdict.regressions.join("; ") || "none"}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await this.opts.store.saveExperiment(expRecord);
      if (keepIsolated) {
        keptWorkspaces.set(expId, expRecord);
      }

      const iterRec: ResearchIterationRecord = {
        iteration: i,
        experimentId: expId,
        hypothesis,
        parameterOverrides: build.validatedOverrides,
        screeningPopulationId: expPop.id,
        holdoutPopulationId,
        statisticalDeltas,
        blindVerdict: verdict,
        holdoutPassed,
        decision,
        decisionReason,
        shortlisted: false,
        previouslyPromisingRejected,
        createdAt: expRecord.createdAt,
      };
      iterations.push(iterRec);
      usage.iterationsCompleted = i;
    }

    usage.elapsedMs = Date.now() - startMs;

    // Select the most promising & meaningfully DISTINCT candidates (1 per variable/area)
    const seenAreas = new Set<string>();
    const seenVars = new Set<string>();
    const promisingCandidates: ResearchBatchReport["promisingCandidates"] = [];

    for (const it of iterations) {
      if (
        it.decision !== "further_investigate" &&
        it.decision !== "inconclusive_on_holdout"
      ) {
        continue;
      }
      if (seenVars.has(it.hypothesis.targetVariable)) continue;
      if (seenAreas.has(it.hypothesis.area) && promisingCandidates.length >= 4) {
        continue;
      }
      it.shortlisted = true;
      seenVars.add(it.hypothesis.targetVariable);
      seenAreas.add(it.hypothesis.area);
      promisingCandidates.push({
        experimentId: it.experimentId,
        area: it.hypothesis.area,
        targetVariable: it.hypothesis.targetVariable,
        title: it.hypothesis.title,
        parameterOverrides: it.parameterOverrides,
        explanation: `${it.hypothesis.rationaleForHumanEnjoyment} ${it.decisionReason}`,
        tradeOffs: [
          ...it.blindVerdict.tradeOffs,
          ...it.blindVerdict.uncertainties,
        ],
        holdoutVerified: Boolean(it.holdoutPassed),
        experimentRecord: keptWorkspaces.get(it.experimentId),
      });
    }

    const rejectedCount = iterations.filter(
      (it) =>
        it.decision === "abandon" || it.decision === "rejected_on_holdout",
    ).length;

    const report: ResearchBatchReport = {
      id: batchId,
      gameId: adapter.descriptor.id,
      baselineExperimentId: baselineExpId,
      baselinePopulationId: baselinePop.id,
      baselineHoldoutPopulationId: baselineHoldoutPop.id,
      baselineVersion,
      createdAt,
      finishedAt: new Date().toISOString(),
      limits,
      usage,
      roles: {
        designer: this.opts.designer.providerLabel,
        developer: "SafeWorkspaceIsolator (git-worktree)",
        playtester: "PopulationRunner (6 profiles, seeded)",
        critic: this.opts.critic.providerLabel,
        coordinator: "ResearchCoordinator (blind + holdout gated)",
      },
      iterations,
      promisingCandidates,
      rejectedCount,
      safetyNotice:
        "Original production game is strictly protected. No experimental change is ever auto-merged or published; human playtesting decides what is genuinely more fun.",
    };

    await this.saveBatch(report);
    return report;
  }

  async saveBatch(report: ResearchBatchReport): Promise<void> {
    await mkdir(this.batchesDir, { recursive: true });
    await writeFile(
      path.join(this.batchesDir, `${report.id}.json`),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  async listBatches(): Promise<ResearchBatchReport[]> {
    try {
      const files = await readdir(this.batchesDir);
      const list: ResearchBatchReport[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.batchesDir, f), "utf8");
        list.push(JSON.parse(raw) as ResearchBatchReport);
      }
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return list;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}

function computeExperimentDeltas(
  baseline: PopulationRunReport,
  experiment: PopulationRunReport,
) {
  const deltas = [];
  for (const profileId of ["beginner", "intermediate", "expert"]) {
    const b = baseline.profiles.find((p) => p.profileId === profileId);
    const e = experiment.profiles.find((p) => p.profileId === profileId);
    if (!b || !e) continue;
    deltas.push(
      computeStatisticalComparison(
        `${profileId}_score`,
        "experiment",
        e.runs.map((r) => r.score),
        "baseline",
        b.runs.map((r) => r.score),
      ),
    );
    deltas.push(
      computeStatisticalComparison(
        `${profileId}_hits`,
        "experiment",
        e.runs.map((r) => r.hitsTaken),
        "baseline",
        b.runs.map((r) => r.hitsTaken),
      ),
    );
  }
  return deltas;
}
