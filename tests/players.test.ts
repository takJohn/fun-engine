import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assessStageProgression,
  BUILTIN_PLAYER_PROFILES,
  CalibrationStore,
  composePlayerProfile,
  createHumanCalibrationMetrics,
  createInitialLearningState,
  HumanLikeController,
  OverheatAdapter,
  PlayerProfileRegistry,
  PopulationRunner,
  SafeWorkspaceIsolator,
  type PlayerProfile,
  type ProfileDistributionSummary,
  type VisibleObservation,
} from "../src/index.js";

test("PlayerProfileRegistry separates skill from personality and loads custom JSON profiles", async () => {
  const reg = new PlayerProfileRegistry();
  for (const required of [
    "beginner",
    "intermediate",
    "expert",
    "aggressive",
    "cautious",
    "exploratory",
  ]) {
    assert.ok(reg.listIds().includes(required));
  }

  // Orthogonal composition: aggressive can be beginner OR expert
  const begAgg = reg.require("beginner-aggressive");
  const expAgg = reg.require("expert-aggressive");
  assert.equal(begAgg.skillTier, "beginner");
  assert.equal(begAgg.personalityId, "aggressive");
  assert.equal(expAgg.skillTier, "expert");
  assert.equal(expAgg.personalityId, "aggressive");
  assert.equal(begAgg.preferredXFraction, expAgg.preferredXFraction);
  assert.ok(expAgg.predictionHorizonSec > begAgg.predictionHorizonSec);
  assert.ok(expAgg.reactionDelayMs < begAgg.reactionDelayMs);

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-profiles-"));
  try {
    const custom: PlayerProfile = {
      ...BUILTIN_PLAYER_PROFILES[1]!,
      id: "speedrunner",
      name: "Speedrunner",
      skillTier: "expert",
      personalityId: "aggressive",
      motivation: "mastery",
      preferredXFraction: 0.44,
    };
    await writeFile(
      path.join(tmpDir, "speedrunner.json"),
      JSON.stringify(custom, null, 2),
      "utf8",
    );

    const loaded = await reg.loadFromDirectory(tmpDir);
    assert.equal(loaded.length, 1);
    assert.equal(reg.require("speedrunner").name, "Speedrunner");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("HumanLikeController enforces natural cognitive limits (delay, overload, learning) without random mistakes", () => {
  const beginner = new PlayerProfileRegistry().require("beginner");
  const learning = createInitialLearningState(beginner);
  const ctrl = new HumanLikeController(beginner, learning, 42);

  const makeObs = (
    timestampMs: number,
    threatCount: number,
  ): VisibleObservation => ({
    timestampMs,
    screenWidth: 480,
    screenHeight: 270,
    player: {
      x: 80,
      y: 135,
      hp: 5,
      maxHp: 5,
      resource: 85,
      resourceHighZone: true,
      specialReady: false,
      secondaryReady: true,
    },
    hud: { score: 0, phase: 1, stageTimeSec: timestampMs / 1000 },
    visibleEntities: Array.from({ length: threatCount }, (_, i) => ({
      id: `b-${i}`,
      kind: i === 0 ? "enemy" : "bullet",
      visualType: i === 0 ? "ScoutDrone" : "plasma",
      x: 150 + i * 10,
      y: 135,
    })),
    isTerminal: false,
  });

  const intent = ctrl.decide(makeObs(0, 6));
  assert.ok(intent.cognitiveMeta);
  assert.equal(intent.cognitiveMeta.overloaded, true);
  assert.equal(
    intent.cognitiveMeta.trackedThreatCount,
    beginner.maxSimultaneousThreats,
  );
  assert.ok(intent.cognitiveMeta.effectiveReactionDelayMs >= 300);

  const famBefore = learning.patternFamiliarity.ScoutDrone ?? 0;
  for (let t = 100; t <= 1000; t += 100) {
    ctrl.decide(makeObs(t, 2));
  }
  ctrl.finishAttempt();
  assert.equal(learning.attemptsCompleted, 1);
  assert.ok(learning.adaptationLevel > 0);
  assert.ok((learning.patternFamiliarity.ScoutDrone ?? 0) > famBefore);
  assert.ok(ctrl.getRedZoneRatio() > 0);
});

test("Controlled multi-seed study validates statistically meaningful differentiation and orthogonal skill x personality", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-pop-"));
  try {
    const reg = new PlayerProfileRegistry();
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });
    const runner = new PopulationRunner(
      dataDir,
      new SafeWorkspaceIsolator(dataDir),
    );

    const profiles = [
      ...reg.list(),
      composePlayerProfile("beginner", "aggressive"),
      composePlayerProfile("expert", "aggressive"),
    ];

    const report = await runner.run(adapter, {
      profiles,
      attemptsPerProfile: 10,
      baseSeed: 2026,
      mode: "simulated",
    });

    assert.equal(report.profiles.length, 8);
    assert.ok(report.stageProgressionAssessment);
    assert.equal(report.stageProgressionAssessment.stageRole, "opening_stage");
    assert.ok(
      report.approximateHumanModelNotice.includes("not accurate substitutes"),
    );

    for (const check of report.differentiationChecks) {
      assert.equal(
        check.passed,
        true,
        `Differentiation check failed: ${check.name} (${check.details})`,
      );
    }
    assert.equal(report.allDifferentiationChecksPassed, true);

    const scoreStat = report.statisticalComparisons.find(
      (s) =>
        s.groupA === "expert" &&
        s.groupB === "beginner" &&
        s.metric === "score",
    );
    assert.ok(scoreStat);
    assert.ok(
      scoreStat.cohensD >= 0.8,
      `Expected large effect size (d >= 0.8) between expert and beginner score, got d=${scoreStat.cohensD}`,
    );

    // Verify human calibration store comparison
    const calStore = new CalibrationStore(dataDir);
    const sample = await calStore.saveSample({
      gameId: "overheat",
      playerLabel: "human-tester",
      selfReportedSkill: "expert",
      seed: 2026,
      metrics: createHumanCalibrationMetrics({
        seed: 2026,
        score: 120_000,
        survivalSec: 45,
        hitsTaken: 2,
      }),
    });
    const cmp = calStore.compareAgainstPopulation(sample, report);
    assert.ok(cmp);
    assert.equal(cmp.matchedProfileId, "expert");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("assessStageProgression generalizes opening_stage vs endgame diagnostics across any game", () => {
  const mk = (id: string, clearRate: number) =>
    ({ profileId: id, clearRate }) as ProfileDistributionSummary;

  const openingTooHard = assessStageProgression(
    [mk("beginner", 0.0), mk("intermediate", 0.1), mk("expert", 0.9)],
    { stageRole: "opening_stage" },
  );
  assert.ok(openingTooHard);
  assert.equal(openingTooHard.status, "too_punishing");
  assert.match(openingTooHard.diagnostics[0]!, /opening stage.*Intermediate/i);

  const endgameTooEasy = assessStageProgression(
    [mk("beginner", 0.4), mk("intermediate", 0.6), mk("expert", 1.0)],
    { stageRole: "endgame" },
  );
  assert.ok(endgameTooEasy);
  assert.equal(endgameTooEasy.status, "too_forgiving");
});
