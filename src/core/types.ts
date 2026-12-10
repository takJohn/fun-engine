/**
 * Fun Engine — Core Domain Types
 *
 * Design principles encoded in the type system:
 * 1. Human enjoyment is the ultimate ground truth; automated metrics are
 *    explicitly typed as imperfect proxies.
 * 2. The original game is always protected; experimental changes are isolated
 *    and never automatically merged into production.
 * 3. Every experiment — including failures — is persistently recorded.
 */

export type GameSource =
  | { type: "git"; repoUrl: string; ref?: string }
  | { type: "local"; path: string }
  | { type: "url"; url: string };

export interface TunableParameter {
  key: string;
  label: string;
  type: "number" | "boolean" | "enum";
  defaultValue: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  description: string;
}

export type StageRole = "opening_stage" | "mid_game" | "endgame";

export interface StageProgressionTarget {
  stageRole: StageRole;
  expectedStageDurationSec?: number;
  /** Optional custom clear-rate bands [min, max] per skill tier (0..1). */
  targetClearRates?: {
    beginner: [number, number];
    intermediate: [number, number];
    expert: [number, number];
  };
}

export interface GameDescriptor {
  id: string;
  name: string;
  description: string;
  source: GameSource;
  mechanicsSummary: string;
  tunableParameters: TunableParameter[];
  /** Optional game-agnostic stage role for fair difficulty & progression diagnostics. */
  progressionTarget?: StageProgressionTarget;
  metadata?: Record<string, unknown>;
}

export type ParameterOverrides = Record<string, number | boolean | string>;

export interface IsolatedWorkspace {
  experimentId: string;
  strategy: "git-worktree" | "directory-copy" | "virtual-overlay";
  rootPath: string;
  sourcePathOrUrl: string;
  sourceCommit?: string;
  branchName?: string;
  createdAt: string;
  /**
   * Explicitly records that this workspace is isolated from the original game
   * and must never be auto-merged back.
   */
  readOnlyOriginalProtected: true;
}

export interface GameSessionTarget {
  experimentId: string;
  gameId: string;
  workspace?: IsolatedWorkspace;
  launchUrl?: string;
  parameterOverrides: ParameterOverrides;
  cleanup: () => Promise<void>;
}

export type SkillLevel = "novice" | "intermediate" | "expert";

export type Playstyle =
  | "cautious"
  | "balanced"
  | "aggressive"
  | "explorer"
  | "perfectionist";

export interface PlayerPersona {
  id: string;
  name: string;
  skillLevel: SkillLevel;
  playstyle: Playstyle;
  /** Simulated human reaction latency in milliseconds. */
  reactionTimeMs: number;
  /** 0.0 (risk-averse) to 1.0 (high risk-taking). */
  riskTolerance: number;
  /** 0.0 (sticks to optimal/known path) to 1.0 (tries unusual actions). */
  explorationRate: number;
  description: string;
}

