import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AIGameCritic,
  createOverheatDescriptor,
  EVALUATION_DIMENSIONS,
  EvaluationStore,
  extractOverheatIndicators,
  MockLLMProvider,
  OverheatAdapter,
  PlayerProfileRegistry,
  PopulationRunner,
  runHoldoutIntegrityCheck,
  SafeWorkspaceIsolator,
  type PlaytestRun,
} from "../src/index.js";

test("Phase 3 defines all 8 independent evaluation dimensions with methods and limitations", () => {
  assert.equal(EVALUATION_DIMENSIONS.length, 8);
  for (const dim of EVALUATION_DIMENSIONS) {
    assert.ok(dim.qualitativeAssessmentMethods.length > 0);
    assert.ok(dim.knownLimitations.length > 0);
  }
});

test("extractOverheatIndicators and AIGameCritic produce 8 separated dimensions with evidence, interpretation, uncertainty, and holdout guards", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-eval-"));
  try {
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });
    const reg = new PlayerProfileRegistry();
    const runner = new PopulationRunner(
      dataDir,
      new SafeWorkspaceIsolator(dataDir),
    );
    const pop = await runner.run(adapter, {
      profiles: reg.list(),
      attemptsPerProfile: 4,
      baseSeed: 2026,
      mode: "simulated",
    });

    const sampleRun: PlaytestRun = {
      id: "run-eval-1",
      experimentId: "base-1",
      gameId: "overheat",
      personaId: "expert",
      seed: 2026,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationMs: 30_000,
      outcome: "completed",
      score: 120_000,
      events: [
        { timestampMs: 1000, type: "enemy_spawned", payload: { enemyType: "ScoutDrone" } },
        { timestampMs: 2000, type: "enemy_spawned", payload: { enemyType: "RailTurret" } },
        { timestampMs: 3000, type: "movement_sample", payload: { enemyBulletsCount: 16 } },
        { timestampMs: 3100, type: "damage_taken", payload: { stageTime: 3.1, hp: 4 } },
        { timestampMs: 4500, type: "movement_sample", payload: { enemyBulletsCount: 4 } },
        { timestampMs: 5000, type: "damage_taken", payload: { stageTime: 5.0, hp: 3 } },
        { timestampMs: 7000, type: "health_recovered", payload: { hp: 4 } },
        { timestampMs: 8000, type: "enemy_killed", payload: { isRedZone: true } },
        { timestampMs: 8500, type: "overheat_ready", payload: { stageTime: 8.5 } },
        { timestampMs: 9500, type: "overheat_special_triggered", payload: { stageTime: 9.5 } },
        { timestampMs: 10000, type: "graze", payload: { grazeCount: 1 } },
        { timestampMs: 10500, type: "weapon_shoulder", payload: {} },
      ],
      rawMetrics: {},
    };

    const bundle = extractOverheatIndicators({
      runs: [sampleRun],
      populations: [pop],
    });
    assert.equal(bundle.summaryStats.totalDamageEvents, 2);
    assert.equal(bundle.summaryStats.highDensityDamageEvents, 1);
    assert.equal(bundle.summaryStats.damageClustersWithin4s, 1);
    assert.equal(bundle.summaryStats.healthRecoveredCount, 1);
    assert.equal(bundle.summaryStats.avgOverheatResponseSec, 1);

    const critic = new AIGameCritic(new MockLLMProvider());
    const report = await critic.evaluate({
      game: createOverheatDescriptor({
        type: "url",
        url: "https://takjohn.github.io/overheat/",
      }),
      targetType: "baseline",
      targetId: "base-1",
      indicatorsByDimension: bundle.byDimension,
      runs: [sampleRun],
      populations: [pop],
    });

    assert.equal(report.dimensions.length, 8);
    // Explicitly no single aggregate fun score
    assert.equal("aggregateFunScore" in report, false);
    for (const d of report.dimensions) {
      assert.ok(d.observedEvidence.length > 0);
      assert.ok(d.subjectiveInterpretation.length > 0);
      assert.ok(d.uncertainty.reasons.length > 0);
      assert.ok(d.knownLimitations.length > 0);
    }
    assert.ok(report.tradeOffs.length > 0);
    assert.ok(report.recommendedHumanChecks.length > 0);

    const store = new EvaluationStore(dataDir);
    await store.save(report);
    const listed = await store.list();
    assert.equal(listed.length, 1);

    // Verify holdout check warns when holdout seeds weren't run
    const holdout = runHoldoutIntegrityCheck({ population: pop });
    assert.equal(holdout.checkedAgainstHoldout, false);
    assert.ok(holdout.metricGamingWarnings.length > 0);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
