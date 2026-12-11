// Core domain types and interfaces
export * from "./core/types.js";
export * from "./core/interfaces.js";
export { loadLocalConfig, type FunEngineLocalConfig } from "./core/config.js";
export { FunEngine, type FunEngineConfig, type RunOptions } from "./core/engine.js";

// Local dashboard
export {
  startDashboardServer,
  type DashboardOptions,
} from "./dashboard/server.js";

// Experiment persistence and workspace isolation
export { FileExperimentStore, type LedgerEntry } from "./experiments/store.js";
export { SafeWorkspaceIsolator } from "./experiments/isolator.js";
export {
  exportExperimentCopy,
  bakeOverheatEntitiesSource,
  type ExportedBuildResult,
} from "./experiments/exporter.js";

// Playtesters and player personas
export { DEFAULT_PERSONAS, getPersonaById } from "./playtesters/personas.js";
export { SimulatedPlaytester } from "./playtesters/simulated.js";
export {
  PlaywrightPlaytester,
  type PlaywrightPlaytesterOptions,
} from "./playtesters/playwright.js";

// Phase 2: Human-like player population, cognitive model & distributions
export * from "./players/types.js";
export {
  SKILL_PRESETS,
  PERSONALITY_PRESETS,
  composePlayerProfile,
  BUILTIN_PLAYER_PROFILES,
  PlayerProfileRegistry,
} from "./players/profiles.js";
export {
  HumanLikeController,
  createInitialLearningState,
  filterVisibleEntities,
} from "./players/human-model.js";
export {
  PopulationRunner,
  STAGE_ROLE_PRESETS,
  assessStageProgression,
  computeDistribution,
  computeStatisticalComparison,
  computePopulationComparisons,
  validateProfileDifferentiation,
  APPROXIMATE_HUMAN_MODEL_NOTICE,
  type PopulationRunOptions,
} from "./players/runner.js";
export {
  CalibrationStore,
  createHumanCalibrationMetrics,
  isValidSkillLevel,
} from "./players/calibration.js";

// Evaluation, proxy metrics, human feedback, and Phase 3 multidimensional critic
export { DefaultTelemetryAnalyzer } from "./evaluation/metrics.js";
export { DefaultExperimentEvaluator } from "./evaluation/comparator.js";
export {
  createHumanFeedback,
  summarizeHumanFeedback,
  type CreateHumanFeedbackInput,
} from "./evaluation/feedback.js";
export * from "./evaluation/dimensions.js";
export {
  EVALUATION_DIMENSIONS,
  getDimensionDefinition,
} from "./evaluation/catalog.js";
export {
  DEFAULT_HOLDOUT_SEEDS,
  runHoldoutIntegrityCheck,
} from "./evaluation/holdout.js";
export {
  AIGameCritic,
  EvaluationStore,
  CRITIC_METHODOLOGY_DISCLAIMER,
  type CriticInput,
} from "./evaluation/critic.js";

// AI agents and provider-agnostic LLM layer
export {
  MockLLMProvider,
  GeminiLLMProvider,
  createLLMProvider,
  type GeminiProviderOptions,
} from "./agents/llm.js";
export { DefaultGameDesignAgent } from "./agents/designer.js";

// Game adapters
export { GameAdapterRegistry } from "./adapters/registry.js";
export { OverheatAdapter } from "./adapters/overheat/adapter.js";
export {
  extractOverheatIndicators,
  type OverheatIndicatorBundle,
} from "./adapters/overheat/indicators.js";
export {
  OVERHEAT_DEFAULT_URL,
  OVERHEAT_TUNABLE_PARAMETERS,
  createOverheatDescriptor,
  resolveOverheatSource,
} from "./adapters/overheat/config.js";

// Phase 4: Autonomous game design research loop
export * from "./research/types.js";
export {
  ResearchDesignerRole,
  assertSingleVariableOverride,
} from "./research/designer.js";
export {
  ResearchDeveloperRole,
  type ImplementedExperimentBuild,
} from "./research/developer.js";
export {
  ResearchPlaytesterRole,
  assertDisjointFromHoldout,
} from "./research/playtester.js";
export { BlindGameCriticRole } from "./research/blind-critic.js";
export {
  ResearchCoordinator,
  DEFAULT_RESEARCH_LIMITS,
  type ResearchCoordinatorOptions,
  type RunBatchOptions,
} from "./research/coordinator.js";
export {
  verifyExperimentCandidate,
  type VerifyCandidateOptions,
  type VerifyCandidateResult,
} from "./research/verify.js";

// Phase 4 Extension: Curated Game Design Knowledge Base (RAG) & 4-Specialist AI Panel
export * from "./knowledge/types.js";
export { GAME_DESIGN_KNOWLEDGE_BASE } from "./knowledge/corpus.js";
export { KnowledgeBaseRetriever } from "./knowledge/rag.js";
export * from "./panel/types.js";
export {
  SpecialistDesignPanel,
  PanelStore,
  PROVISIONAL_PANEL_NOTICE,
  type PanelEvaluationInput,
  type SpecialistPanelProviders,
} from "./panel/panel.js";

// Phase 4.5: Critic Calibration, Disagreement Analysis & Preference Learning
export * from "./calibration/types.js";
export { DisagreementAnalyzer } from "./calibration/analyzer.js";
export {
  CriticCalibrationStore,
  DEFAULT_PREFERENCE_WEIGHTS,
  createDefaultPreferenceModel,
  buildPreferenceModelFromHistory,
} from "./calibration/store.js";
export {
  predictPreferenceFromSnapshot,
  evaluateWalkForwardAccuracy,
} from "./calibration/evaluator.js";

// Phase 5: Human Feedback, Blind A/B Playtesting & Multi-Tester Preference Learning
export * from "./human/types.js";
export { investigateDiscrepancies } from "./human/discrepancy.js";
export {
  HumanFeedbackStore,
  ETHICS_GUARDRAIL_STATEMENT,
  DEFAULT_DIMENSION_WEIGHTS,
  createDefaultHumanPreferenceState,
  unblindSlotChoice,
} from "./human/store.js";

// Phase 6: Open-Ended Autonomous Game Design Discovery & Research Memory
export * from "./discovery/types.js";
export {
  ResearchMemoryStore,
  createDefaultResearchMemory,
} from "./discovery/memory.js";
export { DiscoveryReportStore } from "./discovery/reporter.js";
export {
  DiscoveryEngine,
  type DiscoveryEngineOptions,
  type RunDiscoveryOptions,
} from "./discovery/session.js";

// Effectiveness Benchmark & Ablation Framework
export {
  runEffectivenessBenchmark,
  type BenchmarkArmResult,
  type AblationResult,
  type EffectivenessBenchmarkReport,
  type RunBenchmarkOptions,
} from "./benchmark/effectiveness.js";
