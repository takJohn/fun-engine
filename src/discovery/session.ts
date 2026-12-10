import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  ExperimentStore,
  GameAdapter,
  LLMProvider,
  WorkspaceIsolator,
} from "../core/interfaces.js";
import type { ExperimentRecord, ParameterOverrides } from "../core/types.js";
import type { HumanFeedbackStore } from "../human/store.js";
import { BlindGameCriticRole } from "../research/blind-critic.js";
import { DEFAULT_RESEARCH_LIMITS } from "../research/coordinator.js";
import { ResearchPlaytesterRole } from "../research/playtester.js";
import type {
  CoordinatorDecision,
  ResearchBudgetLimits,
  ResearchBudgetUsage,
} from "../research/types.js";
import { ResearchMemoryStore } from "./memory.js";
import { DiscoveryReportStore } from "./reporter.js";
import type {
  DiscoveryCategory,
  DiscoveryCheckpoint,
  DiscoveryHypothesis,
  DiscoveryIterationRecord,
  DiscoveryMode,
  DistinctVariantEntry,
  InteractionOutcome,
  PeriodicResearchReport,
  ResearchMemoryState,
} from "./types.js";

interface SeededDiscoveryIdea {
  mode: DiscoveryMode;
  category: DiscoveryCategory;
  nicheTag: string;
  title: string;
  rationale: string;
  expectedHumanExperience: string;
  parameterOverrides: ParameterOverrides;
}

const EXPLORATION_CATALOG: readonly SeededDiscoveryIdea[] = [
  {
    mode: "exploration",
    category: "game_mode",
    nicheTag: "graze-vampire-mode",
    title: "Graze Vampire Mode (Risk-Reward Shield Sustain)",
    rationale:
      "Turns bullet grazing into a core survival loop: high-skill close dodges vent 1.75x heat and sustain aggressive play.",
    expectedHumanExperience:
      "Encourages daring close-quarters weaving instead of passive back-wall camping.",
    parameterOverrides: { gameMode: "graze_vampire" },
  },
  {
    mode: "exploration",
    category: "game_mode",
    nicheTag: "overdrive-blitz-mode",
    title: "Overdrive Blitz Mode (High-Tempo Red Zone Loop)",
    rationale:
      "Accelerates heat buildup and shortens vent lockout so players cycle rapidly between white-hot Red Zone bursts and specials.",
    expectedHumanExperience:
      "Creates a relentless, musical rhythm of build-heat -> burst -> vent.",
    parameterOverrides: { gameMode: "overdrive_blitz" },
  },
  {
    mode: "exploration",
    category: "game_mode",
    nicheTag: "bullet-time-vent-mode",
    title: "Bullet-Time Vent Mode (Tactical Slowdown Release)",
    rationale:
      "Slows incoming enemy bullet tempo around Overheat Specials to give heroic recovery windows without removing density.",
    expectedHumanExperience:
      "Makes triggering specials feel cinematic and tactically decisive.",
    parameterOverrides: { gameMode: "bullet_time_vent" },
  },
  {
    mode: "exploration",
    category: "enemy_behavior",
    nicheTag: "telegraphed-burst-ai",
    title: "Telegraphed Burst Enemy AI (Distinct Tension-Release)",
    rationale:
      "Spaces enemy volleys into crisp, faster, clearly telegraphed bursts with breathing room between attacks.",
    expectedHumanExperience:
      "Sharper arcade phrasing that feels fairer and more readable while keeping high adrenaline.",
    parameterOverrides: { enemyBehaviorMod: "telegraphed_burst" },
  },
  {
    mode: "exploration",
    category: "control_scheme",
    nicheTag: "snap-dodge-controls",
    title: "Snap-Dodge Counter-Thrust Handling",
    rationale:
      "Tests snappier acceleration and reversal agility inspired by Steve Swink's asymmetric movement envelopes.",
    expectedHumanExperience:
      "Ship feels razor-sharp when micro-dodging through tight bullet lanes.",
    parameterOverrides: { controlSchemeMod: "snap_dodge_boost" },
  },
  {
    mode: "exploration",
    category: "unconventional_idea",
    nicheTag: "glass-cannon-arcade",
    title: "Glass Cannon Arcade Mode (High Firepower / Tight Margin)",
    rationale:
      "Tests an unconventional non-easier direction: +38% weapon firepower with -2 armor for pure high-stakes arcade tension.",
    expectedHumanExperience:
      "Polarizing, high-adrenaline variant aimed at veteran shmup players.",
    parameterOverrides: { gameMode: "glass_cannon" },
  },
  {
    mode: "exploration",
    category: "control_scheme",
    nicheTag: "twin-pulse-focus",
    title: "Twin-Pulse Focus Fire Scheme",
    rationale:
      "Increases fire-rate responsiveness for players who commit to sustained precision alignment.",
    expectedHumanExperience:
      "Rewards deliberate positioning and target tracking with snappier DPS feedback.",
    parameterOverrides: { controlSchemeMod: "twin_pulse_focus" },
  },
  {
    mode: "exploration",
    category: "enemy_behavior",
    nicheTag: "kamikaze-swarm-ai",
    title: "Kamikaze Swarm Pacing (Aggressive Wave Pressure)",
    rationale:
      "Compresses wave intervals to test whether constant popcorn-enemy momentum feels more exhilarating.",
    expectedHumanExperience:
      "Non-stop arcade momentum with frequent target prioritization.",
    parameterOverrides: { enemyBehaviorMod: "kamikaze_swarm" },
  },
];

