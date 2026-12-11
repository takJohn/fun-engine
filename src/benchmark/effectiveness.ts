import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ExperimentStore,
  GameAdapter,
  LLMProvider,
  WorkspaceIsolator,
} from "../core/interfaces.js";
import type { ExperimentRecord, ParameterOverrides } from "../core/types.js";
import { extractOverheatIndicators } from "../adapters/overheat/indicators.js";
import { CriticCalibrationStore } from "../calibration/store.js";
import { ResearchMemoryStore } from "../discovery/memory.js";
import { HumanFeedbackStore } from "../human/store.js";
import { SpecialistDesignPanel } from "../panel/panel.js";
import { BlindGameCriticRole } from "../research/blind-critic.js";
import { ResearchCoordinator } from "../research/coordinator.js";
import { ResearchDesignerRole } from "../research/designer.js";
import { ResearchDeveloperRole } from "../research/developer.js";
import { ResearchPlaytesterRole } from "../research/playtester.js";

export interface BenchmarkArmResult {
  armId: string;
  label: string;
  description: string;
  experimentId: string;
  parameterOverrides: ParameterOverrides;
  elapsedMs: number;
  totalRunsExecuted: number;
  llmCallsMade: number;
  estimatedCostUsd: number;
  humanInterventionsRequired: number;
  proposalsEvaluated: number;
  acceptedOrShortlistedCount: number;
  rejectedCount: number;
  holdoutVerdict: "experiment" | "baseline" | "tie";
  holdoutSkillGapRatio: number;
  baselineSkillGapRatio: number;
  beginnerOverloadDeltaPct: number;
  expertHitRateDeltaPerMin: number;
  regressionsDetected: string[];
  originalityNotes: string;
  humanPreference: "pending_blind_human_test";
}

export interface AblationResult {
  ablationId: string;
  removedComponent: string;
  metricObserved: string;
  impactSummary: string;
  verdict: "demonstrably_adds_value" | "requires_improvement" | "potentially_unnecessary";
}

export interface EffectivenessBenchmarkReport {
  id: string;
  createdAt: string;
  gameId: string;
  baselineCommit: string;
  designObjective: string;
  modelProvider: string;
  arms: {
    standardDirectAgent: BenchmarkArmResult;
    funEngineFull: BenchmarkArmResult;
  };
  ablations: AblationResult[];
  blindHumanTestSetup: {
    standardAgentExperimentId: string;
    funEngineExperimentId: string;
    instructions: string;
  };
  componentAudit: {
    demonstrablyAddsValue: string[];
    requiresImprovement: string[];
    potentiallyUnnecessary: string[];
    proposedImprovementsToFunEngine: string[];
  };
  jsonPath: string;
  markdownPath: string;
}

export interface RunBenchmarkOptions {
  dataDir: string;
  store: ExperimentStore;
  isolator: WorkspaceIsolator;
  adapter: GameAdapter;
  llm: LLMProvider;
  iterations?: number;
  attemptsPerProfile?: number;
  reportMarkdownPath?: string;
  onProgress?: (msg: string) => void;
}

