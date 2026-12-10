import type {
  ExperimentRecord,
  Hypothesis,
  ParameterOverrides,
} from "../core/types.js";
import type {
  PopulationRunReport,
  StatisticalComparison,
} from "../players/types.js";

export type ExperimentalArea =
  | "enemy_attack_patterns"
  | "spawn_timing"
  | "bullet_density"
  | "weapon_mechanics"
  | "scoring"
  | "overheating"
  | "audiovisual_feedback"
  | "difficulty_progression"
  | "risk_and_reward";

export type CoordinatorDecision =
  | "refine"
  | "further_investigate"
  | "inconclusive_on_holdout"
  | "abandon"
  | "rejected_on_holdout";

export interface ResearchHypothesis extends Hypothesis {
  area: ExperimentalArea;
  targetVariable: string;
  rationaleForHumanEnjoyment: string;
  parentExperimentId?: string;
}

export interface BlindVariantPayload {
  label: "A" | "B";
  summaryByProfile: Array<{
    profileId: string;
    skillTier: string;
    scoreMean: number;
    scoreStdDev: number;
    survivalMean: number;
    hitsMean: number;
    overloadMean: number;
    redZoneMean: number;
    movementEfficiencyMean: number;
    spatialCoverageMean: number;
  }>;
  skillGapRatio: number;
  allChecksPassed: boolean;
}

export interface BlindCriticVerdict {
  blindPreference: "A" | "B" | "tie";
  /** Unblinded by the coordinator AFTER the critic returns its verdict. */
  unblindedPreference: "experiment" | "baseline" | "tie";
  experimentWasLabel: "A" | "B";
  criticProvider: string;
  criticModel: string;
  improvements: string[];
  regressions: string[];
  tradeOffs: string[];
  uncertainties: string[];
  rationale: string;
  /** Phase 4.5 calibration traceability (lessons consulted & independent challenges). */
  appliedLessonIds?: string[];
  calibrationNotes?: string[];
  independentChallenge?: string;
}

export interface ResearchBudgetLimits {
  /** Target number of experiment iterations (typically 10-20). */
  maxIterations: number;
  /** Maximum wall-clock time for the entire batch (ms). */
  maxDurationMs: number;
  /** Maximum total simulated/browser playtest runs across the batch. */
  maxTotalRuns: number;
  /** Maximum number of live LLM API calls across all roles. */
  maxLLMCalls: number;
  /** Maximum estimated API spend in USD. */
  maxEstimatedCostUsd: number;
}

export interface ResearchBudgetUsage {
  iterationsCompleted: number;
  elapsedMs: number;
  totalRunsExecuted: number;
  llmCallsMade: number;
  estimatedCostUsd: number;
  stoppedReason:
    | "completed_iterations"
    | "time_limit"
    | "compute_limit"
    | "llm_call_limit"
    | "cost_limit"
    | "no_more_hypotheses";
}

export interface ResearchIterationRecord {
  iteration: number;
  experimentId: string;
  hypothesis: ResearchHypothesis;
  parameterOverrides: ParameterOverrides;
  screeningPopulationId: string;
  holdoutPopulationId?: string;
  statisticalDeltas: StatisticalComparison[];
  blindVerdict: BlindCriticVerdict;
  holdoutPassed?: boolean;
  decision: CoordinatorDecision;
  decisionReason: string;
  /** Whether this experiment is currently shortlisted as a distinct promising candidate. */
  shortlisted: boolean;
  /** Tracks if a previously promising experiment was later rejected. */
  previouslyPromisingRejected?: boolean;
  createdAt: string;
}

export interface ResearchBatchReport {
  id: string;
  gameId: string;
  baselineExperimentId: string;
  baselinePopulationId: string;
  baselineHoldoutPopulationId: string;
  baselineVersion?: string;
  createdAt: string;
  finishedAt: string;
  limits: ResearchBudgetLimits;
  usage: ResearchBudgetUsage;
  roles: {
    designer: string;
    developer: string;
    playtester: string;
    critic: string;
    coordinator: string;
  };
  iterations: ResearchIterationRecord[];
  /** Most promising and meaningfully distinct experimental versions for human review. */
  promisingCandidates: Array<{
    experimentId: string;
    area: ExperimentalArea;
    targetVariable: string;
    title: string;
    parameterOverrides: ParameterOverrides;
    explanation: string;
    tradeOffs: string[];
    holdoutVerified: boolean;
    experimentRecord?: ExperimentRecord;
  }>;
  rejectedCount: number;
  /** Explicit safeguard reminder. */
  safetyNotice: string;
  baselinePopulationSummary?: PopulationRunReport;
}