const REFINEMENT_CATALOG: readonly SeededDiscoveryIdea[] = [
  {
    mode: "refinement",
    category: "parameter_refinement",
    nicheTag: "snappy-vent-recovery",
    title: "Snappier Post-Special Recovery (-20% Lockout)",
    rationale:
      "Reduces post-special vulnerability window while preserving OVERHEAT's core risk-reward identity.",
    expectedHumanExperience:
      "Specials feel cleaner and less punishing without becoming free.",
    parameterOverrides: { lockoutDurationMult: 0.8 },
  },
  {
    mode: "refinement",
    category: "parameter_refinement",
    nicheTag: "readable-bullet-arcs",
    title: "Readable Bullet Arcs (-10% Bullet Speed)",
    rationale:
      "Slightly widens the human reaction window on dense spreads while keeping patterns intact.",
    expectedHumanExperience:
      "Dodging feels fairer and more intentional, especially for newer players.",
    parameterOverrides: { bulletSpeedMult: 0.9 },
  },
  {
    mode: "refinement",
    category: "parameter_refinement",
    nicheTag: "expressive-shoulder-bursts",
    title: "More Expressive Shoulder Bursts (-20% Cooldown)",
    rationale:
      "Lets players weave shoulder specials into primary combat more rhythmically.",
    expectedHumanExperience:
      "Richer two-button cadence and stronger weapon identity.",
    parameterOverrides: { shoulderCdMult: 0.8 },
  },
  {
    mode: "refinement",
    category: "parameter_refinement",
    nicheTag: "stronger-hitstop-feel",
    title: "Stronger Hitstop & Directional Shake (+30%)",
    rationale:
      "Amplifies kinesthetic impact for human blind A/B testing of feel vs. bullet readability.",
    expectedHumanExperience:
      "Punchier kills and impacts — requires human check on bullet readability.",
    parameterOverrides: { hitstopMult: 1.3 },
  },
];

export interface DiscoveryEngineOptions {
  dataDir: string;
  store: ExperimentStore;
  isolator: WorkspaceIsolator;
  playtester: ResearchPlaytesterRole;
  critic: BlindGameCriticRole;
  llm?: LLMProvider;
  humanFeedbackStore?: HumanFeedbackStore;
}

export interface RunDiscoveryOptions {
  mode: DiscoveryMode;
  attemptsPerProfile?: number;
  baseSeed?: number;
  limits?: Partial<ResearchBudgetLimits>;
  signal?: AbortSignal;
  resumeSessionId?: string;
  onProgress?: (msg: string) => void;
}

/**
 * Phase 6: Open-Ended Autonomous Game Design Discovery Engine.
 *
 * Supports:
 * - Refinement vs. Exploration modes
 * - Novel mechanics, game modes, enemy behaviors, control schemes, combinations, and revisiting failed ideas
 * - Persistent cross-game Research Memory
 * - Diverse Variant Portfolio (distinct niches rather than a single optimum)
 * - Bounded compute/time/spending budgets, AbortSignal + file cancellation, and per-iteration checkpoints
 * - Periodic JSON + Markdown research reports
 */
export class DiscoveryEngine {
  private readonly checkpointsDir: string;
  readonly memoryStore: ResearchMemoryStore;
  readonly reportStore: DiscoveryReportStore;

