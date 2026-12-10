import type { HumanLikeController } from "../players/human-model.js";
import type { BehavioralRunMetrics } from "../players/types.js";
import type {
  EvaluationReport,
  ExperimentRecord,
  GameDescriptor,
  GameSessionTarget,
  HumanFeedback,
  Hypothesis,
  IsolatedWorkspace,
  LLMRequest,
  LLMResponse,
  ParameterOverrides,
  PlayerPersona,
  PlaytestRun,
  ProxyMetricResult,
} from "./types.js";

/**
 * Adapter contract for integrating any game into Fun Engine.
 * Each game (starting with OVERHEAT) implements this interface so the rest
 * of the framework remains completely game-agnostic.
 */
export interface GameAdapter {
  readonly descriptor: GameDescriptor;

  /**
   * Validates parameter overrides against the game's tunable surface and
   * returns sanitized overrides (or throws on invalid values).
   */
  validateOverrides(overrides: ParameterOverrides): ParameterOverrides;

  /**
   * Prepares an isolated experimental version (e.g., applies parameter config
   * or patches inside the isolated workspace and starts a local server if needed).
   * Must NEVER mutate the original production game.
   */
  prepareSession(
    experimentId: string,
    workspace: IsolatedWorkspace | undefined,
    overrides: ParameterOverrides,
    options?: { serve?: boolean },
  ): Promise<GameSessionTarget>;

  /**
   * Optional deterministic/fast simulation hook for offline or smoke-test
   * playtesting when a full browser session is not being executed.
   */
  simulateRun?(
    target: GameSessionTarget,
    persona: PlayerPersona,
    seed: number,
  ): Promise<PlaytestRun>;

  /**
   * Optional high-volume visible-observation simulation hook driven by a
   * game-agnostic HumanLikeController (zero LLM calls per frame).
   */
  simulateWithController?(
    controller: HumanLikeController,
    target: GameSessionTarget,
    seed: number,
  ): Promise<{ run: PlaytestRun; behavior: BehavioralRunMetrics }>;
}

/**
 * Creates and manages isolated workspaces for experiments so the original
 * game repository or build is never modified or auto-merged.
 */
export interface WorkspaceIsolator {
  isolate(
    experimentId: string,
    descriptor: GameDescriptor,
    options?: { commitRef?: string },
  ): Promise<IsolatedWorkspace>;

  cleanup(workspace: IsolatedWorkspace): Promise<void>;
}

/**
 * Executes playtest sessions against a prepared GameSessionTarget using a
 * specific PlayerPersona.
 */
export interface Playtester {
  readonly id: string;
  readonly mode: "simulated" | "browser" | "hybrid";

  runSession(
    adapter: GameAdapter,
    target: GameSessionTarget,
    persona: PlayerPersona,
    options?: { seed?: number; maxDurationMs?: number },
  ): Promise<PlaytestRun>;
}

/**
 * Transforms raw PlaytestRuns into proxy metrics.
 * Proxy metrics are explicitly annotated as imperfect approximations of fun.
 */
export interface TelemetryAnalyzer {
  analyze(runs: PlaytestRun[]): ProxyMetricResult[];
}

/**
 * Compares an experiment against its baseline using proxy metrics and any
 * recorded human feedback, producing an EvaluationReport.
 */
export interface ExperimentEvaluator {
  evaluate(
    baseline: ExperimentRecord,
    experiment: ExperimentRecord,
  ): EvaluationReport;
}

/**
 * Persistent storage for experiments, playtest runs, evaluations, and human
 * feedback — including failed and rejected experiments so the system learns
 * from history.
 */
export interface ExperimentStore {
  saveExperiment(record: ExperimentRecord): Promise<void>;
  getExperiment(experimentId: string): Promise<ExperimentRecord | undefined>;
  listExperiments(filter?: {
    gameId?: string;
    isBaseline?: boolean;
    status?: ExperimentRecord["status"];
  }): Promise<ExperimentRecord[]>;
  appendHumanFeedback(
    experimentId: string,
    feedback: HumanFeedback,
  ): Promise<ExperimentRecord>;
}

/**
 * Provider-agnostic LLM interface (Mock, Gemini, OpenAI, Anthropic, local, etc.).
 */
export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  complete(request: LLMRequest): Promise<LLMResponse>;
}

/**
 * AI agent responsible for analysing baseline/history telemetry + human
 * feedback and proposing testable game design hypotheses.
 */
export interface GameDesignAgent {
  proposeHypotheses(input: {
    game: GameDescriptor;
    baseline: ExperimentRecord;
    history: ExperimentRecord[];
    count?: number;
  }): Promise<Hypothesis[]>;
}
