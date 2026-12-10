import { randomUUID } from "node:crypto";
import type {
  ExperimentEvaluator,
  ExperimentStore,
  GameAdapter,
  GameDesignAgent,
  Playtester,
  WorkspaceIsolator,
} from "./interfaces.js";
import type {
  ExperimentRecord,
  HumanFeedback,
  Hypothesis,
  PlayerPersona,
  PlaytestRun,
} from "./types.js";
import { GameAdapterRegistry } from "../adapters/registry.js";
import { createHumanFeedback, type CreateHumanFeedbackInput } from "../evaluation/feedback.js";
import { DEFAULT_PERSONAS } from "../playtesters/personas.js";

export interface FunEngineConfig {
  registry: GameAdapterRegistry;
  store: ExperimentStore;
  isolator: WorkspaceIsolator;
  playtester: Playtester;
  evaluator: ExperimentEvaluator;
  designAgent: GameDesignAgent;
  defaultPersonas?: readonly PlayerPersona[];
}

export interface RunOptions {
  personas?: readonly PlayerPersona[];
  seedsPerPersona?: number;
  maxDurationMs?: number;
  keepWorkspace?: boolean;
}

/**
 * Main orchestrator for Fun Engine.
 *
 * Enforces core invariants:
 * - Original game source is never modified or auto-merged.
 * - Every experiment (including failures) is persisted to the store.
 * - Human enjoyment takes precedence over automated proxy metrics.
 */
export class FunEngine {
  private readonly personas: readonly PlayerPersona[];

  constructor(private readonly config: FunEngineConfig) {
    this.personas = config.defaultPersonas ?? DEFAULT_PERSONAS;
  }

  getAdapter(gameId: string): GameAdapter {
    return this.config.registry.require(gameId);
  }

  async runBaseline(
    gameId: string,
    options: RunOptions = {},
  ): Promise<ExperimentRecord> {
    const adapter = this.getAdapter(gameId);
    const now = new Date().toISOString();
    const experimentId = `base-${gameId}-${randomUUID().slice(0, 8)}`;

    const record: ExperimentRecord = {
      id: experimentId,
      gameId,
      isBaseline: true,
      status: "draft",
      parameterOverrides: {},
      playtestRuns: [],
      humanFeedback: [],
      createdAt: now,
      updatedAt: now,
    };

    await this.config.store.saveExperiment(record);

    const workspace = await this.config.isolator.isolate(
      experimentId,
      adapter.descriptor,
    );
    record.workspace = workspace;
    record.baselineVersion = workspace.sourceCommit ?? "unversioned";
    record.changesMade = ["Baseline (no experimental changes)"];
    record.status = "running";
    await this.config.store.saveExperiment(record);

    const serve = this.config.playtester.mode !== "simulated";
    const target = await adapter.prepareSession(experimentId, workspace, {}, { serve });
    try {
      record.playtestRuns = await this.executePlaytests(
        adapter,
        target,
        options,
      );
      record.testConditions = {
        mode: this.config.playtester.mode,
        personas: [...new Set(record.playtestRuns.map((r) => r.personaId))],
        seeds: [...new Set(record.playtestRuns.map((r) => r.seed))],
        maxDurationMs: options.maxDurationMs,
        deterministicSeeded: true,
        baselineCommit: workspace.sourceCommit,
      };
      record.evaluation = this.config.evaluator.evaluate(record, record);
      record.conclusions = "Baseline recorded for future experiment comparisons.";
      record.status = "evaluated";
      await this.config.store.saveExperiment(record);
      return record;
    } catch (err) {
      record.status = "failed";
      record.failureReason =
        err instanceof Error ? err.message : String(err);
      await this.config.store.saveExperiment(record);
      throw err;
    } finally {
      await target.cleanup();
      if (!options.keepWorkspace) {
        await this.config.isolator.cleanup(workspace);
      }
    }
  }

  async getLatestBaseline(
    gameId: string,
  ): Promise<ExperimentRecord | undefined> {
    const baselines = await this.config.store.listExperiments({
      gameId,
      isBaseline: true,
      status: "evaluated",
    });
    return baselines.at(-1);
  }

  async proposeHypotheses(gameId: string, count = 2): Promise<Hypothesis[]> {
    const adapter = this.getAdapter(gameId);
    const baseline = await this.getLatestBaseline(gameId);
    if (!baseline) {
      throw new Error(
        `No evaluated baseline found for "${gameId}". Run a baseline first.`,
      );
    }

    const history = await this.config.store.listExperiments({ gameId });
    return this.config.designAgent.proposeHypotheses({
      game: adapter.descriptor,
      baseline,
      history,
      count,
    });
  }