  constructor(private readonly opts: DiscoveryEngineOptions) {
    this.checkpointsDir = path.join(opts.dataDir, "discovery", "checkpoints");
    this.memoryStore = new ResearchMemoryStore(opts.dataDir);
    this.reportStore = new DiscoveryReportStore(opts.dataDir);
  }

  async requestCancel(sessionId: string): Promise<void> {
    await mkdir(this.checkpointsDir, { recursive: true });
    await writeFile(
      path.join(this.checkpointsDir, `${sessionId}.cancel`),
      new Date().toISOString(),
      "utf8",
    );
  }

  private async isCancelled(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) return true;
    try {
      await stat(path.join(this.checkpointsDir, `${sessionId}.cancel`));
      return true;
    } catch {
      return false;
    }
  }

  async loadCheckpoint(sessionId: string): Promise<DiscoveryCheckpoint | null> {
    try {
      const raw = await readFile(
        path.join(this.checkpointsDir, `${sessionId}.json`),
        "utf8",
      );
      return JSON.parse(raw) as DiscoveryCheckpoint;
    } catch {
      return null;
    }
  }

  private async saveCheckpoint(cp: DiscoveryCheckpoint): Promise<void> {
    await mkdir(this.checkpointsDir, { recursive: true });
    cp.updatedAt = new Date().toISOString();
    await writeFile(
      path.join(this.checkpointsDir, `${cp.sessionId}.json`),
      JSON.stringify(cp, null, 2) + "\n",
      "utf8",
    );
  }

  async runSession(
    adapter: GameAdapter,
    options: RunDiscoveryOptions,
  ): Promise<{
    checkpoint: DiscoveryCheckpoint;
    report: PeriodicResearchReport;
    memory: ResearchMemoryState;
  }> {
    const startMs = Date.now();
    const attemptsPerProfile = options.attemptsPerProfile ?? 4;
    const baseSeed = options.baseSeed ?? 2026;
    const limits: ResearchBudgetLimits = {
      ...DEFAULT_RESEARCH_LIMITS,
      maxIterations: 8,
      ...options.limits,
    };

    // Sync Phase 5 human preference patterns into persistent Research Memory
    await this.memoryStore.syncHumanPreferences(this.opts.humanFeedbackStore);

    let checkpoint: DiscoveryCheckpoint;
    let baselinePop;
    let baselineHoldoutPop;

    if (options.resumeSessionId) {
      const loaded = await this.loadCheckpoint(options.resumeSessionId);
      if (!loaded) {
        throw new Error(
          `Discovery checkpoint not found: ${options.resumeSessionId}`,
        );
      }
      checkpoint = { ...loaded, status: "running", limits };
      options.onProgress?.(
        `Resuming discovery session ${checkpoint.sessionId} from iteration ${checkpoint.iterations.length}...`,
      );
      baselinePop = await this.opts.playtester.runScreening(
        adapter,
        {},
        attemptsPerProfile,
        baseSeed,
      );
      baselineHoldoutPop = await this.opts.playtester.runHoldout(adapter, {});
    } else {
      const sessionId = `disc-${options.mode}-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
      const baseWs = await this.opts.isolator.isolate(
        `base-${sessionId}`,
        adapter.descriptor,
      );
      const baselineVersion = baseWs.sourceCommit ?? "unversioned";
      await this.opts.isolator.cleanup(baseWs);

      options.onProgress?.(
        `Starting Phase 6 ${options.mode.toUpperCase()} session ${sessionId} (baseline ${baselineVersion.slice(0, 7)})...`,
      );

      baselinePop = await this.opts.playtester.runScreening(
        adapter,
        {},
        attemptsPerProfile,
        baseSeed,
      );
      baselineHoldoutPop = await this.opts.playtester.runHoldout(adapter, {});

      const baselineExpId = `base-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
      const baseRec: ExperimentRecord = {
        id: baselineExpId,
        gameId: adapter.descriptor.id,
        isBaseline: true,
        baselineVersion,
        status: "evaluated",
        changesMade: [],
        testConditions: {
          mode: "simulated",
          personas: baselinePop.profiles.map((p) => p.profileId),
          seeds: baselinePop.seeds,
          deterministicSeeded: true,
          baselineCommit: baselineVersion,
        },
        parameterOverrides: {},
        playtestRuns: [],
        humanFeedback: [],
        conclusions: `Phase 6 ${options.mode} baseline (${baselinePop.id}, holdout ${baselineHoldoutPop.id}).`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await this.opts.store.saveExperiment(baseRec);

      const usage: ResearchBudgetUsage = {
        iterationsCompleted: 0,
        elapsedMs: 0,
        totalRunsExecuted:
          baselinePop.profiles.length * baselinePop.attemptsPerProfile +
          baselineHoldoutPop.profiles.length *
            baselineHoldoutPop.attemptsPerProfile,
        llmCallsMade: 0,
        estimatedCostUsd: 0,
        stoppedReason: "completed_iterations",
      };

      checkpoint = {
        sessionId,
        gameId: adapter.descriptor.id,
        mode: options.mode,
        status: "running",
        baselineExperimentId: baselineExpId,
        baselineVersion,
        baselinePopulationId: baselinePop.id,
        baselineHoldoutPopulationId: baselineHoldoutPop.id,
        limits,
        usage,
        iterations: [],
        curatedVariants: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await this.saveCheckpoint(checkpoint);
    }

    // Seed unexplored hypotheses into memory so reports always surface next steps
    const catalog =
      options.mode === "exploration" ? EXPLORATION_CATALOG : REFINEMENT_CATALOG;
    await this.memoryStore.addUnexploredHypotheses(
      catalog.map((c) => ({
        id: `dhyp-${randomUUID().slice(0, 6)}`,
        gameId: adapter.descriptor.id,
        mode: c.mode,
        category: c.category,
        title: c.title,
        nicheTag: c.nicheTag,
        rationale: c.rationale,
        expectedHumanExperience: c.expectedHumanExperience,
        parameterOverrides: c.parameterOverrides,
        noveltyScore: c.mode === "exploration" ? 0.85 : 0.45,
        createdAt: new Date().toISOString(),
      })),
    );

    const startIter = checkpoint.iterations.length + 1;
    for (let i = startIter; i <= limits.maxIterations; i++) {
      // Cancellation check
      if (await this.isCancelled(checkpoint.sessionId, options.signal)) {
        checkpoint.status = "cancelled";
        checkpoint.usage.stoppedReason = "time_limit";
        options.onProgress?.(
          `Session ${checkpoint.sessionId} cleanly cancelled at iteration ${i - 1}.`,
        );
        await this.saveCheckpoint(checkpoint);
        break;
      }

      // Budget checks
      checkpoint.usage.elapsedMs = Date.now() - startMs;
      if (checkpoint.usage.elapsedMs >= limits.maxDurationMs) {
        checkpoint.usage.stoppedReason = "time_limit";
        break;
      }
      if (checkpoint.usage.totalRunsExecuted >= limits.maxTotalRuns) {
        checkpoint.usage.stoppedReason = "compute_limit";
        break;
      }
      if (checkpoint.usage.estimatedCostUsd >= limits.maxEstimatedCostUsd) {
        checkpoint.usage.stoppedReason = "cost_limit";
        break;
      }

      const mem = await this.memoryStore.load();
      const hypothesis = this.proposeNextDiverseHypothesis(
        adapter.descriptor.id,
        checkpoint,
        mem,
      );
      if (!hypothesis) {
        checkpoint.usage.stoppedReason = "no_more_hypotheses";
        break;
      }

      options.onProgress?.(
        `  [${i}/${limits.maxIterations}] (${hypothesis.category}) ${hypothesis.title}...`,
      );

      const expId = `exp-${adapter.descriptor.id}-${randomUUID().slice(0, 8)}`;
      const validatedOverrides = adapter.validateOverrides(
        hypothesis.parameterOverrides,
      );

      const expPop = await this.opts.playtester.runScreening(
        adapter,
        validatedOverrides,
        attemptsPerProfile,
        baseSeed,
      );
      checkpoint.usage.totalRunsExecuted +=
        expPop.profiles.length * expPop.attemptsPerProfile;

      const { verdict } = await this.opts.critic.compareBlind({
        baselinePop,
        experimentPop: expPop,
        seed: baseSeed + i * 73,
        allowLLMCall: false,
        area: hypothesis.category,
        targetVariable: Object.keys(validatedOverrides)[0],
      });

      let decision: CoordinatorDecision;
      let decisionReason: string;
      let holdoutPopulationId: string | undefined;
      let holdoutPassed: boolean | undefined;

      if (verdict.unblindedPreference === "experiment") {
        const holdoutPop = await this.opts.playtester.runHoldout(
          adapter,
          validatedOverrides,
        );
        checkpoint.usage.totalRunsExecuted +=
          holdoutPop.profiles.length * holdoutPop.attemptsPerProfile;
        holdoutPopulationId = holdoutPop.id;

        const { verdict: holdoutVerdict } = await this.opts.critic.compareBlind(
          {
            baselinePop: baselineHoldoutPop,
            experimentPop: holdoutPop,
            seed: baseSeed + i * 97 + 1,
            allowLLMCall: false,
          },
        );

        if (
          holdoutVerdict.unblindedPreference === "experiment" &&
          holdoutPop.allDifferentiationChecksPassed
        ) {
          holdoutPassed = true;
          decision = "further_investigate";
          decisionReason =
            "Blind critic preferred experiment on screening AND confirmed on exact holdout seeds.";
        } else if (
          holdoutVerdict.unblindedPreference === "tie" &&
          holdoutPop.allDifferentiationChecksPassed
        ) {
          holdoutPassed = false;
          decision = "inconclusive_on_holdout";
          decisionReason =
            "Promising on screening, but tied on holdout — screening advantage did not reproduce (inconclusive).";
        } else {
          holdoutPassed = false;
          decision = "rejected_on_holdout";
          decisionReason = `Promising on screening, but rejected on independent holdout (${holdoutVerdict.rationale}).`;
          await this.memoryStore.recordContradiction({
            gameId: adapter.descriptor.id,
            subject: hypothesis.title,
            findingA: "Blind critic preferred experiment on screening seeds.",
            findingB: "Rejected on independent holdout seeds.",
            experimentIds: [expId],
          });
        }
      } else if (
        verdict.unblindedPreference === "tie" &&
        (hypothesis.category === "control_scheme" ||
          hypothesis.parameterOverrides.hitstopMult !== undefined)
      ) {
        decision = "further_investigate";
        decisionReason =
          "Feel/control change is neutral on automated proxies; surfaced for blind human playtest.";
      } else if (verdict.unblindedPreference === "tie") {
        decision = "refine";
        decisionReason = `Blind critic rated tie vs baseline (${verdict.rationale}).`;
      } else {
        decision = "abandon";
        decisionReason = `Blind critic preferred baseline (${verdict.rationale}).`;
      }

      // Evaluate mechanic interaction when combining two parent experiments
      let interactionOutcome: InteractionOutcome | undefined;
      if (
        hypothesis.category === "mechanic_combination" &&
        hypothesis.parentExperimentIds &&
        hypothesis.parentExperimentIds.length === 2
      ) {
        const [pAId, pBId] = hypothesis.parentExperimentIds;
        const pA = mem.successfulExperiments.find(
          (e) => e.experimentId === pAId,
        );
        const pB = mem.successfulExperiments.find(
          (e) => e.experimentId === pBId,
        );
        interactionOutcome =
          decision === "further_investigate" && holdoutPassed
            ? "synergistic"
            : decision === "abandon" || decision === "rejected_on_holdout"
              ? "antagonistic"
              : "neutral";

        await this.memoryStore.recordInteraction({
          id: `inter-${randomUUID().slice(0, 6)}`,
          gameId: adapter.descriptor.id,
          experimentId: expId,
          parentAId: pAId!,
          parentBId: pBId!,
          parentATitle: pA?.title ?? pAId!,
          parentBTitle: pB?.title ?? pBId!,
          combinedOverrides: validatedOverrides,
          outcome: interactionOutcome,
          explanation: decisionReason,
          recordedAt: new Date().toISOString(),
        });
      }

      if (
        hypothesis.category === "revisit_failed_idea" &&
        hypothesis.parentExperimentIds?.[0]
      ) {
        await this.memoryStore.markFailedIdeaRevisited(
          hypothesis.parentExperimentIds[0],
        );
      }

      const isPromising =
        decision === "further_investigate" ||
        decision === "inconclusive_on_holdout";

      // Save permanent experiment record (never touches production repo)
      const expRecord: ExperimentRecord = {
        id: expId,
        gameId: adapter.descriptor.id,
        isBaseline: false,
        baselineId: checkpoint.baselineExperimentId,
        baselineVersion: checkpoint.baselineVersion,
        status: isPromising
          ? "awaiting_human_review"
          : decision === "refine"
            ? "evaluated"
            : "rejected",
        hypothesis: {
          id: hypothesis.id,
          gameId: hypothesis.gameId,
          title: hypothesis.title,
          observation: hypothesis.rationale,
          proposedChange: JSON.stringify(validatedOverrides),
          expectedHumanImpact: hypothesis.expectedHumanExperience,
          risks: [],
          parameterOverrides: validatedOverrides,
          authoredBy: "ai",
          createdAt: hypothesis.createdAt,
        },
        changesMade: [
          `Phase 6 (${options.mode}/${hypothesis.category}): ${JSON.stringify(validatedOverrides)}`,
        ],
        testConditions: {
          mode: "simulated",
          personas: expPop.profiles.map((p) => p.profileId),
          seeds: expPop.seeds,
          deterministicSeeded: true,
          baselineCommit: checkpoint.baselineVersion,
        },
        parameterOverrides: validatedOverrides,
        playtestRuns: [],
        humanFeedback: [],
        conclusions: `${decision.toUpperCase()}: ${decisionReason}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await this.opts.store.saveExperiment(expRecord);

      await this.memoryStore.recordExperimentOutcome(
        {
          experimentId: expId,
          gameId: adapter.descriptor.id,
          title: hypothesis.title,
          category: hypothesis.category,
          nicheTag: hypothesis.nicheTag,
          parameterOverrides: validatedOverrides,
          decision,
          holdoutPassed,
          summary: decisionReason,
          recordedAt: new Date().toISOString(),
          revisitHint:
            !isPromising
              ? "May succeed if paired with a complementary recovery or readability mechanic."
              : undefined,
        },
        isPromising,
      );

      if (isPromising) {
        const variant: DistinctVariantEntry = {
          variantId: `var-${randomUUID().slice(0, 6)}`,
          experimentId: expId,
          gameId: adapter.descriptor.id,
          title: hypothesis.title,
          niche: hypothesis.nicheTag,
          category: hypothesis.category,
          parameterOverrides: validatedOverrides,
          whyDistinct: hypothesis.expectedHumanExperience,
          holdoutConfirmed: Boolean(holdoutPassed),
          createdAt: new Date().toISOString(),
        };
        if (
          !checkpoint.curatedVariants.some((v) => v.niche === variant.niche)
        ) {
          checkpoint.curatedVariants.push(variant);
        }
        await this.memoryStore.upsertDistinctVariant(variant);
      }

      const iterRec: DiscoveryIterationRecord = {
        iteration: i,
        experimentId: expId,
        hypothesis,
        screeningPopulationId: expPop.id,
        holdoutPopulationId,
        blindVerdict: verdict,
        holdoutPassed,
        decision,
        decisionReason,
        interactionOutcome,
        createdAt: expRecord.createdAt,
      };
      checkpoint.iterations.push(iterRec);
      checkpoint.usage.iterationsCompleted = checkpoint.iterations.length;
      checkpoint.usage.elapsedMs = Date.now() - startMs;

      // Save persistent checkpoint after every iteration
      await this.saveCheckpoint(checkpoint);
    }

    if (checkpoint.status === "running") {
      checkpoint.status = "completed";
      checkpoint.usage.elapsedMs = Date.now() - startMs;
      await this.saveCheckpoint(checkpoint);
    }

    const finalMemory = await this.memoryStore.load();
    const report = await this.reportStore.generateAndSave(
      checkpoint,
      finalMemory,
    );

    return { checkpoint, report, memory: finalMemory };
  }

  /**
   * Selects the next diverse hypothesis:
   * - In exploration mode, interleaves novel catalog ideas, combinations of two
   *   distinct successful mechanics, and revisiting previously failed ideas
   *   under new complementary conditions.
   * - Penalizes niches/categories already explored in this session.
   */
  private proposeNextDiverseHypothesis(
    gameId: string,
    checkpoint: DiscoveryCheckpoint,
    memory: ResearchMemoryState,
  ): DiscoveryHypothesis | null {
    const testedSigs = new Set(
      checkpoint.iterations.map((it) =>
        JSON.stringify(it.hypothesis.parameterOverrides),
      ),
    );
    const usedNiches = new Set(
      checkpoint.iterations.map((it) => it.hypothesis.nicheTag),
    );

    // 1. In exploration mode, if we have >= 2 successful experiments with disjoint keys,
    // test a mechanic combination to discover synergies or antagonisms!
    if (
      checkpoint.mode === "exploration" &&
      checkpoint.iterations.length >= 2 &&
      !checkpoint.iterations.some(
        (it) => it.hypothesis.category === "mechanic_combination",
      )
    ) {
      const successes = memory.successfulExperiments.filter(
        (e) => e.gameId === gameId,
      );
      for (let a = 0; a < successes.length; a++) {
        for (let b = a + 1; b < successes.length; b++) {
          const pA = successes[a]!;
          const pB = successes[b]!;
          const keysA = Object.keys(pA.parameterOverrides);
          const keysB = Object.keys(pB.parameterOverrides);
          const disjoint = keysA.every((k) => !keysB.includes(k));
          if (!disjoint) continue;
          const combined: ParameterOverrides = {
            ...pA.parameterOverrides,
            ...pB.parameterOverrides,
          };
          const sig = JSON.stringify(combined);
          if (testedSigs.has(sig)) continue;
          return {
            id: `dhyp-${randomUUID().slice(0, 6)}`,
            gameId,
            mode: "exploration",
            category: "mechanic_combination",
            title: `Combination: ${pA.title} + ${pB.title}`,
            nicheTag: `combo-${pA.nicheTag}-${pB.nicheTag}`,
            rationale:
              "Testing whether two individually promising changes reinforce (synergy) or undermine (antagonism) each other.",
            expectedHumanExperience:
              "Combines both mechanics to check for emergent depth without clutter.",
            parameterOverrides: combined,
            parentExperimentIds: [pA.experimentId, pB.experimentId],
            noveltyScore: 0.95,
            createdAt: new Date().toISOString(),
          };
        }
      }
    }

    // 2. Revisit a previously failed idea under new complementary conditions
    if (
      checkpoint.mode === "exploration" &&
      checkpoint.iterations.length >= 3 &&
      !checkpoint.iterations.some(
        (it) => it.hypothesis.category === "revisit_failed_idea",
      )
    ) {
      const revisitable = memory.failedExperiments.find(
        (f) => f.gameId === gameId && (f.revisitedCount ?? 0) === 0,
      );
      if (revisitable) {
        const revisitedOverrides: ParameterOverrides = {
          ...revisitable.parameterOverrides,
          lockoutDurationMult: 0.8,
        };
        const sig = JSON.stringify(revisitedOverrides);
        if (!testedSigs.has(sig)) {
          return {
            id: `dhyp-${randomUUID().slice(0, 6)}`,
            gameId,
            mode: "exploration",
            category: "revisit_failed_idea",
            title: `Revisit: ${revisitable.title} (with Snappier Recovery)`,
            nicheTag: `revisit-${revisitable.nicheTag}`,
            rationale: `Revisiting previously unsuccessful idea (${revisitable.experimentId}) paired with snappier recovery (-20% lockout) to test whether it works under fairer recovery conditions.`,
            expectedHumanExperience:
              "Tests whether a bold idea that failed in isolation shines when paired with cleaner recovery.",
            parameterOverrides: revisitedOverrides,
            parentExperimentIds: [revisitable.experimentId],
            revisitTrigger:
              "New complementary recovery condition available in Research Memory.",
            noveltyScore: 0.9,
            createdAt: new Date().toISOString(),
          };
        }
      }
    }

    // 3. Otherwise pick the highest-novelty untested idea from the active mode catalog
    const catalog =
      checkpoint.mode === "exploration"
        ? EXPLORATION_CATALOG
        : REFINEMENT_CATALOG;

    const candidates = catalog
      .filter((c) => !testedSigs.has(JSON.stringify(c.parameterOverrides)))
      .sort((a, b) => {
        const penA = usedNiches.has(a.nicheTag) ? 1 : 0;
        const penB = usedNiches.has(b.nicheTag) ? 1 : 0;
        return penA - penB;
      });

    const chosen = candidates[0];
    if (!chosen) return null;

    return {
      id: `dhyp-${randomUUID().slice(0, 6)}`,
      gameId,
      mode: chosen.mode,
      category: chosen.category,
      title: chosen.title,
      nicheTag: chosen.nicheTag,
      rationale: chosen.rationale,
      expectedHumanExperience: chosen.expectedHumanExperience,
      parameterOverrides: chosen.parameterOverrides,
      noveltyScore: chosen.mode === "exploration" ? 0.85 : 0.45,
      createdAt: new Date().toISOString(),
    };
  }
}