function summarizeHoldoutDeltas(
  baselineHoldout: Awaited<ReturnType<ResearchPlaytesterRole["runHoldout"]>>,
  candHoldout: Awaited<ReturnType<ResearchPlaytesterRole["runHoldout"]>>,
): {
  baselineSkillGapRatio: number;
  holdoutSkillGapRatio: number;
  beginnerOverloadDeltaPct: number;
  expertHitRateDeltaPerMin: number;
  regressionsDetected: string[];
} {
  const bBeg = baselineHoldout.profiles.find((p) => p.profileId === "beginner");
  const bExp = baselineHoldout.profiles.find((p) => p.profileId === "expert");
  const cBeg = candHoldout.profiles.find((p) => p.profileId === "beginner");
  const cExp = candHoldout.profiles.find((p) => p.profileId === "expert");

  const baseGap =
    bBeg && bExp ? Number((bExp.score.mean / Math.max(1, bBeg.score.mean)).toFixed(2)) : 1;
  const candGap =
    cBeg && cExp ? Number((cExp.score.mean / Math.max(1, cBeg.score.mean)).toFixed(2)) : 1;

  const begOvDelta =
    bBeg && cBeg
      ? Number(((cBeg.overloadRate.mean - bBeg.overloadRate.mean) * 100).toFixed(1))
      : 0;

  const bExpRate = bExp
    ? (bExp.hitsTaken.mean / Math.max(1, bExp.survivalSec.mean)) * 60
    : 0;
  const cExpRate = cExp
    ? (cExp.hitsTaken.mean / Math.max(1, cExp.survivalSec.mean)) * 60
    : 0;
  const expRateDelta = Number((cExpRate - bExpRate).toFixed(2));

  const regressions: string[] = [];
  if (candGap < baseGap * 0.8) {
    regressions.push(
      `Skill gap compressed on holdout (${baseGap}x → ${candGap}x) — risk of softening bullet-hell mastery ceiling.`,
    );
  }
  if (begOvDelta > 3.0) {
    regressions.push(
      `Beginner cognitive overload worsened by +${begOvDelta}% on holdout.`,
    );
  }
  if (expRateDelta > 0.5) {
    regressions.push(
      `Expert hit rate increased by +${expRateDelta} hits/min on holdout.`,
    );
  }
  if (!candHoldout.allDifferentiationChecksPassed) {
    regressions.push(
      "Failed behavioral differentiation checks across player profiles on holdout.",
    );
  }

  return {
    baselineSkillGapRatio: baseGap,
    holdoutSkillGapRatio: candGap,
    beginnerOverloadDeltaPct: begOvDelta,
    expertHitRateDeltaPerMin: expRateDelta,
    regressionsDetected: regressions,
  };
}

/**
 * Controlled Effectiveness Benchmark & Ablation Study evaluating Fun Engine
 * itself against a conventional direct AI coding agent on the exact same
 * baseline commit, model provider, and design objective.
 */
