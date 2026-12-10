/**
 * Phase 3 — Multidimensional Gameplay Quality Evaluation Types
 *
 * Design principles:
 * - Never collapse gameplay quality into a single aggregate "fun score".
 * - Always separate observed evidence from subjective interpretation.
 * - Explicitly report uncertainty and known proxy limitations.
 * - Identify trade-offs across dimensions and across player profiles.
 * - Guard against metric gaming using independent holdout scenarios.
 */

export type EvaluationDimensionId =
  | "challenge_and_fairness"
  | "meaningful_decisions"
  | "game_feel"
  | "pacing_and_flow"
  | "replayability_and_depth"
  | "accessibility_and_learnability"
  | "creativity_and_emergence"
  | "frustration_and_repetition";

export type UncertaintyLevel = "low" | "medium" | "high";

export type QualitativeSignal =
  | "strong"
  | "mixed"
  | "needs_attention"
  | "insufficient_evidence";

export interface MeasuredIndicator {
  id: string;
  name: string;
  value: number | string;
  unit?: string;
  /** Plain-English explanation of what this indicator measures. */
  meaning: string;
  /** Known limitation of treating this indicator as a proxy for human enjoyment. */
  limitation: string;
  isProxy: true;
}

export interface DimensionDefinition {
  id: EvaluationDimensionId;
  name: string;
  summary: string;
  qualitativeAssessmentMethods: string[];
  knownLimitations: string[];
}

export interface DimensionAssessment {
  dimensionId: EvaluationDimensionId;
  name: string;
  signal: QualitativeSignal;
  indicators: MeasuredIndicator[];
  /** Strictly factual observations from telemetry, recordings, screenshots, or code. */
  observedEvidence: string[];
  /** Clearly labeled design interpretation and judgment. */
  subjectiveInterpretation: string[];
  /** Qualitative methods required to verify this dimension beyond automated proxies. */
  qualitativeAssessmentMethods: string[];
  /** Known limitations of the indicators for this dimension. */
  knownLimitations: string[];
  uncertainty: {
    level: UncertaintyLevel;
    reasons: string[];
  };
  /** How this dimension affects different player profiles (e.g., Beginner vs Expert). */
  profileTradeOffs: string[];
}

export interface CrossDimensionTradeOff {
  dimensionA: EvaluationDimensionId;
  dimensionB: EvaluationDimensionId;
  description: string;
  affectedProfiles: string[];
}

export interface HoldoutIntegrityCheck {
  holdoutSeeds: number[];
  checkedAgainstHoldout: boolean;
  metricGamingWarnings: string[];
  notes: string;
}

export interface InspectedArtifactRef {
  kind: "screenshot" | "video" | "telemetry" | "population_study";
  path: string;
  description: string;
}

/**
 * Full multidimensional evaluation report for a baseline or experimental build.
 * Intentionally has NO single aggregate "fun score".
 */
export interface MultidimensionalEvaluationReport {
  id: string;
  gameId: string;
  targetType: "baseline" | "experiment";
  targetId: string;
  baselineVersion?: string;
  createdAt: string;
  criticProvider: string;
  criticModel: string;
  /** Explicit statement that automated evaluation is an aid, not a substitute for human judgment. */
  methodologyDisclaimer: string;
  executiveSummary: string;
  /** 8 separate, independently assessed gameplay quality dimensions. */
  dimensions: DimensionAssessment[];
  tradeOffs: CrossDimensionTradeOff[];
  holdoutCheck: HoldoutIntegrityCheck;
  inspectedArtifacts: InspectedArtifactRef[];
  recommendedHumanChecks: string[];
}
