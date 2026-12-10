import type { ParameterOverrides } from "../core/types.js";
import type { ExperimentalArea } from "../research/types.js";

/**
 * The 7 structured root-cause categories for human–AI evaluation disagreements.
 */
export type DisagreementRootCause =
  | "misaligned_evaluation_criteria"
  | "incorrect_weighting"
  | "misinterpretation_of_telemetry"
  | "game_identity_misunderstanding"
  | "overemphasis_on_performance"
  | "insufficient_subjective_enjoyment"
  | "personal_preference_difference";

export type LessonScope =
  | "personal_preference"
  | "game_specific_identity"
  | "general_design_principle";

export type PreferenceChoice = "experiment" | "baseline" | "tie";

export interface HumanDisagreementRecord {
  id: string;
  gameId: string;
  experimentId: string;
  experimentTitle: string;
  area?: ExperimentalArea;
  targetVariable?: string;
  parameterOverrides: ParameterOverrides;
  reviewerId: string;
  aiRecommendation: PreferenceChoice;
  humanJudgment: PreferenceChoice;
  /** Whether the human actually disagreed with the AI (or confirmed it for accuracy tracking). */
  isDisagreement: boolean;
  humanExplanation: string;
  /** Snapshot of key blind metrics at the time of evaluation for walk-forward accuracy testing. */
  metricSnapshot?: {
    baselineSkillGap: number;
    experimentSkillGap: number;
    baselineBegOverload: number;
    experimentBegOverload: number;
    baselineExpRedZone: number;
    experimentExpRedZone: number;
    baselineExpHits: number;
    experimentExpHits: number;
    baselineBegHits: number;
    experimentBegHits: number;
  };
  createdAt: string;
}

export interface PreferenceWeightDeltas {
  skillSeparationWeight?: number;
  beginnerOverloadWeight?: number;
  redZoneEngagementWeight?: number;
  expertSurvivabilityWeight?: number;
  strategyViabilityWeight?: number;
  antiTrivializationWeight?: number;
}

export interface DisagreementLesson {
  id: string;
  disagreementId: string;
  gameId: string;
  reviewerId: string;
  createdAt: string;
  rootCauses: DisagreementRootCause[];
  scope: LessonScope;
  title: string;
  whatCriticGotWrong: string;
  revisedAssumption: string;
  weightAdjustments: PreferenceWeightDeltas;
  appliesToAreas: string[];
  appliesToVariables: string[];
  /** Respectful challenge if this judgment conflicts with a prior human judgment. */
  inconsistencyNote?: string;
  keywords: string[];
}

export interface PreferenceModelWeights {
  skillSeparationWeight: number;
  beginnerOverloadWeight: number;
  redZoneEngagementWeight: number;
  expertSurvivabilityWeight: number;
  strategyViabilityWeight: number;
  antiTrivializationWeight: number;
}

export interface PreferenceModel {
  version: number;
  updatedAt: string;
  weights: PreferenceModelWeights;
  gameIdentityNotes: Record<string, string[]>;
  personalTasteNotes: string[];
  generalPrincipleNotes: string[];
  totalHumanJudgments: number;
  totalDisagreements: number;
  distinctReviewers: string[];
  /** Explicit safeguard: never treat one person's taste as universally representative. */
  representativenessCaveat: string;
}

export interface WalkForwardPredictionItem {
  disagreementId: string;
  experimentId: string;
  humanJudgment: PreferenceChoice;
  uncalibratedPrediction: PreferenceChoice;
  calibratedPrediction: PreferenceChoice;
  uncalibratedCorrect: boolean;
  calibratedCorrect: boolean;
  priorLessonsUsed: number;
}

export interface PredictiveAccuracyReport {
  evaluatedAt: string;
  totalRealHumanJudgments: number;
  evaluableUnseenCases: number;
  uncalibratedAccuracy: number | null;
  calibratedAccuracy: number | null;
  accuracyDelta: number | null;
  rootCauseCounts: Record<DisagreementRootCause, number>;
  items: WalkForwardPredictionItem[];
  honestCaveat: string;
}
