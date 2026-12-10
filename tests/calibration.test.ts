import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CriticCalibrationStore,
  DisagreementAnalyzer,
  evaluateWalkForwardAccuracy,
  MockLLMProvider,
  type HumanDisagreementRecord,
} from "../src/index.js";

test("DisagreementAnalyzer diagnoses root causes, separates personal taste vs game identity, and detects inconsistencies", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-cal-"));
  try {
    const store = new CriticCalibrationStore(dataDir);
    const analyzer = new DisagreementAnalyzer(new MockLLMProvider());

    // Initial state must have 0 fabricated judgments
    const initModel = await store.getPreferenceModel();
    assert.equal(initModel.totalHumanJudgments, 0);

    const first: HumanDisagreementRecord = {
      id: "dis-1",
      gameId: "overheat",
      experimentId: "exp-1",
      experimentTitle: "Cleaner Volley Rhythm",
      area: "enemy_attack_patterns",
      targetVariable: "enemyFireRateMult",
      parameterOverrides: { enemyFireRateMult: 0.85 },
      reviewerId: "tak",
      aiRecommendation: "experiment",
      humanJudgment: "baseline",
      isDisagreement: true,
      humanExplanation:
        "Too easy and soft — OVERHEAT is an intense arcade shmup, the critic overweighted beginner overload and performance stats.",
      metricSnapshot: {
        baselineSkillGap: 2.2,
        experimentSkillGap: 2.0,
        baselineBegOverload: 0.85,
        experimentBegOverload: 0.65,
        baselineExpRedZone: 0.3,
        experimentExpRedZone: 0.25,
        baselineExpHits: 0.8,
        experimentExpHits: 0.6,
        baselineBegHits: 5.0,
        experimentBegHits: 3.5,
      },
      createdAt: new Date().toISOString(),
    };

    const lesson1 = await analyzer.analyze(first, []);
    assert.ok(lesson1.rootCauses.includes("game_identity_misunderstanding"));
    assert.ok(lesson1.rootCauses.includes("overemphasis_on_performance"));
    assert.ok(lesson1.rootCauses.includes("incorrect_weighting"));
    assert.equal(lesson1.scope, "game_specific_identity");
    assert.ok((lesson1.weightAdjustments.beginnerOverloadWeight ?? 0) < 0);

    const model1 = await store.recordJudgment(first, lesson1);
    assert.equal(model1.totalHumanJudgments, 1);
    assert.ok(model1.weights.beginnerOverloadWeight < 1.0);
    assert.ok(model1.representativenessCaveat.includes("SINGLE human reviewer"));

    // Second judgment that conflicts with the first on the same area -> triggers independent challenge!
    const conflicting: HumanDisagreementRecord = {
      ...first,
      id: "dis-2",
      experimentId: "exp-2",
      humanJudgment: "experiment",
      humanExplanation:
        "Actually I prefer this easier forgiving rhythm because the baseline felt too hard and brutal.",
      createdAt: new Date().toISOString(),
    };
    const lesson2 = await analyzer.analyze(conflicting, [first]);
    assert.ok(lesson2.inconsistencyNote);
    assert.match(lesson2.inconsistencyNote, /Potential inconsistency|Design tension/);

    // Retrieve relevant lessons for enemy_attack_patterns
    await store.recordJudgment(conflicting, lesson2);
    const retrieved = await store.retrieveRelevantLessons({
      gameId: "overheat",
      area: "enemy_attack_patterns",
      targetVariable: "enemyFireRateMult",
    });
    assert.equal(retrieved.length, 2);

    // Verify walk-forward unseen predictive accuracy report runs cleanly
    const acc = evaluateWalkForwardAccuracy(
      await store.listDisagreements(),
      await store.listLessons(),
    );
    assert.equal(acc.totalRealHumanJudgments, 2);
    assert.equal(acc.evaluableUnseenCases, 2);
    assert.ok(acc.uncalibratedAccuracy !== null);
    assert.ok(acc.calibratedAccuracy !== null);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