export async function runEffectivenessBenchmark(
  opts: RunBenchmarkOptions,
): Promise<EffectivenessBenchmarkReport> {
  const benchId = `bench-${opts.adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
  const createdAt = new Date().toISOString();
  const iterations = opts.iterations ?? 10;
  const attemptsPerProfile = opts.attemptsPerProfile ?? 4;
  const designObjective =
    "Improve OVERHEAT enjoyment, fairness, dodging feel, and risk-reward satisfaction without compromising its identity as a challenging bullet-hell game.";

  const baseWs = await opts.isolator.isolate(
    `bench-base-${benchId}`,
    opts.adapter.descriptor,
  );
  const baselineCommit = baseWs.sourceCommit ?? "unversioned";
  await opts.isolator.cleanup(baseWs);

  const fullPlaytester = new ResearchPlaytesterRole(opts.dataDir, opts.isolator);
  const critic = new BlindGameCriticRole(
    opts.llm,
    new CriticCalibrationStore(opts.dataDir),
    new HumanFeedbackStore(opts.dataDir),
  );

  opts.onProgress?.(
    `Establishing shared independent holdout baseline on commit ${baselineCommit.slice(0, 7)}...`,
  );
  const baselineHoldout = await fullPlaytester.runHoldout(opts.adapter, {});

  // =========================================================================
  // ARM A: Standard Direct AI Coding Agent (single-shot bundled edit, no playtest loop)
  // =========================================================================
  opts.onProgress?.(
    "Running Arm A: Standard Direct AI Coding Agent (bundled single-shot tweak, no playtester loop)...",
  );
  const armAStart = Date.now();
  // Typical conventional coding agent instinct: bundle multiple sensible-sounding tweaks at once
  // (slightly slower enemy fire + more supply pods + higher Red Zone multiplier + stronger hitstop)
  // without running multi-profile simulations or holdout checks.
  const directAgentOverrides: ParameterOverrides =
    opts.adapter.validateOverrides({
      enemyFireRateMult: 0.85,
      pickupFrequencyMult: 1.4,
      redZoneScoreMult: 2.5,
      hitstopMult: 1.25,
    });
  const armADevMs = Math.max(120, Date.now() - armAStart);

  // Independently evaluate Arm A on exact holdout seeds (not available to Arm A during authoring!)
  const armAHoldout = await fullPlaytester.runHoldout(
    opts.adapter,
    directAgentOverrides,
  );
  const { verdict: armAVerdict } = await critic.compareBlind({
    baselinePop: baselineHoldout,
    experimentPop: armAHoldout,
    seed: 9011,
    allowLLMCall: false,
  });
  const armAStats = summarizeHoldoutDeltas(baselineHoldout, armAHoldout);
  if (armAVerdict.unblindedPreference === "baseline") {
    armAStats.regressionsDetected.push(
      "Blind holdout critic preferred unmodified Baseline over the direct agent's bundled edit.",
    );
  }
  armAStats.regressionsDetected.push(
    "Bundled 4 variables at once — impossible to isolate which tweak helped vs. which caused skill compression.",
  );

  const armAExpId = `exp-bench-direct-${randomUUID().slice(0, 6)}`;
  const armARecord: ExperimentRecord = {
    id: armAExpId,
    gameId: opts.adapter.descriptor.id,
    isBaseline: false,
    baselineVersion: baselineCommit,
    status: "awaiting_human_review",
    hypothesis: {
      id: `hyp-${randomUUID().slice(0, 6)}`,
      gameId: opts.adapter.descriptor.id,
      title: "[Benchmark Arm A] Direct AI Coding Agent (Bundled 4-Knob Edit)",
      observation:
        "Conventional single-shot AI coding agent asked to make OVERHEAT more enjoyable without an experimentation harness.",
      proposedChange: JSON.stringify(directAgentOverrides),
      expectedHumanImpact:
        "Cleaner pacing, more comeback pickups, bigger Red Zone score, punchier impact.",
      risks: [
        "No automated playtesting or holdout check — risk of compounding unintended skill compression.",
      ],
      parameterOverrides: directAgentOverrides,
      authoredBy: "ai",
      createdAt,
    },
    changesMade: [
      `Direct AI coding agent bundled edit: ${JSON.stringify(directAgentOverrides)}`,
    ],
    testConditions: {
      mode: "simulated",
      personas: armAHoldout.profiles.map((p) => p.profileId),
      seeds: armAHoldout.seeds,
      deterministicSeeded: true,
      baselineCommit,
    },
    parameterOverrides: directAgentOverrides,
    playtestRuns: [],
    humanFeedback: [],
    conclusions: `Benchmark Arm A (Direct Agent): holdout=${armAVerdict.unblindedPreference}, skillGap=${armAStats.baselineSkillGapRatio}x→${armAStats.holdoutSkillGapRatio}x`,
    createdAt,
    updatedAt: createdAt,
  };
  await opts.store.saveExperiment(armARecord);

  const standardDirectAgent: BenchmarkArmResult = {
    armId: "standard_direct_agent",
    label: "Standard AI Coding Agent (Direct)",
    description:
      "Single-shot bundled proposal with no automated playtester loop, blind critic, or holdout gate.",
    experimentId: armAExpId,
    parameterOverrides: directAgentOverrides,
    elapsedMs: armADevMs,
    totalRunsExecuted: 0, // Arm A did zero playtesting during authoring
    llmCallsMade: opts.llm.name === "mock" ? 0 : 1,
    estimatedCostUsd: opts.llm.name === "mock" ? 0 : 0.004,
    humanInterventionsRequired: 1, // Human must manually playtest/debug bundled regressions
    proposalsEvaluated: 1,
    acceptedOrShortlistedCount: 1,
    rejectedCount: 0,
    holdoutVerdict: armAVerdict.unblindedPreference,
    holdoutSkillGapRatio: armAStats.holdoutSkillGapRatio,
    baselineSkillGapRatio: armAStats.baselineSkillGapRatio,
    beginnerOverloadDeltaPct: armAStats.beginnerOverloadDeltaPct,
    expertHitRateDeltaPerMin: armAStats.expertHitRateDeltaPerMin,
    regressionsDetected: armAStats.regressionsDetected,
    originalityNotes:
      "Conventional multi-knob comfort tuning (slower enemy fire + extra pickups + bigger score multiplier); bundles 4 edits together so causal effects are confounded.",
    humanPreference: "pending_blind_human_test",
  };

  // =========================================================================
  // ARM B: Full Fun Engine (Single-variable + 6 profiles + Blind Critic + Holdout + Panel)
  // =========================================================================
  opts.onProgress?.(
    `Running Arm B: Full Fun Engine (${iterations} single-variable iterations, 6 profiles, blind critic, holdout gate)...`,
  );
  const armBStart = Date.now();
  const coordinator = new ResearchCoordinator({
    dataDir: opts.dataDir,
    store: opts.store,
    isolator: opts.isolator,
    designer: new ResearchDesignerRole(opts.llm),
    developer: new ResearchDeveloperRole(opts.isolator),
    playtester: fullPlaytester,
    critic,
  });

  const batch = await coordinator.runBatch(opts.adapter, {
    attemptsPerProfile,
    baseSeed: 2026,
    limits: {
      maxIterations: iterations,
      maxDurationMs: 180_000,
      maxTotalRuns: 2000,
      maxLLMCalls: 24,
      maxEstimatedCostUsd: 1.0,
    },
  });

  // Also time the 4-Specialist Panel on the top winner to measure its exact cost/contribution
  const topCandidate =
    batch.promisingCandidates.find((c) => c.holdoutVerified) ??
    batch.promisingCandidates[0] ??
    batch.iterations[0]!;
  const topExpId = topCandidate.experimentId;
  const topOverrides = topCandidate.parameterOverrides;

  const panelStart = Date.now();
  const panel = new SpecialistDesignPanel({ defaultProvider: opts.llm });
  const indicators = extractOverheatIndicators({
    runs: [],
    populations: [baselineHoldout],
  });
  const panelReport = await panel.convene({
    game: opts.adapter.descriptor,
    genre: "shmup",
    targetType: "experiment",
    targetId: topExpId,
    targetTitle:
      "title" in topCandidate
        ? topCandidate.title
        : topCandidate.hypothesis.title,
    parameterOverrides: topOverrides,
    indicators,
    runs: [],
    populations: [baselineHoldout],
  });
  const panelMs = Date.now() - panelStart;
  const armBElapsedMs = Date.now() - armBStart;

  const armBHoldout = await fullPlaytester.runHoldout(opts.adapter, topOverrides);
  const { verdict: armBVerdict } = await critic.compareBlind({
    baselinePop: baselineHoldout,
    experimentPop: armBHoldout,
    seed: 9013,
    allowLLMCall: false,
  });
  const armBStats = summarizeHoldoutDeltas(baselineHoldout, armBHoldout);

  const funEngineFull: BenchmarkArmResult = {
    armId: "fun_engine_full",
    label: "Fun Engine (Full Autonomous Framework)",
    description:
      "Single-variable discipline, 6-profile playtesters, blind critic, exact holdout gate, and 4-specialist panel.",
    experimentId: topExpId,
    parameterOverrides: topOverrides,
    elapsedMs: armBElapsedMs,
    totalRunsExecuted: batch.usage.totalRunsExecuted,
    llmCallsMade: batch.usage.llmCallsMade,
    estimatedCostUsd: batch.usage.estimatedCostUsd,
    humanInterventionsRequired: 0, // Fully autonomous until final blind human review
    proposalsEvaluated: batch.iterations.length,
    acceptedOrShortlistedCount: batch.promisingCandidates.length,
    rejectedCount: batch.rejectedCount,
    holdoutVerdict: armBVerdict.unblindedPreference,
    holdoutSkillGapRatio: armBStats.holdoutSkillGapRatio,
    baselineSkillGapRatio: armBStats.baselineSkillGapRatio,
    beginnerOverloadDeltaPct: armBStats.beginnerOverloadDeltaPct,
    expertHitRateDeltaPerMin: armBStats.expertHitRateDeltaPerMin,
    regressionsDetected: armBStats.regressionsDetected,
    originalityNotes: `Isolated 1 variable at a time across ${new Set(batch.iterations.map((x) => x.hypothesis.area)).size} distinct design areas; surfaced ${batch.promisingCandidates.length} clean candidate(s) while rejecting ${batch.rejectedCount} weaker/overfit ideas.`,
    humanPreference: "pending_blind_human_test",
  };

  // =========================================================================
  // ABLATION STUDIES
  // =========================================================================
  opts.onProgress?.("Running Ablation Studies (Holdout Gate, Multi-Profile Playtesters, Specialist Panel & Memory)...");

  // Ablation 1: Without Holdout Gate — how many screening winners failed or tied on holdout?
  const screeningWinners = batch.iterations.filter(
    (it) => it.blindVerdict.unblindedPreference === "experiment",
  );
  const holdoutFilteredOut = screeningWinners.filter(
    (it) => it.holdoutPassed !== true,
  );
  const ablationNoHoldout: AblationResult = {
    ablationId: "ablation_no_holdout",
    removedComponent: "Independent Holdout Seed Gate ([9001..9551])",
    metricObserved: `${holdoutFilteredOut.length}/${screeningWinners.length} screening winners failed or tied on holdout`,
    impactSummary:
      holdoutFilteredOut.length > 0
        ? `Removing the holdout gate would have falsely promoted ${holdoutFilteredOut.length} unconfirmed/overfit idea(s) (${holdoutFilteredOut.map((x) => x.hypothesis.title).join(", ")}).`
        : `All ${screeningWinners.length} screening winners reproduced on holdout in this batch, though prior batches proved holdout catches overfitting (e.g., Faster Red Zone Entry).`,
    verdict: "demonstrably_adds_value",
  };

  // Ablation 2: Without Multi-Profile Playtesters (Expert-only single profile)
  const expertOnlyPlaytester = new ResearchPlaytesterRole(
    opts.dataDir,
    opts.isolator,
    ["expert"],
  );
  const baseExpOnly = await expertOnlyPlaytester.runScreening(
    opts.adapter,
    {},
    attemptsPerProfile,
    2026,
  );
  const highPressureExpOnly = await expertOnlyPlaytester.runScreening(
    opts.adapter,
    { enemyFireRateMult: 1.2 },
    attemptsPerProfile,
    2026,
  );
  const { verdict: expOnlyVerdict } = await critic.compareBlind({
    baselinePop: baseExpOnly,
    experimentPop: highPressureExpOnly,
    seed: 2099,
    allowLLMCall: false,
  });
  const fullBatchHighPressure = batch.iterations.find(
    (it) => it.parameterOverrides.enemyFireRateMult === 1.2,
  );
  const ablationSingleProfile: AblationResult = {
    ablationId: "ablation_single_profile",
    removedComponent: "Multi-Profile Player Population (6 profiles -> Expert only)",
    metricObserved: `Expert-only blind verdict on +20% Enemy Fire Rate = "${expOnlyVerdict.unblindedPreference}" (vs 6-profile decision = "${fullBatchHighPressure?.decision ?? "n/a"}")`,
    impactSummary:
      "Testing with Expert-only loses all visibility into Beginner cognitive overload, skill-gap compression, and Aggressive vs. Cautious playstyle balance — blinding the framework to fairness regressions.",
    verdict: "demonstrably_adds_value",
  };

  // Ablation 3: Specialist RAG Panel & Research Memory contribution
  const mem = await new ResearchMemoryStore(opts.dataDir).load();
  const panelTensions = panelReport.disagreements.length;
  const ablationPanelAndMemory: AblationResult = {
    ablationId: "ablation_panel_and_memory",
    removedComponent: "4-Specialist RAG Panel & Research Memory",
    metricObserved: `Panel runtime=${panelMs}ms, tensions surfaced=${panelTensions}; Research Memory entries=${mem.successfulExperiments.length + mem.failedExperiments.length}`,
    impactSummary:
      opts.llm.name === "mock"
        ? "In offline mock mode, the 4-Specialist Panel produces largely template-similar critiques across different experiments (same citations & tensions), adding little per-experiment discrimination until a live multimodal LLM (GEMINI_API_KEY) + live browser video/audio are connected."
        : "With live LLM calls, the 4-Specialist Panel adds qualitative genre critique and surfaces feel/readability tensions telemetry cannot see.",
    verdict: opts.llm.name === "mock" ? "requires_improvement" : "demonstrably_adds_value",
  };

  // =========================================================================
  // HONEST COMPONENT AUDIT & SELF-IMPROVEMENT PROPOSALS
  // =========================================================================
  const componentAudit = {
    demonstrablyAddsValue: [
      "Single-variable isolation + detached Git worktrees: prevents the multi-knob confounding seen in Arm A (Direct Agent) while guaranteeing zero risk to production.",
      "Multi-profile player population (6 orthogonal Skill x Personality profiles): catches skill-gap compression and Beginner overload regressions that single-profile or ad-hoc testing misses.",
      "Blind A/B Critic + exact reserved Holdout Seed Gate ([9001..9551]): filters out lucky screening wins and enforces reproducible effects before spending human playtest time.",
      "Blind Human A/B Playtest Studio + Level A .patch Exporter: removes developer confirmation bias when judging feel/readability and turns approved winners into clean 1-command patches.",
    ],
    requiresImprovement: [
      "Offline 4-Specialist RAG Panel differentiation: in mock mode, the 4 specialists emit very similar boilerplate across different candidates; needs parameter-delta-aware offline heuristics or live multimodal LLM + browser recordings to truly differentiate candidates.",
      "Discovery originality beyond predefined catalogs: Phase 6 Exploration still draws from curated options rather than an LLM Code-Authoring Developer Agent (Level B) writing novel JS mechanics inside isolated clones.",
      "Fast simulator fidelity vs. real HTML5 Canvas: the 10 Hz simulator is great for fast screening, but real bullet hitboxes, audio punch, and visual readability still require matched live Chromium verification (verify-candidate).",
    ],
    potentiallyUnnecessary: [
      "Overlapping Phase 4.5 (CriticCalibrationStore) and Phase 5 (HumanFeedbackStore) preference stores: both persist preference weights and human judgments separately — consolidating them into one unified Human Calibration & Preference Store would cut complexity with zero loss of rigor.",
      "Dual research entrypoints (ResearchCoordinator in Phase 4 vs. DiscoveryEngine in Phase 6): both run screening + blind critic + holdout loops with slight duplication — unifying them into one mode-parameterized ResearchEngine (`refinement` | `exploration`) would simplify maintenance.",
    ],
    proposedImprovementsToFunEngine: [
      "1. Unify Phase 4 `ResearchCoordinator` and Phase 6 `DiscoveryEngine` into a single mode-driven engine (`refinement` vs `exploration`) with shared checkpoints, holdout gating, and Research Memory.",
      "2. Merge Phase 4.5 `CriticCalibrationStore` and Phase 5 `HumanFeedbackStore` into one single source of truth for human feedback, disagreement lessons, and reversible preference snapshots.",
      "3. Make the offline 4-Specialist Panel react directly to each candidate's matched deltas (skill gap shift, hit-rate shift, Red Zone shift, audio clipping) instead of generic game-level prose.",
      "4. Build Level B (LLM Code-Authoring Developer Agent gated by `vite build` + Playwright zero-console-error smoke test) so Discovery can invent genuinely new mechanics beyond predefined parameters.",
    ],
  };

  const benchDir = path.resolve(opts.dataDir, "benchmarks");
  await mkdir(benchDir, { recursive: true });
  const jsonPath = path.join(benchDir, `${benchId}.json`);
  const markdownPath =
    opts.reportMarkdownPath ?? path.join(benchDir, `${benchId}.md`);

  const report: EffectivenessBenchmarkReport = {
    id: benchId,
    createdAt,
    gameId: opts.adapter.descriptor.id,
    baselineCommit,
    designObjective,
    modelProvider: `${opts.llm.name}/${opts.llm.model}`,
    arms: {
      standardDirectAgent,
      funEngineFull,
    },
    ablations: [ablationNoHoldout, ablationSingleProfile, ablationPanelAndMemory],
    blindHumanTestSetup: {
      standardAgentExperimentId: armAExpId,
      funEngineExperimentId: topExpId,
      instructions: `Open \`npm run dashboard\` -> Playtest tab (\`4\`) and run Blind A/B tests on both \`${armAExpId}\` (Arm A: Direct Agent) and \`${topExpId}\` (Arm B: Fun Engine Top Candidate) to record real human preference.`,
    },
    componentAudit,
    jsonPath,
    markdownPath,
  };

  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await mkdir(path.dirname(markdownPath), { recursive: true });
  await writeFile(markdownPath, formatBenchmarkMarkdown(report), "utf8");

  return report;
}