  async runExperiment(
    gameId: string,
    hypothesis: Hypothesis,
    options: RunOptions = {},
  ): Promise<ExperimentRecord> {
    const adapter = this.getAdapter(gameId);
    const baseline = await this.getLatestBaseline(gameId);
    if (!baseline) {
      throw new Error(
        `No evaluated baseline found for "${gameId}". Run a baseline first.`,
      );
    }

    const now = new Date().toISOString();
    const experimentId = `exp-${gameId}-${randomUUID().slice(0, 8)}`;

    const record: ExperimentRecord = {
      id: experimentId,
      gameId,
      isBaseline: false,
      baselineId: baseline.id,
      status: "draft",
      hypothesis,
      parameterOverrides: hypothesis.parameterOverrides,
      playtestRuns: [],
      humanFeedback: [],
      createdAt: now,
      updatedAt: now,
    };

    await this.config.store.saveExperiment(record);

    let workspace: ExperimentRecord["workspace"];
    try {
      const validatedOverrides = adapter.validateOverrides(
        hypothesis.parameterOverrides,
      );
      record.parameterOverrides = validatedOverrides;

      workspace = await this.config.isolator.isolate(
        experimentId,
        adapter.descriptor,
      );
      record.workspace = workspace;
      record.baselineVersion =
        baseline.baselineVersion ?? workspace.sourceCommit ?? "unversioned";
      record.changesMade = [
        hypothesis.proposedChange,
        ...Object.entries(validatedOverrides).map(
          ([k, v]) => `override ${k} = ${JSON.stringify(v)}`,
        ),
      ];
      record.status = "isolated";
      await this.config.store.saveExperiment(record);

      const serve = this.config.playtester.mode !== "simulated";
      const target = await adapter.prepareSession(
        experimentId,
        workspace,
        validatedOverrides,
        { serve },
      );

      record.status = "running";
      await this.config.store.saveExperiment(record);

      try {
        record.playtestRuns = await this.executePlaytests(
          adapter,
          target,
          options,
        );
      } finally {
        await target.cleanup();
      }

      record.testConditions = {
        mode: this.config.playtester.mode,
        personas: [...new Set(record.playtestRuns.map((r) => r.personaId))],
        seeds: [...new Set(record.playtestRuns.map((r) => r.seed))],
        maxDurationMs: options.maxDurationMs,
        deterministicSeeded: true,
        baselineCommit: workspace.sourceCommit,
      };

      const evaluation = this.config.evaluator.evaluate(baseline, record);
      record.evaluation = evaluation;
      record.conclusions = evaluation.rationale;
      record.status =
        evaluation.recommendation === "present_to_human"
          ? "awaiting_human_review"
          : evaluation.recommendation === "reject"
            ? "rejected"
            : "evaluated";

      await this.config.store.saveExperiment(record);
      return record;
    } catch (err) {
      record.status = "failed";
      record.failureReason =
        err instanceof Error ? err.message : String(err);
      await this.config.store.saveExperiment(record);
      return record;
    } finally {
      // Keep isolated workspaces for promising experiments awaiting human review
      // unless explicitly told not to.
      if (
        workspace &&
        options.keepWorkspace === false &&
        record.status !== "awaiting_human_review"
      ) {
        await this.config.isolator.cleanup(workspace);
      }
    }
  }

  async recordHumanFeedback(
    input: Omit<CreateHumanFeedbackInput, "comparedAgainstId">,
  ): Promise<{ record: ExperimentRecord; feedback: HumanFeedback }> {
    const existing = await this.config.store.getExperiment(input.experimentId);
    if (!existing) {
      throw new Error(`Experiment not found: ${input.experimentId}`);
    }

    const feedback = createHumanFeedback({
      ...input,
      comparedAgainstId: existing.baselineId,
    });

    const updated = await this.config.store.appendHumanFeedback(
      input.experimentId,
      feedback,
    );

    if (updated.baselineId) {
      const baseline = await this.config.store.getExperiment(
        updated.baselineId,
      );
      if (baseline) {
        updated.evaluation = this.config.evaluator.evaluate(baseline, updated);
        // Human enjoyment is the final arbiter; still never auto-merges!
        if (updated.evaluation.recommendation === "present_to_human") {
          updated.status = "promoted_candidate";
        } else if (updated.evaluation.recommendation === "reject") {
          updated.status = "rejected";
        }
        await this.config.store.saveExperiment(updated);
      }
    }

    return { record: updated, feedback };
  }

  async listHistory(gameId?: string): Promise<ExperimentRecord[]> {
    return this.config.store.listExperiments(gameId ? { gameId } : undefined);
  }

  private async executePlaytests(
    adapter: GameAdapter,
    target: Awaited<ReturnType<GameAdapter["prepareSession"]>>,
    options: RunOptions,
  ): Promise<PlaytestRun[]> {
    const personas = options.personas ?? this.personas;
    const seedsPerPersona = options.seedsPerPersona ?? 1;
    const runs: PlaytestRun[] = [];

    for (const persona of personas) {
      for (let i = 0; i < seedsPerPersona; i++) {
        const seed = 1000 + i * 97 + persona.id.length * 13;
        const run = await this.config.playtester.runSession(
          adapter,
          target,
          persona,
          { seed, maxDurationMs: options.maxDurationMs },
        );
        runs.push(run);
      }
    }
    return runs;
  }
}
