import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ExperimentStore,
  GameAdapter,
  LLMProvider,
  WorkspaceIsolator,
} from "../core/interfaces.js";
import type { PlaytestRun, TelemetryEvent } from "../core/types.js";
import { extractOverheatIndicators } from "../adapters/overheat/indicators.js";
import { AIGameCritic, EvaluationStore } from "../evaluation/critic.js";
import type { MultidimensionalEvaluationReport } from "../evaluation/dimensions.js";
import { PlayerProfileRegistry } from "../players/profiles.js";
import { PopulationRunner } from "../players/runner.js";
import type { PopulationRunReport } from "../players/types.js";
import { PlaywrightPlaytester } from "../playtesters/playwright.js";

export interface VerifyCandidateOptions {
  dataDir: string;
  store: ExperimentStore;
  isolator: WorkspaceIsolator;
  adapter: GameAdapter;
  llm: LLMProvider;
  experimentId: string;
  profileIds?: string[];
  attemptsPerProfile?: number;
  baseSeed?: number;
  seeds?: readonly number[];
  durationSec?: number;
  headless?: boolean;
  onProgress?: (msg: string) => void;
}

export interface MatchedBrowserDelta {
  profileId: string;
  baselineScoreMean: number;
  candidateScoreMean: number;
  baselineSurvivalMean: number;
  candidateSurvivalMean: number;
  baselineHitsMean: number;
  candidateHitsMean: number;
  baselineRedZoneMean: number;
  candidateRedZoneMean: number;
}

export interface VerifyCandidateResult {
  experimentId: string;
  pinnedCommit?: string;
  seeds: number[];
  baselinePopulationReport: PopulationRunReport;
  populationReport: PopulationRunReport;
  matchedDeltas: MatchedBrowserDelta[];
  evaluationReport: MultidimensionalEvaluationReport;
  videoPaths: string[];
  screenshotPaths: string[];
}

/**
 * Runs live Chromium playtests with human-like player profiles against an
 * isolated experimental build, collects recorded videos/screenshots/telemetry,
 * and runs the 8-dimension AI Game Critic to produce structured feedback.
 */
