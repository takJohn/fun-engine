#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  AIGameCritic,
  BlindGameCriticRole,
  CalibrationStore,
  createHumanCalibrationMetrics,
  createLLMProvider,
  CriticCalibrationStore,
  DefaultExperimentEvaluator,
  DefaultGameDesignAgent,
  DEFAULT_PERSONAS,
  DisagreementAnalyzer,
  DiscoveryEngine,
  evaluateWalkForwardAccuracy,
  EvaluationStore,
  exportExperimentCopy,
  extractOverheatIndicators,
  FileExperimentStore,
  FunEngine,
  GameAdapterRegistry,
  getPersonaById,
  HumanFeedbackStore,
  isValidSkillLevel,
  OverheatAdapter,
  PanelStore,
  PlayerProfileRegistry,
  PlaywrightPlaytester,
  PopulationRunner,
  ResearchCoordinator,
  ResearchDesignerRole,
  ResearchDeveloperRole,
  ResearchMemoryStore,
  ResearchPlaytesterRole,
  runEffectivenessBenchmark,
  SafeWorkspaceIsolator,
  SimulatedPlaytester,
  SpecialistDesignPanel,
  startDashboardServer,
  verifyExperimentCandidate,
  type PlaytestRun,
  type TelemetryEvent,
} from "./index.js";

function parseArgs(argv: string[]): {
  command: string;
  positional: string[];
  flags: Record<string, string>;
} {
  const [, , command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string> = {};

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(token);
    }
  }

  return { command, positional, flags };
}