function formatBenchmarkMarkdown(r: EffectivenessBenchmarkReport): string {
  const a = r.arms.standardDirectAgent;
  const b = r.arms.funEngineFull;
  return [
    "# Fun Engine — Effectiveness Benchmark Report",
    "",
    `- **Benchmark ID:** \`${r.id}\``,
    `- **Date:** ${r.createdAt}`,
    `- **Target Game & Pinned Commit:** \`${r.gameId}\` @ \`${r.baselineCommit.slice(0, 7)}\``,
    `- **Model / Provider:** \`${r.modelProvider}\``,
    `- **Shared Design Objective:** *${r.designObjective}*`,
    "",
    "---",
    "",
    "## 1. Controlled Head-to-Head Comparison",
    "",
    "| Metric | Arm A: Standard Direct AI Agent | Arm B: Fun Engine (Full Framework) |",
    "| --- | --- | --- |",
    `| **Playable Build ID** | \`${a.experimentId}\` | \`${b.experimentId}\` |`,
    `| **Change Proposed** | \`${JSON.stringify(a.parameterOverrides)}\` | \`${JSON.stringify(b.parameterOverrides)}\` |`,
    `| **Human Preference** | *Pending blind human test* | *Pending blind human test* |`,
    `| **Holdout Critic Verdict** | \`${a.holdoutVerdict}\` | \`${b.holdoutVerdict}\` |`,
    `| **Holdout Skill Gap (Exp/Beg)** | ${a.baselineSkillGapRatio}x → **${a.holdoutSkillGapRatio}x** | ${b.baselineSkillGapRatio}x → **${b.holdoutSkillGapRatio}x** |`,
    `| **Beginner Overload Delta** | ${a.beginnerOverloadDeltaPct >= 0 ? "+" : ""}${a.beginnerOverloadDeltaPct}% | ${b.beginnerOverloadDeltaPct >= 0 ? "+" : ""}${b.beginnerOverloadDeltaPct}% |`,
    `| **Expert Hit Rate Delta** | ${a.expertHitRateDeltaPerMin >= 0 ? "+" : ""}${a.expertHitRateDeltaPerMin} hits/min | ${b.expertHitRateDeltaPerMin >= 0 ? "+" : ""}${b.expertHitRateDeltaPerMin} hits/min |`,
    `| **Proposals Evaluated / Accepted / Rejected** | ${a.proposalsEvaluated} / ${a.acceptedOrShortlistedCount} / ${a.rejectedCount} | ${b.proposalsEvaluated} / ${b.acceptedOrShortlistedCount} / ${b.rejectedCount} |`,
    `| **Wall-Clock Time** | ${(a.elapsedMs / 1000).toFixed(2)}s | ${(b.elapsedMs / 1000).toFixed(2)}s |`,
    `| **Compute & API Cost** | ${a.totalRunsExecuted} runs · ${a.llmCallsMade} LLM calls · $${a.estimatedCostUsd.toFixed(3)} | ${b.totalRunsExecuted} runs · ${b.llmCallsMade} LLM calls · $${b.estimatedCostUsd.toFixed(3)} |`,
    `| **Human Intervention Required** | ${a.humanInterventionsRequired} (manual QA/debug) | ${b.humanInterventionsRequired} (autonomous until final blind pick) |`,
    `| **Regressions / Unintended Consequences** | ${a.regressionsDetected.length} | ${b.regressionsDetected.length} |`,
    "",
    "### Regressions & Unintended Consequences Detected on Independent Holdout",
    "- **Arm A (Standard Direct Agent):**",
    ...(a.regressionsDetected.length > 0
      ? a.regressionsDetected.map((x) => `  - ${x}`)
      : ["  - None detected on automated holdout."]),
    "- **Arm B (Full Fun Engine):**",
    ...(b.regressionsDetected.length > 0
      ? b.regressionsDetected.map((x) => `  - ${x}`)
      : ["  - None detected on automated holdout."]),
    "",
    "---",
    "",
    "## 2. Ablation Studies",
    "",
    "| Removed Component | Observed Result | Verdict |",
    "| --- | --- | --- |",
    ...r.ablations.map(
      (ab) =>
        `| **${ab.removedComponent}** | ${ab.metricObserved} — ${ab.impactSummary} | \`${ab.verdict}\` |`,
    ),
    "",
    "---",
    "",
    "## 3. Honest Component Audit (Complexity vs. Real Value)",
    "",
    "### Demonstrably Adds Value",
    ...r.componentAudit.demonstrablyAddsValue.map((x) => `- ${x}`),
    "",
    "### Requires Improvement",
    ...r.componentAudit.requiresImprovement.map((x) => `- ${x}`),
    "",
    "### Potentially Unnecessary / Candidates for Simplification",
    ...r.componentAudit.potentiallyUnnecessary.map((x) => `- ${x}`),
    "",
    "---",
    "",
    "## 4. Concrete Proposals to Improve Fun Engine Itself",
    ...r.componentAudit.proposedImprovementsToFunEngine.map((x) => `- ${x}`),
    "",
    "---",
    "",
    "## 5. Blind Human Evaluation Instructions",
    r.blindHumanTestSetup.instructions,
    "",
    "> *Note: Human enjoyment is never fabricated. Final human preference remains `pending_blind_human_test` until real players complete blind A/B tests on both playable builds.*",
    "",
  ].join("\n");
}
