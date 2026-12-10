import type { ParameterOverrides } from "../core/types.js";
import type {
  BlindCriticVerdict,
  CoordinatorDecision,
  ResearchBudgetLimits,
  ResearchBudgetUsage,
} from "../research/types.js";

export type DiscoveryMode = "refinement" | "exploration";

export type DiscoveryCategory =
  | "new_mechanic"
  | "mechanic_combination"
  | "game_mode"
  | "enemy_behavior"
  | "control_scheme"
  | "unconventional_idea"
  | "revisit_failed_idea"
  | "parameter_refinement";

export interface DiscoveryHypothesis {
  id: string;
  gameId: string;
  mode: DiscoveryMode;
  category: DiscoveryCategory;
  title: string;
  nicheTag: string;
  rationale: string;
  expectedHumanExperience: string;
  parameterOverrides: ParameterOverrides;
  /** Parent experiment IDs when combining mechanics or revisiting a failed idea. */
  parentExperimentIds?: string[];
  revisitTrigger?: string;
  noveltyScore: number;
  createdAt: string;
}

export interface MemoryExperimentSummary {
  experimentId: string;
  gameId: string;
  title: string;
  category: DiscoveryCategory;
  nicheTag: string;
  parameterOverrides: ParameterOverrides;
  decision: CoordinatorDecision;
  holdoutPassed?: boolean;
  summary: string;
  recordedAt: string;
  revisitedCount?: number;
  revisitHint?: string;
}

export type InteractionOutcome = "synergistic" | "antagonistic" | "neutral";

export interface MechanicInteractionRecord {
  id: string;
  gameId: string;
  experimentId: string;
  parentAId: string;
  parentBId: string;
  parentATitle: string;
  parentBTitle: string;
  combinedOverrides: ParameterOverrides;
  outcome: InteractionOutcome;
  explanation: string;
  recordedAt: string;
}

export interface EvidenceBackedPrinciple {
  id: string;
  statement: string;
  genres: string[];
  supportingExperimentIds: string[];
  confidence: number;
  updatedAt: string;
}

export interface ContradictoryFinding {
  id: string;
  gameId: string;
  subject: string;
  findingA: string;
  findingB: string;
  experimentIds: string[];
  status: "open" | "resolved";
  recordedAt: string;
}

export interface OpenResearchQuestion {
  id: string;
  gameId: string;
  question: string;
  motivation: string;
  suggestedMode: DiscoveryMode;
  status: "open" | "investigated";
  createdAt: string;
}

export interface DistinctVariantEntry {
  variantId: string;
  experimentId: string;
  gameId: string;
  title: string;
  niche: string;
  category: DiscoveryCategory;
  parameterOverrides: ParameterOverrides;
  whyDistinct: string;
  holdoutConfirmed: boolean;
  createdAt: string;
}

/**
 * Cross-game persistent research memory (Phase 6).
 */
export interface ResearchMemoryState {
  version: number;
  updatedAt: string;
  successfulExperiments: MemoryExperimentSummary[];
  failedExperiments: MemoryExperimentSummary[];
  unexploredHypotheses: DiscoveryHypothesis[];
  mechanicInteractions: MechanicInteractionRecord[];
  humanPreferencePatterns: string[];
  evidenceBackedPrinciples: EvidenceBackedPrinciple[];
  contradictoryFindings: ContradictoryFinding[];
  openResearchQuestions: OpenResearchQuestion[];
  variantPortfolio: DistinctVariantEntry[];
}

export interface DiscoveryIterationRecord {
  iteration: number;
  experimentId: string;
  hypothesis: DiscoveryHypothesis;
  screeningPopulationId: string;
  holdoutPopulationId?: string;
  blindVerdict: BlindCriticVerdict;
  holdoutPassed?: boolean;
  decision: CoordinatorDecision;
  decisionReason: string;
  interactionOutcome?: InteractionOutcome;
  createdAt: string;
}

export interface DiscoveryCheckpoint {
  sessionId: string;
  gameId: string;
  mode: DiscoveryMode;
  status: "running" | "completed" | "cancelled";
  baselineExperimentId: string;
  baselineVersion: string;
  baselinePopulationId: string;
  baselineHoldoutPopulationId: string;
  limits: ResearchBudgetLimits;
  usage: ResearchBudgetUsage;
  iterations: DiscoveryIterationRecord[];
  curatedVariants: DistinctVariantEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface PeriodicResearchReport {
  id: string;
  sessionId: string;
  gameId: string;
  mode: DiscoveryMode;
  createdAt: string;
  status: "completed" | "cancelled";
  summary: string;
  discoveries: string[];
  mechanicInteractions: MechanicInteractionRecord[];
  revisitedIdeas: string[];
  uncertaintiesAndContradictions: string[];
  nextExperimentsToInvestigate: string[];
  playableVariants: DistinctVariantEntry[];
  markdownPath?: string;
}
