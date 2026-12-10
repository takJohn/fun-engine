import type { ParameterOverrides } from "../core/types.js";

export type Rating1To5 = 1 | 2 | 3 | 4 | 5;

export type BlindSlotChoice = "A" | "B" | "tie";
export type UnblindedChoice = "experiment" | "baseline" | "tie";

export type MomentKind = "enjoyable" | "frustrating";

export interface GameplayMomentNote {
  id: string;
  kind: MomentKind;
  slot?: "A" | "B";
  timestampSec?: number;
  note: string;
}

export interface OptionalHumanTelemetry {
  slot: "A" | "B";
  durationSec?: number;
  score?: number;
  hitsTaken?: number;
  overheatCount?: number;
  redZoneRatio?: number;
  phaseReached?: number;
  mechId?: string;
}

export interface DimensionRatings {
  enjoyment: Rating1To5;
  challenge?: Rating1To5;
  fairness?: Rating1To5;
  satisfaction?: Rating1To5;
  pacing?: Rating1To5;
  replayability?: Rating1To5;
}

export interface BlindVariantMapping {
  slotA: "experiment" | "baseline";
  slotB: "experiment" | "baseline";
  experimentIsA: boolean;
  randomizedOrderSeed: number;
}

export interface AutomatedPredictionSnapshot {
  source: "blind_critic" | "experiment_evaluator" | "panel" | "none";
  predictedPreference: UnblindedChoice | "unknown";
  confidence?: number;
  summary: string;
  keyMetrics?: Record<string, number>;
}

export type DatasetSplit = "train" | "validation";

/**
 * A single blind A/B (or solo) human playtesting session.
 * All records are genuine human sessions; never fabricated.
 */
export interface HumanPlaytestSession {
  id: string;
  createdAt: string;
  completedAt?: string;
  status: "in_progress" | "completed";
  gameId: string;
  experimentId: string;
  experimentTitle: string;
  baselineVersion: string;
  area?: string;
  targetVariable?: string;
  parameterOverrides: ParameterOverrides;

  // Multi-tester identity
  testerId: string;
  testerName: string;
  testerRole: "owner" | "playtester" | "designer";

  // Blind A/B presentation
  isBlind: boolean;
  mapping: BlindVariantMapping;
  blindChoice?: BlindSlotChoice;
  unblindedChoice?: UnblindedChoice;

  // Lightweight structured & open-ended feedback
  ratings?: DimensionRatings;
  freeText?: string;
  moments: GameplayMomentNote[];
  telemetryOptIn: boolean;
  telemetry: OptionalHumanTelemetry[];

  // Automated prediction vs. actual human comparison
  automatedPrediction: AutomatedPredictionSnapshot;
  agreedWithAutomation?: boolean;

  // Train vs. independent validation split
  split: DatasetSplit;
}

export interface HumanTesterProfile {
  testerId: string;
  displayName: string;
  role: "owner" | "playtester" | "designer";
  selfReportedSkill?: "beginner" | "intermediate" | "expert";
  tasteSummary: string;
  sessionsCompleted: number;
  dimensionAverages: Record<keyof DimensionRatings, number>;
  dimensionWeights: Record<keyof DimensionRatings, number>;
  preferredAreas: Record<string, number>;
  updatedAt: string;
}

export interface UnreliableMetricFlag {
  metric: string;
  contradictionCount: number;
  totalObservations: number;
  contradictionRate: number;
  directionNote: string;
  recommendation: string;
  flaggedAt: string;
}

export interface DiscrepancyInvestigation {
  id: string;
  createdAt: string;
  gameId: string;
  scope: "area" | "metric" | "overall";
  subject: string;
  humanWinCount: number;
  automationDisagreementCount: number;
  sampleSessionIds: string[];
  hypotheses: string[];
  suspectedUnreliableMetrics: string[];
  recommendedAction: string;
  status: "open" | "acknowledged" | "resolved";
}

export interface DesignBelief {
  id: string;
  statement: string;
  scope: "individual" | "collective";
  testerId?: string;
  confidence: number;
  supportingSessionIds: string[];
  editedByHuman?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PreferenceModelValidationStats {
  trainCount: number;
  validationCount: number;
  hasEnoughDataForSplit: boolean;
  trainAgreementWithHuman: number | null;
  validationAgreementWithHuman: number | null;
  automationAgreementWithHuman: number | null;
  note: string;
}

export interface PreferenceModelSnapshot {
  version: number;
  timestamp: string;
  reason: string;
  actor: "system" | "human-edit" | "human-revert";
  state: HumanPreferenceState;
}

/**
 * Inspectable, editable, and reversible evolving understanding of gameplay quality.
 */
export interface HumanPreferenceState {
  version: number;
  updatedAt: string;
  ethicsGuardrail: string;
  representativenessWarning: string;

  /**
   * Collective preference weights across all distinct human testers (equal per-tester
   * contribution so a single high-volume owner does not drown out other testers).
   */
  collectiveWeights: Record<keyof DimensionRatings, number>;

  /**
   * Learned experiment area priorities (-1.0 to +1.0) used to guide future
   * experiment selection toward voluntary enjoyment, challenge, and agency.
   */
  areaAffinity: Record<string, number>;

  /**
   * Individual preference profiles keyed by testerId.
   */
  testers: Record<string, HumanTesterProfile>;

  /**
   * Explicit, human-readable beliefs about what makes the game enjoyable.
   * Directly inspectable and editable by the user.
   */
  beliefs: DesignBelief[];

  /**
   * Automated metrics that repeatedly contradicted human enjoyment.
   */
  unreliableMetrics: UnreliableMetricFlag[];

  /**
   * Open and resolved investigations into human vs. automated discrepancies.
   */
  discrepancies: DiscrepancyInvestigation[];

  /**
   * Independent train vs. validation accuracy summary.
   */
  validation: PreferenceModelValidationStats;
}

export interface CreateBlindSessionInput {
  gameId: string;
  experimentId: string;
  experimentTitle: string;
  baselineVersion: string;
  area?: string;
  targetVariable?: string;
  parameterOverrides: ParameterOverrides;
  testerId?: string;
  testerName?: string;
  testerRole?: "owner" | "playtester" | "designer";
  telemetryOptIn?: boolean;
  automatedPrediction?: AutomatedPredictionSnapshot;
  /** Optional seed for deterministic ordering in unit tests; omitted => crypto random. */
  orderSeed?: number;
}

export interface SubmitBlindFeedbackInput {
  sessionId: string;
  blindChoice: BlindSlotChoice;
  ratings: DimensionRatings;
  freeText?: string;
  moments?: Array<{
    kind: MomentKind;
    slot?: "A" | "B";
    timestampSec?: number;
    note: string;
  }>;
  telemetry?: OptionalHumanTelemetry[];
}

export interface HumanModelEditInput {
  reason: string;
  collectiveWeights?: Partial<Record<keyof DimensionRatings, number>>;
  areaAffinity?: Record<string, number>;
  addBelief?: {
    statement: string;
    scope: "individual" | "collective";
    testerId?: string;
  };
  removeBeliefId?: string;
  resolveDiscrepancyId?: string;
}
