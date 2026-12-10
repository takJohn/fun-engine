export type KnowledgeFramework =
  | "The Art of Game Design (Jesse Schell)"
  | "Game Feel (Steve Swink)"
  | "A Theory of Fun (Raph Koster)"
  | "Rules of Play (Salen & Zimmerman)"
  | "Game Design Workshop (Tracy Fullerton)"
  | "MDA Framework (Hunicke, LeBlanc & Zubek)"
  | "Player Psychology, Flow & Cognitive Load"
  | "Genre Principles: Arcade Shmup & Action";

export type SpecialistDomain =
  | "game_design"
  | "game_feel"
  | "player_experience"
  | "genre";

export interface KnowledgePrinciple {
  id: string;
  framework: KnowledgeFramework;
  title: string;
  domains: SpecialistDomain[];
  genres?: string[];
  summary: string;
  diagnosticQuestions: string[];
  keywords: string[];
  citation: string;
}

export interface RetrievedPrinciple {
  principle: KnowledgePrinciple;
  score: number;
  matchedTerms: string[];
}