export interface TelemetryEvent {
  timestampMs: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface RecordedInputEvent {
  atMs: number;
  type: "keydown" | "keyup";
  code: string;
}

export interface SessionReplayData {
  version: 1;
  gameId: string;
  experimentId: string;
  runId: string;
  seed: number;
  personaId: string;
  parameterOverrides: ParameterOverrides;
  durationMs: number;
  inputs: RecordedInputEvent[];
}

export interface PlaytestArtifacts {
  videoPath?: string;
  audioPath?: string;
  screenshotPaths?: string[];
  inputLogPath?: string;
  telemetryPath?: string;
  logPath?: string;
}

export type PlaytestOutcome = "completed" | "failed" | "aborted" | "timeout";

export interface PlaytestRun {
  id: string;
  experimentId: string;
  gameId: string;
  personaId: string;
  seed: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  outcome: PlaytestOutcome;
  score?: number;
  events: TelemetryEvent[];
  /** Raw game-specific numeric measurements collected during the run. */
  rawMetrics: Record<string, number>;
  artifacts?: PlaytestArtifacts;
}

export interface ProxyMetricResult {
  id: string;
  name: string;
  value: number;
  unit?: string;
  /** What human-experience aspect this metric attempts to approximate. */
  proxyFor: string;
  /** Known limitation of treating this metric as a measure of fun. */
  caveat: string;
  isProxy: true;
}

export type DeltaDirection = "improved" | "regressed" | "neutral" | "ambiguous";

export interface MetricDelta {
  metricId: string;
  name: string;
  baselineValue: number;
  experimentValue: number;
  delta: number;
  percentChange: number | null;
  direction: DeltaDirection;
  caveat: string;
}

export interface HumanFeedback {
  id: string;
  experimentId: string;
  comparedAgainstId?: string;
  reviewerId: string;
  createdAt: string;
  /** 1 (not enjoyable) to 5 (genuinely fun and engaging). */
  enjoymentRating: 1 | 2 | 3 | 4 | 5;
  /** 1 (unfair/frustrating) to 5 (felt fair and earned). */
  fairnessRating: 1 | 2 | 3 | 4 | 5;
  /** 1 (flat/hollow) to 5 (deeply satisfying). */
  satisfactionRating: 1 | 2 | 3 | 4 | 5;
  wouldReplay: boolean;
  preferredVariant?: "experiment" | "baseline" | "tie";
  notes: string;
  tags?: string[];
}

export interface HumanFeedbackSummary {
  count: number;
  avgEnjoyment: number | null;
  avgFairness: number | null;
  avgSatisfaction: number | null;
  replayRate: number | null;
  preferredExperimentCount: number;
  preferredBaselineCount: number;
  tieCount: number;
}

export type EvaluationRecommendation =
  | "present_to_human"
  | "needs_more_runs"
  | "reject"
  | "inconclusive";

export interface EvaluationReport {
  experimentId: string;
  baselineId: string;
  evaluatedAt: string;
  baselineRunCount: number;
  experimentRunCount: number;
  proxyMetrics: ProxyMetricResult[];
  deltas: MetricDelta[];
  proxySummary: string;
  humanFeedbackSummary: HumanFeedbackSummary;
  recommendation: EvaluationRecommendation;
  rationale: string;
  warnings: string[];
}

export interface Hypothesis {
  id: string;
  gameId: string;
  title: string;
  observation: string;
  proposedChange: string;
  expectedHumanImpact: string;
  risks: string[];
  parameterOverrides: ParameterOverrides;
  patchSummary?: string;
  authoredBy: "ai" | "human";
  createdAt: string;
}

export type ExperimentStatus =
  | "draft"
  | "isolated"
  | "running"
  | "evaluated"
  | "awaiting_human_review"
  | "promoted_candidate"
  | "rejected"
  | "failed";

export interface TestConditions {
  mode: "simulated" | "browser" | "hybrid";
  personas: string[];
  seeds: number[];
  maxDurationMs?: number;
  deterministicSeeded: boolean;
  baselineCommit?: string;
}

export interface ExperimentRecord {
  id: string;
  gameId: string;
  isBaseline: boolean;
  baselineId?: string;
  baselineVersion?: string;
  status: ExperimentStatus;
  hypothesis?: Hypothesis;
  changesMade?: string[];
  testConditions?: TestConditions;
  workspace?: IsolatedWorkspace;
  parameterOverrides: ParameterOverrides;
  playtestRuns: PlaytestRun[];
  evaluation?: EvaluationReport;
  conclusions?: string;
  humanFeedback: HumanFeedback[];
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LLMImageAttachment {
  mimeType: string;
  base64Data: string;
  label?: string;
}

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: LLMImageAttachment[];
}

export interface LLMRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: "text" | "json";
}

export interface LLMResponse {
  content: string;
  model: string;
  provider: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}
