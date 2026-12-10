import type { ParameterOverrides } from "../core/types.js";
import type { UncertaintyLevel } from "../evaluation/dimensions.js";
import type { SpecialistDomain } from "../knowledge/types.js";

export type SpecialistRoleId =
  | "game_design_critic"
  | "game_feel_specialist"
  | "player_experience_critic"
  | "genre_specialist";

export type SpecialistVerdict =
  | "provisional_approve"
  | "mixed_tradeoffs"
  | "provisional_reject"
  | "insufficient_evidence";

export interface CitedDesignPrinciple {
  id: string;
  framework: string;
  title: string;
  citation: string;
  relevanceScore: number;
}

export interface SpecialistAssessment {
  roleId: SpecialistRoleId;
  roleName: string;
  domain: SpecialistDomain;
  provider: string;
  model: string;
  verdict: SpecialistVerdict;
  /** Strictly factual observations from telemetry, recordings, screenshots, and mechanics. */
  observedEvidence: string[];
  /** Plain-English provisional assessment of likely human enjoyment from this specialist's lens. */
  provisionalEnjoymentAssessment: string;
  strengths: string[];
  concerns: string[];
  citedPrinciples: CitedDesignPrinciple[];
  uncertainty: {
    level: UncertaintyLevel;
    reasons: string[];
  };
}

export interface SpecialistPanelReport {
  id: string;
  gameId: string;
  targetType: "baseline" | "experiment";
  targetId: string;
  targetTitle: string;
  parameterOverrides: ParameterOverrides;
  createdAt: string;
  /** Explicit notice that this is a provisional assessment while human playtesters are unavailable. */
  provisionalNotice: string;
  /** 4 independent specialist evaluations (never collapsed into a single fun score). */
  specialists: SpecialistAssessment[];
  agreements: string[];
  disagreements: string[];
  humanVerificationQuestions: string[];
  inspectedScreenshots: string[];
  inspectedVideos: string[];
}