function createContext(flags: Record<string, string>) {
  const dataDir = path.resolve(flags["data-dir"] ?? ".fun-engine");
  const registry = new GameAdapterRegistry();
  registry.register(new OverheatAdapter());

  const store = new FileExperimentStore(dataDir);
  const isolator = new SafeWorkspaceIsolator(dataDir);
  const playtester =
    flags.mode === "browser"
      ? new PlaywrightPlaytester({
          headless: flags.headed !== "true",
          artifactsDir: path.join(dataDir, "artifacts"),
          defaultMaxDurationMs: flags.duration
            ? Number(flags.duration) * 1000
            : 25_000,
        })
      : new SimulatedPlaytester();

  const llmMode =
    (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto";
  const llm = createLLMProvider({ provider: llmMode, model: flags.model });

  const engine = new FunEngine({
    registry,
    store,
    isolator,
    playtester,
    evaluator: new DefaultExperimentEvaluator(),
    designAgent: new DefaultGameDesignAgent(llm),
  });

  return { dataDir, registry, store, isolator, playtester, engine };
}

function resolvePersonas(flags: Record<string, string>) {
  if (!flags.persona) return undefined;
  const p = getPersonaById(flags.persona);
  if (!p) {
    throw new Error(
      `Unknown persona "${flags.persona}". Available: ${DEFAULT_PERSONAS.map((x) => x.id).join(", ")}`,
    );
  }
  return [p];
}

function printHelp(): void {
  console.log(`Fun Engine — Powered by AI. Optimised for humans.

Usage:
  fun-engine games
  fun-engine profiles
  fun-engine population [--game overheat] [--stage 1|2|3|all] [--mech vanguard|razorwing|juggernaut|all] [--profiles beginner,intermediate,expert,aggressive,cautious,exploratory] [--attempts 6] [--mode simulated|browser] [--duration 45] [--headed]
  fun-engine evaluate   [--game overheat] [--llm auto|mock|gemini]
  fun-engine research   [--game overheat] [--iterations 12] [--attempts 6] [--max-seconds 180] [--max-runs 1500] [--max-llm-calls 24] [--max-cost-usd 1.0] [--designer-llm auto|mock|gemini] [--critic-llm auto|mock|gemini]
  fun-engine verify-candidate <experimentId> [--profiles beginner,expert] [--duration 30] [--headed] [--llm auto|mock|gemini]
  fun-engine panel      [experimentId] [--game overheat] [--llm auto|mock|gemini]
  fun-engine disagree   <experimentId> --prefer <baseline|experiment|tie> --why "..." [--reviewer <name>]
  fun-engine calibration-report [--game overheat]
  fun-engine human-playtest [experimentId] [--tester <name>] [--role owner|playtester|designer]
  fun-engine human-preferences [--revert <version>] [--add-belief "..."] [--scope individual|collective]
  fun-engine discover   [--mode exploration|refinement] [--iterations 8] [--attempts 4] [--resume <sessionId>] [--cancel <sessionId>]
  fun-engine research-memory [--game overheat]
  fun-engine export     <experimentId>
  fun-engine benchmark  [--game overheat] [--iterations 10] [--attempts 4] [--llm auto|mock|gemini]
  fun-engine calibrate  --label <name> --skill <beginner|intermediate|expert> --score <n> --survival <sec> [--hits <n>] [--seed 2026] [--notes "..."]
  fun-engine baseline   [--game overheat] [--mode simulated|browser] [--persona <id>] [--seeds 1] [--duration 20] [--headed]
  fun-engine replay    <replayJsonPath> [--game overheat] [--headed]
  fun-engine dashboard [--port 4173]
  fun-engine history   [--game overheat]
  fun-engine feedback  <experimentId> --enjoyment <1-5> --fairness <1-5> --satisfaction <1-5> [--replay true|false] [--prefer experiment|baseline|tie] [--notes "..."]

Config:
  .fun-engine.json        Persistent local config (games.overheat.localPath)
  OVERHEAT_REPO_PATH      Overrides local path to OVERHEAT repo
  OVERHEAT_GIT_URL        Overrides Git URL for OVERHEAT repo
`);
}

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv);
  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  const ctx = createContext(flags);
  const gameId = flags.game ?? "overheat";
  const seedsPerPersona = Number(flags.seeds ?? 1);
  const maxDurationMs =
    flags.duration !== undefined
      ? Number(flags.duration) === 0
        ? 0
        : Number(flags.duration) * 1000
      : undefined;
  const personas = resolvePersonas(flags);

  switch (command) {
    case "games": {
      const adapter = ctx.engine.getAdapter(gameId);
      console.log(JSON.stringify(adapter.descriptor, null, 2));
      return;
    }

    case "profiles": {
      const profileReg = new PlayerProfileRegistry();
      await profileReg.loadFromDirectory(path.join(ctx.dataDir, "profiles"));
      for (const p of profileReg.list()) {
        console.log(
          `${p.id.padEnd(14)} | skill=${p.skillTier.padEnd(12)} | pers=${p.personalityId.padEnd(11)} | react=${p.reactionDelayMs}ms | horizon=${p.predictionHorizonSec}s | threats=${String(p.maxSimultaneousThreats).padEnd(2)} | heatSkill=${p.heatManagementSkill}`,
        );
      }
      console.log(
        "\nYou can also compose any <beginner|intermediate|expert>-<balanced|aggressive|cautious|exploratory> profile on the fly (e.g., --profiles beginner-aggressive,expert-aggressive).",
      );
      return;
    }

    case "evaluate": {
      const adapter = ctx.engine.getAdapter(gameId);
      const runner = new PopulationRunner(ctx.dataDir, ctx.isolator);
      const populations = (await runner.listReports()).filter(
        (p) => p.gameId === gameId,
      );
      const experiments = await ctx.store.listExperiments({ gameId });
      const latestBaseline = experiments
        .filter((e) => e.isBaseline)
        .at(-1);

      // Collect recorded PlaytestRuns + artifact telemetry/screenshots/videos
      const runs: PlaytestRun[] = [];
      const screenshotPaths: string[] = [];
      const videoPaths: string[] = [];

      for (const exp of experiments) {
        for (const r of exp.playtestRuns) {
          runs.push(r);
          if (r.artifacts?.screenshotPaths) {
            screenshotPaths.push(...r.artifacts.screenshotPaths);
          }
          if (r.artifacts?.videoPath) {
            videoPaths.push(r.artifacts.videoPath);
          }
        }
      }

      // Also scan population artifact folders for live Chromium telemetry & screenshots
      const artifactsRoot = path.join(ctx.dataDir, "artifacts");
      try {
        const expDirs = await readdir(artifactsRoot);
        for (const d of expDirs) {
          if (!d.startsWith("pop-")) continue;
          const subPath = path.join(artifactsRoot, d);
          const runDirs = await readdir(subPath).catch(() => []);
          for (const rd of runDirs) {
            const runPath = path.join(subPath, rd);
            const files = await readdir(runPath).catch(() => []);
            for (const f of files) {
              const full = path.join(runPath, f);
              if (f.endsWith(".png")) screenshotPaths.push(full);
              else if (f.endsWith(".webm")) videoPaths.push(full);
              else if (f === "telemetry.json") {
                try {
                  const raw = JSON.parse(await readFile(full, "utf8")) as {
                    runId?: string;
                    profile?: string;
                    finalState?: { stageTime?: number; score?: number; gameOver?: boolean };
                    events?: TelemetryEvent[];
                  };
                  runs.push({
                    id: raw.runId ?? rd,
                    experimentId: d,
                    gameId,
                    personaId: raw.profile ?? rd,
                    seed: 0,
                    startedAt: new Date().toISOString(),
                    endedAt: new Date().toISOString(),
                    durationMs: Math.round((raw.finalState?.stageTime ?? 15) * 1000),
                    outcome: raw.finalState?.gameOver ? "failed" : "completed",
                    score: raw.finalState?.score ?? 0,
                    events: raw.events ?? [],
                    rawMetrics: {},
                  });
                } catch {
                  // skip malformed telemetry file
                }
              }
            }
          }
        }
      } catch {
        // artifacts directory may not exist yet
      }

      const indicators = extractOverheatIndicators({ runs, populations });
      const llmMode =
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto";
      const llm = createLLMProvider({ provider: llmMode, model: flags.model });
      const critic = new AIGameCritic(llm);

      const report = await critic.evaluate({
        game: adapter.descriptor,
        targetType: "baseline",
        targetId: latestBaseline?.id ?? "baseline-overheat",
        baselineVersion: latestBaseline?.baselineVersion,
        indicatorsByDimension: indicators.byDimension,
        runs,
        populations,
        screenshotPaths: screenshotPaths.slice(-6),
        videoPaths: videoPaths.slice(-6),
      });

      const evalStore = new EvaluationStore(ctx.dataDir);
      await evalStore.save(report);

      console.log(`Multidimensional Evaluation saved: ${report.id}`);
      console.log(`Critic: ${report.criticProvider}/${report.criticModel}`);
      console.log(`Summary: ${report.executiveSummary}\n`);
      for (const dim of report.dimensions) {
        console.log(
          `[${dim.signal.toUpperCase().padEnd(15)}] ${dim.name} (uncertainty: ${dim.uncertainty.level})`,
        );
        for (const ev of dim.observedEvidence.slice(0, 2)) {
          console.log(`    Evidence: ${ev}`);
        }
      }
      if (report.holdoutCheck.metricGamingWarnings.length > 0) {
        console.log("\nHoldout / Metric-Gaming Notices:");
        for (const w of report.holdoutCheck.metricGamingWarnings) {
          console.log(`  ! ${w}`);
        }
      }
      return;
    }

    case "calibrate": {
      const skill = flags.skill ?? "intermediate";
      if (!isValidSkillLevel(skill)) {
        throw new Error("--skill must be beginner, intermediate, or expert.");
      }
      const calStore = new CalibrationStore(ctx.dataDir);
      const sample = await calStore.saveSample({
        gameId,
        playerLabel: flags.label ?? "human-player",
        selfReportedSkill: skill,
        seed: Number(flags.seed ?? 2026),
        metrics: createHumanCalibrationMetrics({
          seed: Number(flags.seed ?? 2026),
          score: Number(flags.score ?? 0),
          survivalSec: Number(flags.survival ?? 0),
          hitsTaken: Number(flags.hits ?? 0),
          phaseReached: Number(flags.phase ?? 1),
        }),
        notes: flags.notes,
      });
      console.log(`Saved human calibration sample: ${sample.id}`);
      const runner = new PopulationRunner(ctx.dataDir, ctx.isolator);
      const reports = await runner.listReports();
      const latest = reports.at(-1);
      if (latest) {
        const cmp = calStore.compareAgainstPopulation(sample, latest);
        if (cmp) {
          console.log(`Calibration vs latest study (${latest.id}): ${cmp.summary}`);
        }
      }
      return;
    }

    case "population": {
      const profileReg = new PlayerProfileRegistry();
      await profileReg.loadFromDirectory(path.join(ctx.dataDir, "profiles"));
      const requestedIds = flags.profiles
        ? flags.profiles.split(",").map((s) => s.trim()).filter(Boolean)
        : profileReg.listIds();
      const selectedProfiles = requestedIds.map((id) => profileReg.require(id));
      const attemptsPerProfile = Number(flags.attempts ?? 6);
      const mode = flags.mode === "browser" ? "browser" : "simulated";

      const adapter = ctx.engine.getAdapter(gameId);
      const runner = new PopulationRunner(ctx.dataDir, ctx.isolator);
      const pw =
        mode === "browser"
          ? new PlaywrightPlaytester({
              headless: flags.headed !== "true",
              artifactsDir: path.join(ctx.dataDir, "artifacts"),
              defaultMaxDurationMs: maxDurationMs ?? 45_000,
            })
          : undefined;

      const mechFlag = flags.mech ?? "vanguard";
      const mechsToRun =
        mechFlag === "all"
          ? ["vanguard", "razorwing", "juggernaut"]
          : [mechFlag];
      const stageFlag = flags.stage ?? "1";
      const stagesToRun =
        stageFlag === "all" ? [1, 2, 3] : [Math.max(1, Math.min(3, Number(stageFlag) || 1))];

      for (const stageNum of stagesToRun) {
      for (const mechId of mechsToRun) {
        if (mode === "browser") {
          console.log(
            `\nStarting STAGE ${stageNum} · ${mechId.toUpperCase()} (${selectedProfiles.length} profile(s) x ${attemptsPerProfile} attempt(s), ${flags.headed === "true" ? "headed" : "headless"} browser)...`,
          );
        }
        const report = await runner.run(adapter, {
          profiles: selectedProfiles,
          attemptsPerProfile,
          mode,
          maxDurationMs,
          parameterOverrides: { mechId, stageNum },
          playwright: pw,
          onProgress:
            mode === "browser"
              ? (ev) => {
                  if (ev.phase === "start") {
                    process.stdout.write(
                      `  [${ev.runIndex}/${ev.totalRuns}] S${stageNum} · ${mechId.toUpperCase()} · ${ev.profileId} (attempt ${ev.attemptNumber}/${ev.attemptsPerProfile}, seed ${ev.seed})... `,
                    );
                  } else if (ev.behavior) {
                    console.log(
                      `done → score=${ev.behavior.score.toLocaleString()}, surv=${ev.behavior.survivalSec}s, hits=${ev.behavior.hitsTaken}`,
                    );
                  }
                }
              : undefined,
        });

        console.log(
          `\nPopulation Study: ${report.id} (${report.mode}, stage=${stageNum}, mech=${mechId.toUpperCase()}, ${report.attemptsPerProfile} attempts/profile)`,
        );
        console.log(`Notice: ${report.approximateHumanModelNotice}\n`);
        console.log(
          "Profile             | Score (mean ± sd)  | Surv(s) | Hits | AvgX  | Cells | RedZ% | Eff   | Overld | ΔFam",
        );
        console.log("-".repeat(106));
        for (const p of report.profiles) {
          console.log(
            `${p.profileId.padEnd(19)} | ${String(Math.round(p.score.mean)).padStart(7)} ± ${String(Math.round(p.score.stdDev)).padEnd(8)} | ${String(p.survivalSec.mean.toFixed(1)).padStart(7)} | ${String(p.hitsTaken.mean.toFixed(1)).padStart(4)} | ${String(p.avgPlayerX.mean.toFixed(1)).padStart(5)} | ${String(p.spatialCoverage.mean.toFixed(1)).padStart(5)} | ${String((p.redZoneRatio.mean * 100).toFixed(0) + "%").padStart(5)} | ${String(p.movementEfficiency.mean.toFixed(2)).padStart(5)} | ${String((p.overloadRate.mean * 100).toFixed(0) + "%").padStart(6)} | +${p.learningFamiliarityDelta.toFixed(3)}`,
          );
        }
        if (report.statisticalComparisons.length > 0) {
          console.log("\nStatistical Effect Sizes (Cohen's d / Welch t):");
          for (const s of report.statisticalComparisons) {
            console.log(
              `  ${s.groupA} vs ${s.groupB} [${s.metric}]: ${s.meanA} vs ${s.meanB} | d=${s.cohensD} (${s.effectMagnitude}), t=${s.welchT}`,
            );
          }
        }
        if (report.differentiationChecks.length > 0) {
          console.log("\nBehavioral & Performance Differentiation Checks:");
          for (const chk of report.differentiationChecks) {
            console.log(
              `  ${chk.passed ? "PASS" : "FAIL"} — ${chk.name}: ${chk.details}`,
            );
          }
        }
        if (report.stageProgressionAssessment) {
          const spa = report.stageProgressionAssessment;
          console.log(
            `\nStage Progression Diagnostics (${spa.stageRole.replace(/_/g, " ")} → ${spa.status.toUpperCase()}):`,
          );
          for (const d of spa.diagnostics) {
            console.log(`  - ${d}`);
          }
        }
      }
      }
      return;
    }

    case "baseline": {
      const record = await ctx.engine.runBaseline(gameId, {
        seedsPerPersona,
        personas,
        maxDurationMs,
      });
      console.log(`Baseline recorded: ${record.id}`);
      console.log(`Baseline version:  ${record.baselineVersion ?? "n/a"}`);
      console.log(`Runs:              ${record.playtestRuns.length}`);
      for (const run of record.playtestRuns) {
        console.log(
          `  * ${run.id} [${run.personaId}] seed=${run.seed} outcome=${run.outcome} score=${run.score ?? 0} events=${run.events.length}`,
        );
        if (run.artifacts?.videoPath) {
          console.log(`    video:  ${run.artifacts.videoPath}`);
        }
        if (run.artifacts?.inputLogPath) {
          console.log(`    replay: ${run.artifacts.inputLogPath}`);
        }
      }
      return;
    }

    case "replay": {
      const replayPath = positional[0];
      if (!replayPath) {
        console.error("Usage: fun-engine replay <path/to/replay.json>");
        process.exitCode = 1;
        return;
      }
      const adapter = ctx.engine.getAdapter(gameId);
      const workspace = await ctx.isolator.isolate(
        `replay-${Date.now()}`,
        adapter.descriptor,
      );
      const target = await adapter.prepareSession(
        workspace.experimentId,
        workspace,
        {},
        { serve: true },
      );
      const pw = new PlaywrightPlaytester({
        headless: flags.headed !== "true",
        artifactsDir: path.join(ctx.dataDir, "artifacts"),
      });
      try {
        const { original, replayRun } = await pw.replaySession(
          adapter,
          target,
          path.resolve(replayPath),
        );
        console.log(`Replayed run ${original.runId} (seed=${original.seed})`);
        console.log(`Replay run ID: ${replayRun.id}`);
        console.log(`Outcome:       ${replayRun.outcome}`);
        console.log(`Score:         ${replayRun.score ?? 0}`);
        console.log(`Events:        ${replayRun.events.length}`);
        if (replayRun.artifacts?.videoPath) {
          console.log(`Video:         ${replayRun.artifacts.videoPath}`);
        }
      } finally {
        await target.cleanup();
        await ctx.isolator.cleanup(workspace);
      }
      return;
    }

    case "disagree": {
      const expId = positional[0];
      if (!expId || !flags.why) {
        console.error(
          'Usage: npm run cli -- disagree <experimentId> --prefer <baseline|experiment|tie> --why "Explain why you disagree"',
        );
        process.exitCode = 1;
        return;
      }
      const prefer = (flags.prefer ?? "baseline") as
        | "experiment"
        | "baseline"
        | "tie";
      if (!["experiment", "baseline", "tie"].includes(prefer)) {
        throw new Error("--prefer must be baseline, experiment, or tie.");
      }

      const exp = await ctx.store.getExperiment(expId);
      if (!exp) {
        throw new Error(`Experiment not found: ${expId}`);
      }

      const aiRec: "experiment" | "baseline" | "tie" =
        exp.status === "awaiting_human_review" ||
        exp.status === "promoted_candidate"
          ? "experiment"
          : exp.status === "rejected"
            ? "baseline"
            : "tie";

      const calStore = new CriticCalibrationStore(ctx.dataDir);
      const prior = await calStore.listDisagreements(exp.gameId);
      const record = {
        id: `dis-${randomUUID().slice(0, 8)}`,
        gameId: exp.gameId,
        experimentId: exp.id,
        experimentTitle: exp.hypothesis?.title ?? exp.id,
        area: (exp.hypothesis as { area?: "overheating" } | undefined)?.area,
        targetVariable: Object.keys(exp.parameterOverrides)[0],
        parameterOverrides: exp.parameterOverrides,
        reviewerId: flags.reviewer ?? "human-designer",
        aiRecommendation: aiRec,
        humanJudgment: prefer,
        isDisagreement: aiRec !== prefer,
        humanExplanation: flags.why,
        createdAt: new Date().toISOString(),
      };

      const llmMode =
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto";
      const analyzer = new DisagreementAnalyzer(
        createLLMProvider({ provider: llmMode }),
      );
      const lesson = record.isDisagreement
        ? await analyzer.analyze(record, prior)
        : undefined;
      const model = await calStore.recordJudgment(record, lesson);

      console.log(`Recorded human judgment ${record.id} (${record.isDisagreement ? "DISAGREEMENT" : "AGREEMENT"}).`);
      if (lesson) {
        console.log(`Root causes: ${lesson.rootCauses.join(", ")}`);
        console.log(`Scope:       ${lesson.scope}`);
        console.log(`Lesson:      ${lesson.revisedAssumption}`);
        if (lesson.inconsistencyNote) {
          console.log(`Challenge:   ${lesson.inconsistencyNote}`);
        }
      }
      console.log(`Updated preference model v${model.version}: ${JSON.stringify(model.weights)}`);
      console.log(`Caveat: ${model.representativenessCaveat}`);
      return;
    }

    case "calibration-report": {
      const calStore = new CriticCalibrationStore(ctx.dataDir);
      const model = await calStore.getPreferenceModel();
      const disagreements = await calStore.listDisagreements(flags.game);
      const lessons = await calStore.listLessons(flags.game);
      const acc = evaluateWalkForwardAccuracy(disagreements, lessons);

      console.log(`Critic Calibration Report (Preference Model v${model.version})`);
      console.log(`Real human judgments: ${model.totalHumanJudgments} (${model.totalDisagreements} disagreements)`);
      console.log(`Caveat: ${model.representativenessCaveat}`);
      console.log(`Weights: ${JSON.stringify(model.weights, null, 2)}`);
      console.log(`\nWalk-Forward Predictive Accuracy on Unseen Comparisons:`);
      console.log(`  Evaluable unseen cases: ${acc.evaluableUnseenCases}`);
      console.log(`  Uncalibrated accuracy:  ${acc.uncalibratedAccuracy !== null ? (acc.uncalibratedAccuracy * 100).toFixed(1) + "%" : "n/a"}`);
      console.log(`  Calibrated accuracy:    ${acc.calibratedAccuracy !== null ? (acc.calibratedAccuracy * 100).toFixed(1) + "%" : "n/a"}`);
      console.log(`  Note: ${acc.honestCaveat}`);
      if (lessons.length > 0) {
        console.log(`\nLessons Learned (${lessons.length}):`);
        for (const l of lessons.slice(-8)) {
          console.log(`  - [${l.scope}] (${l.rootCauses.join(", ")}) ${l.revisedAssumption}`);
          if (l.inconsistencyNote) console.log(`    ⚠ Challenge: ${l.inconsistencyNote}`);
        }
      }
      return;
    }

    case "research": {
      const adapter = ctx.engine.getAdapter(gameId);
      const designerMode =
        (flags["designer-llm"] as "auto" | "mock" | "gemini" | undefined) ??
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ??
        "auto";
      const criticMode =
        (flags["critic-llm"] as "auto" | "mock" | "gemini" | undefined) ??
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ??
        "auto";

      const designerLlm = createLLMProvider({ provider: designerMode });
      const criticLlm = createLLMProvider({ provider: criticMode });
      const criticCalibrationStore = new CriticCalibrationStore(ctx.dataDir);
      const humanFeedbackStore = new HumanFeedbackStore(ctx.dataDir);

      const coordinator = new ResearchCoordinator({
        dataDir: ctx.dataDir,
        store: ctx.store,
        isolator: ctx.isolator,
        designer: new ResearchDesignerRole(designerLlm, humanFeedbackStore),
        developer: new ResearchDeveloperRole(ctx.isolator),
        playtester: new ResearchPlaytesterRole(ctx.dataDir, ctx.isolator),
        critic: new BlindGameCriticRole(
          criticLlm,
          criticCalibrationStore,
          humanFeedbackStore,
        ),
      });

      const batch = await coordinator.runBatch(adapter, {
        attemptsPerProfile: Number(flags.attempts ?? 6),
        limits: {
          maxIterations: Number(flags.iterations ?? 12),
          maxDurationMs: Number(flags["max-seconds"] ?? 180) * 1000,
          maxTotalRuns: Number(flags["max-runs"] ?? 1500),
          maxLLMCalls: Number(flags["max-llm-calls"] ?? 24),
          maxEstimatedCostUsd: Number(flags["max-cost-usd"] ?? 1.0),
        },
        onProgress: (msg) => console.log(msg),
      });

      console.log(
        `\nResearch Batch Complete: ${batch.id} (${batch.usage.iterationsCompleted} iterations, ${batch.usage.totalRunsExecuted} runs, ${(batch.usage.elapsedMs / 1000).toFixed(1)}s, stopped=${batch.usage.stoppedReason})`,
      );
      console.log(
        `Promising & Distinct Candidates: ${batch.promisingCandidates.length} | Rejected/Abandoned: ${batch.rejectedCount}`,
      );
      for (const c of batch.promisingCandidates) {
        console.log(
          `  ★ [${c.area}] ${c.title} (${JSON.stringify(c.parameterOverrides)}) — holdout=${c.holdoutVerified ? "PASS" : "human-check"} | expId=${c.experimentId}`,
        );
      }
      console.log(`\n${batch.safetyNotice}`);
      console.log(
        "Open `npm run cli -- dashboard` and press `4` (Lab tab) to inspect and play isolated candidates!",
      );
      return;
    }

    case "panel": {
      const targetExpId = positional[0];
      const adapter = ctx.engine.getAdapter(gameId);
      const runner = new PopulationRunner(ctx.dataDir, ctx.isolator);
      const populations = (await runner.listReports()).filter(
        (p) => p.gameId === gameId,
      );
      const experiments = await ctx.store.listExperiments({ gameId });
      const targetExp = targetExpId
        ? await ctx.store.getExperiment(targetExpId)
        : experiments.filter((e) => e.isBaseline).at(-1);

      const runs: PlaytestRun[] = [];
      const screenshotPaths: string[] = [];
      const videoPaths: string[] = [];
      for (const exp of targetExp ? [targetExp] : experiments) {
        for (const r of exp.playtestRuns) {
          runs.push(r);
          if (r.artifacts?.screenshotPaths) {
            screenshotPaths.push(...r.artifacts.screenshotPaths);
          }
          if (r.artifacts?.videoPath) videoPaths.push(r.artifacts.videoPath);
        }
      }

      // Include recent live browser artifact telemetry & screenshots if target has few runs
      if (runs.length < 3) {
        const artifactsRoot = path.join(ctx.dataDir, "artifacts");
        try {
          const dirs = await readdir(artifactsRoot);
          for (const d of dirs.slice(-6)) {
            const sub = path.join(artifactsRoot, d);
            const rds = await readdir(sub).catch(() => []);
            for (const rd of rds) {
              const rp = path.join(sub, rd);
              const files = await readdir(rp).catch(() => []);
              for (const f of files) {
                const full = path.join(rp, f);
                if (f.endsWith(".png")) screenshotPaths.push(full);
                else if (f.endsWith(".webm")) videoPaths.push(full);
                else if (f === "telemetry.json") {
                  try {
                    const raw = JSON.parse(await readFile(full, "utf8")) as {
                      runId?: string;
                      profile?: string;
                      finalState?: { stageTime?: number; score?: number; gameOver?: boolean };
                      events?: TelemetryEvent[];
                    };
                    runs.push({
                      id: raw.runId ?? rd,
                      experimentId: d,
                      gameId,
                      personaId: raw.profile ?? rd,
                      seed: 0,
                      startedAt: new Date().toISOString(),
                      endedAt: new Date().toISOString(),
                      durationMs: Math.round((raw.finalState?.stageTime ?? 15) * 1000),
                      outcome: raw.finalState?.gameOver ? "failed" : "completed",
                      score: raw.finalState?.score ?? 0,
                      events: raw.events ?? [],
                      rawMetrics: {},
                    });
                  } catch {
                    // skip
                  }
                }
              }
            }
          }
        } catch {
          // ignore
        }
      }

      const indicators = extractOverheatIndicators({ runs, populations });
      const llmMode =
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto";
      const llm = createLLMProvider({ provider: llmMode, model: flags.model });
      const panel = new SpecialistDesignPanel({ defaultProvider: llm });

      const report = await panel.convene({
        game: adapter.descriptor,
        genre: "shmup",
        targetType: targetExp && !targetExp.isBaseline ? "experiment" : "baseline",
        targetId: targetExp?.id ?? "baseline-overheat",
        targetTitle:
          targetExp?.hypothesis?.title ??
          (targetExp?.isBaseline ? "OVERHEAT Baseline" : "OVERHEAT"),
        parameterOverrides: targetExp?.parameterOverrides ?? {},
        indicators,
        runs,
        populations,
        screenshotPaths: screenshotPaths.slice(-4),
        videoPaths: videoPaths.slice(-4),
      });

      const panelStore = new PanelStore(ctx.dataDir);
      await panelStore.save(report);

      console.log(`4-Specialist Panel Report saved: ${report.id}`);
      console.log(`Target: ${report.targetTitle} (${JSON.stringify(report.parameterOverrides)})`);
      console.log(`Notice: ${report.provisionalNotice}\n`);
      for (const s of report.specialists) {
        console.log(
          `[${s.verdict.toUpperCase().padEnd(19)}] ${s.roleName} (uncertainty: ${s.uncertainty.level})`,
        );
        console.log(`    Assessment: ${s.provisionalEnjoymentAssessment}`);
        console.log(
          `    Citations:  ${s.citedPrinciples.map((c) => c.citation).join(" | ")}`,
        );
      }
      if (report.disagreements.length > 0) {
        console.log("\nPanel Tensions / Disagreements:");
        for (const d of report.disagreements) console.log(`  - ${d}`);
      }
      return;
    }

    case "verify-candidate": {
      let expId = positional[0];
      if (!expId) {
        // Auto-select the top shortlisted candidate from the latest research batch
        const batchDir = path.join(ctx.dataDir, "batches");
        try {
          const files = (await readdir(batchDir)).filter((f) =>
            f.endsWith(".json"),
          );
          const batches = [];
          for (const f of files) {
            batches.push(
              JSON.parse(await readFile(path.join(batchDir, f), "utf8")) as {
                createdAt: string;
                promisingCandidates?: Array<{ experimentId: string; title: string }>;
              },
            );
          }
          batches.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          const top = batches.at(-1)?.promisingCandidates?.[0];
          if (top) {
            expId = top.experimentId;
            console.log(
              `Auto-selected top candidate from latest research batch: "${top.title}" (${expId})`,
            );
          }
        } catch {
          // ignore
        }
      }
      if (!expId) {
        console.error(
          "No candidate found. Run `npm run research` first, or pass an experimentId.",
        );
        process.exitCode = 1;
        return;
      }
      const adapter = ctx.engine.getAdapter(gameId);
      const llmMode =
        (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto";
      const llm = createLLMProvider({ provider: llmMode, model: flags.model });
      const profileIds = flags.profiles
        ? flags.profiles.split(",").map((s) => s.trim()).filter(Boolean)
        : ["beginner", "expert"];

      const res = await verifyExperimentCandidate({
        dataDir: ctx.dataDir,
        store: ctx.store,
        isolator: ctx.isolator,
        adapter,
        llm,
        experimentId: expId,
        profileIds,
        attemptsPerProfile: Number(flags.attempts ?? 1),
        durationSec: Number(flags.duration ?? 30),
        headless: flags.headed !== "true",
        onProgress: (m) => console.log(m),
      });

      // Automatically convene the 4-Specialist Panel on the fresh live recordings
      const targetExp = await ctx.store.getExperiment(expId);
      const indicators = extractOverheatIndicators({
        runs: targetExp?.playtestRuns ?? [],
        populations: [res.populationReport],
      });
      const panel = new SpecialistDesignPanel({ defaultProvider: llm });
      const panelReport = await panel.convene({
        game: adapter.descriptor,
        genre: "shmup",
        targetType: "experiment",
        targetId: expId,
        targetTitle: targetExp?.hypothesis?.title ?? expId,
        parameterOverrides: targetExp?.parameterOverrides ?? {},
        indicators,
        runs: targetExp?.playtestRuns ?? [],
        populations: [res.populationReport],
        screenshotPaths: res.screenshotPaths.slice(0, 4),
        videoPaths: res.videoPaths.slice(0, 4),
      });
      await new PanelStore(ctx.dataDir).save(panelReport);

      console.log(`\nLive AI Playtest, 8-Dim Critic & 4-Specialist Panel Complete!`);
      console.log(`Population study: ${res.populationReport.id}`);
      console.log(`AI Critic eval:   ${res.evaluationReport.id}`);
      console.log(`4-Specialist:     ${panelReport.id}`);
      console.log(`Videos recorded:  ${res.videoPaths.length}`);
      console.log(
        "Run `npm run dashboard` to watch the videos and read the full panel critique!",
      );
      return;
    }

    case "dashboard": {
      const port = Number(flags.port ?? 4173);
      const srv = await startDashboardServer({
        port,
        dataDir: ctx.dataDir,
        store: ctx.store,
        engine: ctx.engine,
        isolator: ctx.isolator,
      });
      console.log(`Fun Engine Dashboard running at ${srv.url}`);
      console.log("Press Ctrl+C to stop.");
      await new Promise<void>((resolve) => {
        let closing = false;
        const shutdown = async () => {
          if (closing) return;
          closing = true;
          await srv.close().catch(() => {});
          resolve();
        };
        process.once("SIGINT", shutdown);
        process.once("SIGTERM", shutdown);
      });
      return;
    }

    case "history": {
      const records = await ctx.engine.listHistory(flags.game);
      if (records.length === 0) {
        console.log("No experiments recorded yet.");
        return;
      }
      for (const rec of records) {
        const tag = rec.isBaseline ? "BASELINE" : "EXPERIMENT";
        const title = rec.hypothesis?.title ?? "(baseline)";
        console.log(
          `[${rec.status}] ${tag} ${rec.id} | ${rec.gameId} | commit=${(rec.baselineVersion ?? "n/a").slice(0, 7)} | runs=${rec.playtestRuns.length} | feedback=${rec.humanFeedback.length} | ${title}`,
        );
      }
      return;
    }

    case "feedback": {
      const experimentId = positional[0];
      if (!experimentId) {
        console.error(
          "Usage: fun-engine feedback <experimentId> --enjoyment 1-5 --fairness 1-5 --satisfaction 1-5",
        );
        process.exitCode = 1;
        return;
      }
      const parseRating = (
        val: string | undefined,
        name: string,
      ): 1 | 2 | 3 | 4 | 5 => {
        const n = Number(val);
        if (!Number.isInteger(n) || n < 1 || n > 5) {
          throw new Error(`--${name} must be an integer from 1 to 5.`);
        }
        return n as 1 | 2 | 3 | 4 | 5;
      };

      const { record, feedback } = await ctx.engine.recordHumanFeedback({
        experimentId,
        reviewerId: flags.reviewer ?? "human-playtester",
        enjoymentRating: parseRating(flags.enjoyment, "enjoyment"),
        fairnessRating: parseRating(flags.fairness, "fairness"),
        satisfactionRating: parseRating(flags.satisfaction, "satisfaction"),
        wouldReplay: flags.replay !== "false",
        preferredVariant: flags.prefer as
          | "experiment"
          | "baseline"
          | "tie"
          | undefined,
        notes: flags.notes ?? "",
      });

      console.log(`Recorded feedback ${feedback.id} on ${record.id}.`);
      console.log(`Updated status: ${record.status}`);
      console.log(`Rationale:      ${record.evaluation?.rationale ?? ""}`);
      return;
    }

    case "human-playtest": {
      const humanStore = new HumanFeedbackStore(ctx.dataDir);
      const expId = positional[0];
      if (!expId) {
        const exps = (await ctx.store.listExperiments({ gameId })).filter(
          (e) => !e.isBaseline,
        );
        console.log("Phase 5 — Blind A/B Human Playtest Studio");
        console.log(
          "  Easiest way: run `npm run dashboard`, press `5` (Play tab), and click 'Start Randomised Blind A/B Session'.",
        );
        if (exps.length > 0) {
          console.log("\nAvailable experimental builds:");
          for (const e of exps.slice(-6).reverse()) {
            console.log(`  - ${e.id}: ${e.hypothesis?.title ?? "(untitled)"}`);
          }
          console.log(
            `\nOr start a blind session from CLI:\n  npm run playtest -- ${exps.at(-1)!.id} --tester "Your Name"`,
          );
        }
        return;
      }
      const record = await ctx.store.getExperiment(expId);
      if (!record) {
        console.error(`Experiment not found: ${expId}`);
        process.exitCode = 1;
        return;
      }
      const testerName = flags.tester ?? "Project Owner";
      const testerId =
        testerName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "owner";
      const session = await humanStore.createBlindSession({
        gameId: record.gameId,
        experimentId: record.id,
        experimentTitle: record.hypothesis?.title ?? record.id,
        baselineVersion: record.baselineVersion ?? "unknown",
        area: (record.hypothesis as { area?: string } | undefined)?.area,
        targetVariable: Object.keys(record.parameterOverrides)[0],
        parameterOverrides: record.parameterOverrides,
        testerId,
        testerName,
        testerRole:
          (flags.role as "owner" | "playtester" | "designer" | undefined) ??
          "owner",
        telemetryOptIn: flags.telemetry === "true",
      });
      console.log(`Started Blind A/B session: ${session.id}`);
      console.log(
        `Tester: ${session.testerName} (${session.testerRole}) | Split: ${session.split}`,
      );
      console.log(
        "Presentation order is randomised and hidden until feedback is submitted.",
      );
      console.log(
        "Open `npm run dashboard` -> Play tab (`5`) to launch Build A & Build B and submit your verdict.",
      );
      return;
    }

    case "human-preferences": {
      const humanStore = new HumanFeedbackStore(ctx.dataDir);
      if (flags.revert) {
        const targetVer = Number(flags.revert);
        const reverted = await humanStore.revertToVersion(
          targetVer,
          flags.reason ?? `Reverted via CLI to v${targetVer}`,
        );
        console.log(
          `Reverted preference model to v${targetVer} (saved as v${reverted.version}).`,
        );
        return;
      }
      if (flags["add-belief"]) {
        const edited = await humanStore.editState({
          reason: flags.reason ?? "Added belief via CLI",
          addBelief: {
            statement: flags["add-belief"],
            scope:
              flags.scope === "collective" ? "collective" : "individual",
          },
        });
        console.log(
          `Saved new belief to preference model (now v${edited.version}).`,
        );
        return;
      }

      const [state, snapshots] = await Promise.all([
        humanStore.getState(),
        humanStore.listSnapshots(),
      ]);
      console.log(`Human Preference Model v${state.version} (${state.updatedAt})`);
      console.log(`Guardrail: ${state.ethicsGuardrail}`);
      console.log(`Warning:   ${state.representativenessWarning}`);
      console.log(
        `\nValidation Split: ${state.validation.trainCount} train / ${state.validation.validationCount} validation`,
      );
      console.log(
        `  Train agreement:      ${state.validation.trainAgreementWithHuman != null ? `${Math.round(state.validation.trainAgreementWithHuman * 100)}%` : "n/a"}`,
      );
      console.log(
        `  Validation agreement: ${state.validation.validationAgreementWithHuman != null ? `${Math.round(state.validation.validationAgreementWithHuman * 100)}%` : "n/a"}`,
      );
      console.log(
        `  AI vs Human match:    ${state.validation.automationAgreementWithHuman != null ? `${Math.round(state.validation.automationAgreementWithHuman * 100)}%` : "n/a"}`,
      );
      console.log("\nCollective Dimension Weights:");
      for (const [k, v] of Object.entries(state.collectiveWeights)) {
        console.log(`  - ${k.padEnd(15)} ${v.toFixed(2)}x`);
      }
      const testers = Object.values(state.testers);
      if (testers.length > 0) {
        console.log(`\nIndividual Tester Profiles (${testers.length}):`);
        for (const t of testers) {
          console.log(`  - ${t.tasteSummary}`);
        }
      }
      if (state.unreliableMetrics.length > 0) {
        console.log(`\nFlagged Unreliable Metrics (${state.unreliableMetrics.length}):`);
        for (const m of state.unreliableMetrics) {
          console.log(
            `  - ${m.metric}: ${m.contradictionCount}/${m.totalObservations} contradictions — ${m.recommendation}`,
          );
        }
      }
      if (state.discrepancies.length > 0) {
        console.log(`\nDiscrepancy Investigations (${state.discrepancies.length}):`);
        for (const d of state.discrepancies) {
          console.log(
            `  - [${d.status}] ${d.subject} (${d.automationDisagreementCount} mismatch(es)): ${d.recommendedAction}`,
          );
        }
      }
      console.log(`\nSnapshots Available for Revert: ${snapshots.length}`);
      return;
    }

    case "discover": {
      const adapter = ctx.engine.getAdapter(gameId);
      const criticLlm = createLLMProvider({
        provider:
          (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto",
      });
      const calStore = new CriticCalibrationStore(ctx.dataDir);
      const humanStore = new HumanFeedbackStore(ctx.dataDir);
      const engine = new DiscoveryEngine({
        dataDir: ctx.dataDir,
        store: ctx.store,
        isolator: ctx.isolator,
        playtester: new ResearchPlaytesterRole(ctx.dataDir, ctx.isolator),
        critic: new BlindGameCriticRole(criticLlm, calStore, humanStore),
        llm: criticLlm,
        humanFeedbackStore: humanStore,
      });

      if (flags.cancel) {
        await engine.requestCancel(flags.cancel);
        console.log(`Cancellation requested for discovery session: ${flags.cancel}`);
        return;
      }

      const mode = flags.mode === "refinement" ? "refinement" : "exploration";
      const { checkpoint, report } = await engine.runSession(adapter, {
        mode,
        attemptsPerProfile: Number(flags.attempts ?? 4),
        baseSeed: Number(flags.seed ?? 2026),
        resumeSessionId: flags.resume,
        limits: {
          maxIterations: Number(flags.iterations ?? 8),
          maxDurationMs: Number(flags["max-seconds"] ?? 180) * 1000,
          maxTotalRuns: Number(flags["max-runs"] ?? 1500),
          maxLLMCalls: Number(flags["max-llm-calls"] ?? 24),
          maxEstimatedCostUsd: Number(flags["max-cost-usd"] ?? 1.0),
        },
        onProgress: (msg) => console.log(msg),
      });

      console.log(`\n${report.summary}`);
      console.log(`Report saved: ${report.markdownPath}`);
      if (report.playableVariants.length > 0) {
        console.log("\nCurated Playable Distinct Variants:");
        for (const v of report.playableVariants) {
          console.log(
            `  - [${v.niche}] ${v.title} (${v.experimentId}, ${v.holdoutConfirmed ? "Holdout Confirmed" : "Human Feel / Inconclusive"})`,
          );
        }
      }
      console.log(`Checkpoint ID (for --resume): ${checkpoint.sessionId}`);
      return;
    }

    case "research-memory": {
      const memStore = new ResearchMemoryStore(ctx.dataDir);
      const mem = await memStore.load();
      console.log(`Fun Engine Research Memory v${mem.version} (${mem.updatedAt})`);
      console.log(
        `  Successful: ${mem.successfulExperiments.length} | Failed: ${mem.failedExperiments.length} | Unexplored: ${mem.unexploredHypotheses.length}`,
      );
      console.log(
        `  Interactions: ${mem.mechanicInteractions.length} | Contradictions: ${mem.contradictoryFindings.length} | Open Questions: ${mem.openResearchQuestions.length}`,
      );
      if (mem.variantPortfolio.length > 0) {
        console.log("\nDistinct Variant Portfolio:");
        for (const v of mem.variantPortfolio) {
          console.log(
            `  - [${v.niche}] ${v.title} (${v.experimentId}) — ${v.holdoutConfirmed ? "Holdout Confirmed" : "Playtest Candidate"}`,
          );
        }
      }
      if (mem.mechanicInteractions.length > 0) {
        console.log("\nMechanic Interactions:");
        for (const m of mem.mechanicInteractions.slice(-6)) {
          console.log(
            `  - [${m.outcome.toUpperCase()}] ${m.parentATitle} + ${m.parentBTitle}`,
          );
        }
      }
      if (mem.evidenceBackedPrinciples.length > 0) {
        console.log("\nEvidence-Backed Principles:");
        for (const p of mem.evidenceBackedPrinciples.slice(-6)) {
          console.log(`  - ${p.statement}`);
        }
      }
      return;
    }

    case "export": {
      const expId = positional[0];
      if (!expId) {
        console.error("Usage: npm run export -- <experimentId>");
        process.exitCode = 1;
        return;
      }
      const record = await ctx.store.getExperiment(expId);
      if (!record) {
        console.error(`Experiment not found: ${expId}`);
        process.exitCode = 1;
        return;
      }
      const adapter = ctx.engine.getAdapter(record.gameId);
      const res = await exportExperimentCopy({
        dataDir: ctx.dataDir,
        descriptor: adapter.descriptor,
        record,
      });
      console.log(`Exported standalone copy for ${res.experimentId} (${res.title})`);
      console.log(`  Separate Copy: ${res.exportDir}`);
      console.log(`  Patch File:    ${res.patchPath}`);
      if (res.appliedChanges.length > 0) {
        console.log("\nBaked Source Changes:");
        for (const c of res.appliedChanges) console.log(`  ✓ ${c}`);
      }
      if (res.unbakedOverrides.length > 0) {
        console.log("\nNot Auto-Baked (manual review):");
        for (const u of res.unbakedOverrides) console.log(`  - ${u}`);
      }
      console.log(`\nTo apply cleanly to your production game repo:\n  ${res.applyCommand}`);
      return;
    }

    case "benchmark": {
      const adapter = ctx.engine.getAdapter(gameId);
      const llm = createLLMProvider({
        provider:
          (flags.llm as "auto" | "mock" | "gemini" | undefined) ?? "auto",
        model: flags.model,
      });
      const report = await runEffectivenessBenchmark({
        dataDir: ctx.dataDir,
        store: ctx.store,
        isolator: ctx.isolator,
        adapter,
        llm,
        iterations: Number(flags.iterations ?? 10),
        attemptsPerProfile: Number(flags.attempts ?? 4),
        reportMarkdownPath: flags.out
          ? path.resolve(flags.out)
          : path.resolve("docs/EFFECTIVENESS_BENCHMARK.md"),
        onProgress: (msg) => console.log(msg),
      });
      console.log(`\nEffectiveness Benchmark Complete: ${report.id}`);
      console.log(`  Baseline Commit: ${report.baselineCommit.slice(0, 7)}`);
      console.log(
        `  Arm A (Direct Agent):  ${report.arms.standardDirectAgent.experimentId} | holdout=${report.arms.standardDirectAgent.holdoutVerdict} | skillGap=${report.arms.standardDirectAgent.baselineSkillGapRatio}x→${report.arms.standardDirectAgent.holdoutSkillGapRatio}x | regressions=${report.arms.standardDirectAgent.regressionsDetected.length}`,
      );
      console.log(
        `  Arm B (Fun Engine):    ${report.arms.funEngineFull.experimentId} | holdout=${report.arms.funEngineFull.holdoutVerdict} | skillGap=${report.arms.funEngineFull.baselineSkillGapRatio}x→${report.arms.funEngineFull.holdoutSkillGapRatio}x | regressions=${report.arms.funEngineFull.regressionsDetected.length}`,
      );
      console.log(`  Report saved:          ${report.markdownPath}`);
      return;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