export async function verifyExperimentCandidate(
  opts: VerifyCandidateOptions,
): Promise<VerifyCandidateResult> {
  const record = await opts.store.getExperiment(opts.experimentId);
  if (!record) {
    throw new Error(`Experiment not found: ${opts.experimentId}`);
  }

  const reg = new PlayerProfileRegistry();
  const profileIds = opts.profileIds ?? ["beginner", "expert"];
  const profiles = profileIds.map((id) => reg.require(id));
  const attemptsPerProfile = opts.attemptsPerProfile ?? 1;
  const baseSeed = opts.baseSeed ?? 2026;
  const seeds =
    opts.seeds && opts.seeds.length > 0
      ? [...opts.seeds]
      : Array.from({ length: attemptsPerProfile }, (_, i) => baseSeed + i * 101);
  const maxDurationMs = (opts.durationSec ?? 30) * 1000;

  // Pin BOTH baseline and candidate browser builds to the experiment's recorded commit
  const rawCommit =
    record.testConditions?.baselineCommit ?? record.baselineVersion;
  const pinnedCommit =
    rawCommit && rawCommit !== "unversioned" && rawCommit !== "unknown"
      ? rawCommit
      : undefined;

  const runner = new PopulationRunner(opts.dataDir, opts.isolator);
  const pw = new PlaywrightPlaytester({
    headless: opts.headless ?? true,
    artifactsDir: path.join(opts.dataDir, "artifacts"),
    defaultMaxDurationMs: maxDurationMs,
  });

  opts.onProgress?.(
    `Launching matched live Chromium verification on commit ${pinnedCommit ? pinnedCommit.slice(0, 7) : "HEAD"} (seeds [${seeds.join(", ")}])...`,
  );
  opts.onProgress?.(`  Phase A: Running matched BASELINE build...`);

  const baselinePopulationReport = await runner.run(opts.adapter, {
    profiles,
    seeds,
    commitRef: pinnedCommit,
    mode: "browser",
    maxDurationMs,
    parameterOverrides: {},
    playwright: pw,
    onProgress: (ev) => {
      if (ev.phase === "start") {
        opts.onProgress?.(
          `    [BASE ${ev.runIndex}/${ev.totalRuns}] ${ev.profileId} (seed ${ev.seed})...`,
        );
      } else if (ev.behavior) {
        opts.onProgress?.(
          `    [BASE ${ev.runIndex}/${ev.totalRuns}] ${ev.profileId} done → score=${ev.behavior.score.toLocaleString()}, surv=${ev.behavior.survivalSec}s, hits=${ev.behavior.hitsTaken}`,
        );
      }
    },
  });

  opts.onProgress?.(
    `  Phase B: Running matched CANDIDATE build ${record.id} (${JSON.stringify(record.parameterOverrides)})...`,
  );

  const populationReport = await runner.run(opts.adapter, {
    profiles,
    seeds,
    commitRef: pinnedCommit,
    mode: "browser",
    maxDurationMs,
    parameterOverrides: record.parameterOverrides,
    playwright: pw,
    onProgress: (ev) => {
      if (ev.phase === "start") {
        opts.onProgress?.(
          `    [CAND ${ev.runIndex}/${ev.totalRuns}] ${ev.profileId} (seed ${ev.seed})...`,
        );
      } else if (ev.behavior) {
        opts.onProgress?.(
          `    [CAND ${ev.runIndex}/${ev.totalRuns}] ${ev.profileId} done → score=${ev.behavior.score.toLocaleString()}, surv=${ev.behavior.survivalSec}s, hits=${ev.behavior.hitsTaken}`,
        );
      }
    },
  });

  const matchedDeltas: MatchedBrowserDelta[] = populationReport.profiles.map(
    (cand) => {
      const base = baselinePopulationReport.profiles.find(
        (b) => b.profileId === cand.profileId,
      );
      return {
        profileId: cand.profileId,
        baselineScoreMean: base?.score.mean ?? 0,
        candidateScoreMean: cand.score.mean,
        baselineSurvivalMean: base?.survivalSec.mean ?? 0,
        candidateSurvivalMean: cand.survivalSec.mean,
        baselineHitsMean: base?.hitsTaken.mean ?? 0,
        candidateHitsMean: cand.hitsTaken.mean,
        baselineRedZoneMean: base?.redZoneRatio.mean ?? 0,
        candidateRedZoneMean: cand.redZoneRatio.mean,
      };
    },
  );

  // Gather recorded videos, screenshots & telemetry from the live browser runs
  const runs: PlaytestRun[] = [];
  const screenshotPaths: string[] = [];
  const videoPaths: string[] = [];
  const popArtifactsDir = path.join(
    opts.dataDir,
    "artifacts",
    populationReport.id,
  );

  try {
    const runDirs = await readdir(popArtifactsDir);
    for (const rd of runDirs) {
      const runPath = path.join(popArtifactsDir, rd);
      const files = await readdir(runPath).catch(() => []);
      let runVideo: string | undefined;
      let runAudio: string | undefined;
      const runShots: string[] = [];
      let telemetryData: {
        runId?: string;
        profile?: string;
        finalState?: { stageTime?: number; score?: number; gameOver?: boolean };
        events?: TelemetryEvent[];
      } | null = null;

      for (const f of files) {
        const full = path.join(runPath, f);
        if (f.endsWith(".png")) {
          screenshotPaths.push(full);
          runShots.push(full);
        } else if (f === "audio.webm") {
          runAudio = full;
        } else if (f.endsWith(".webm")) {
          videoPaths.push(full);
          runVideo = full;
        } else if (f === "telemetry.json") {
          telemetryData = JSON.parse(await readFile(full, "utf8"));
        }
      }

      if (telemetryData) {
        runs.push({
          id: telemetryData.runId ?? rd,
          experimentId: record.id,
          gameId: record.gameId,
          personaId: telemetryData.profile ?? rd,
          seed: populationReport.seeds[0] ?? 2026,
          startedAt: populationReport.createdAt,
          endedAt: new Date().toISOString(),
          durationMs: Math.round(
            (telemetryData.finalState?.stageTime ?? opts.durationSec ?? 30) *
              1000,
          ),
          outcome: telemetryData.finalState?.gameOver ? "failed" : "completed",
          score: telemetryData.finalState?.score ?? 0,
          events: telemetryData.events ?? [],
          rawMetrics: {},
          artifacts: {
            videoPath: runVideo,
            audioPath: runAudio,
            screenshotPaths: runShots,
          },
        });
      }
    }
  } catch {
    // Artifacts folder may be empty
  }

  // Run the 8-dimension AI Game Critic with matched baseline + candidate live browser evidence
  const indicators = extractOverheatIndicators({
    runs,
    populations: [populationReport],
  });
  const critic = new AIGameCritic(opts.llm);
  const evaluationReport = await critic.evaluate({
    game: opts.adapter.descriptor,
    targetType: "experiment",
    targetId: record.id,
    baselineVersion: pinnedCommit ?? record.baselineVersion,
    indicatorsByDimension: indicators.byDimension,
    runs,
    populations: [populationReport],
    baselinePopulation: baselinePopulationReport,
    screenshotPaths: screenshotPaths.slice(0, 4),
    videoPaths: videoPaths.slice(0, 4),
  });

  const evalStore = new EvaluationStore(opts.dataDir);
  await evalStore.save(evaluationReport);

  // Attach live browser runs & matched comparison summary to the experiment record
  const deltaSummary = matchedDeltas
    .map(
      (d) =>
        `${d.profileId}: score ${Math.round(d.baselineScoreMean)}→${Math.round(d.candidateScoreMean)}, hits ${d.baselineHitsMean.toFixed(1)}→${d.candidateHitsMean.toFixed(1)}`,
    )
    .join("; ");
  record.playtestRuns = [...record.playtestRuns, ...runs];
  record.conclusions = `${record.conclusions ? record.conclusions + " | " : ""}Matched browser verification (${pinnedCommit ? pinnedCommit.slice(0, 7) : "HEAD"}, seeds [${seeds.join(",")}]: ${deltaSummary}) | AI critic (${evaluationReport.id}): ${evaluationReport.executiveSummary}`;
  await opts.store.saveExperiment(record);

  return {
    experimentId: record.id,
    pinnedCommit,
    seeds,
    baselinePopulationReport,
    populationReport,
    matchedDeltas,
    evaluationReport,
    videoPaths,
    screenshotPaths,
  };
}
