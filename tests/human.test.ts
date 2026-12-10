import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createOverheatDescriptor,
  HumanFeedbackStore,
  MockLLMProvider,
  ResearchDesignerRole,
  unblindSlotChoice,
} from "../src/index.js";

test("Phase 5: blind A/B unblinding, multi-tester separation, discrepancy investigation, train/val split, and reversible edits", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-p5-"));
  try {
    assert.equal(unblindSlotChoice("A", true), "experiment");
    assert.equal(unblindSlotChoice("B", true), "baseline");
    assert.equal(unblindSlotChoice("A", false), "baseline");
    assert.equal(unblindSlotChoice("B", false), "experiment");
    assert.equal(unblindSlotChoice("tie", true), "tie");

    const store = new HumanFeedbackStore(tmpDir);

    // 1. Single owner tester triggers representativeness warning
    const s1 = await store.createBlindSession({
      gameId: "overheat",
      experimentId: "exp-1",
      experimentTitle: "Snappier Post-Special Recovery",
      baselineVersion: "abc1234",
      area: "overheating",
      targetVariable: "lockoutDurationMult",
      parameterOverrides: { lockoutDurationMult: 0.75 },
      testerId: "owner",
      testerName: "Project Owner",
      testerRole: "owner",
      telemetryOptIn: true,
      orderSeed: 2, // even => experimentIsA = true
      automatedPrediction: {
        source: "blind_critic",
        predictedPreference: "baseline",
        summary: "Automation preferred baseline due to score_mean.",
        keyMetrics: { score_mean: -0.25 },
      },
    });
    assert.equal(s1.mapping.experimentIsA, true);

    const r1 = await store.submitFeedback({
      sessionId: s1.id,
      blindChoice: "A", // experiment
      ratings: {
        enjoyment: 5,
        challenge: 4,
        fairness: 5,
        satisfaction: 5,
        pacing: 4,
        replayability: 5,
      },
      freeText: "Felt much punchier after triggering Overheat Special.",
      moments: [
        { kind: "enjoyable", slot: "A", note: "Clean recovery after boss volley" },
      ],
      telemetry: [{ slot: "A", score: 120000, hitsTaken: 1 }],
    });
    assert.equal(r1.session.unblindedChoice, "experiment");
    assert.equal(r1.session.agreedWithAutomation, false);
    assert.match(r1.state.representativenessWarning, /Only 1 tester/);
    assert.equal(r1.session.telemetry.length, 1);

    // 2. Add a second distinct tester + more sessions to trigger discrepancy investigation & validation split
    for (let i = 0; i < 5; i++) {
      const isSecondTester = i % 2 === 0;
      const sess = await store.createBlindSession({
        gameId: "overheat",
        experimentId: `exp-${i + 2}`,
        experimentTitle: `Overheating Variant ${i + 2}`,
        baselineVersion: "abc1234",
        area: "overheating",
        targetVariable: "heatGainMult",
        parameterOverrides: { heatGainMult: 1.15 + i * 0.02 },
        testerId: isSecondTester ? "alex" : "owner",
        testerName: isSecondTester ? "Alex" : "Project Owner",
        testerRole: isSecondTester ? "playtester" : "owner",
        orderSeed: i % 2 === 0 ? 3 : 4, // alternates slot A / slot B
        automatedPrediction: {
          source: "blind_critic",
          predictedPreference: "baseline",
          summary: "Automation favoured baseline.",
          keyMetrics: { score_mean: -0.3 },
        },
      });
      const expSlot = sess.mapping.experimentIsA ? "A" : "B";
      await store.submitFeedback({
        sessionId: sess.id,
        blindChoice: expSlot,
        ratings: {
          enjoyment: 4,
          challenge: 4,
          fairness: 4,
          satisfaction: 5,
          pacing: 4,
          replayability: 4,
        },
        freeText: "Red Zone felt exciting and fair.",
      });
    }

    const state = await store.getState();
    assert.equal(Object.keys(state.testers).length, 2);
    assert.match(state.representativenessWarning, /2 distinct human testers/);
    assert.equal(state.validation.hasEnoughDataForSplit, true);
    assert.ok(state.validation.validationCount >= 1);
    assert.equal(state.validation.validationAgreementWithHuman, 1);

    // Recurring human vs AI contradiction opens discrepancy investigation & flags unreliable metric
    assert.ok(state.discrepancies.length >= 1);
    assert.ok(
      state.unreliableMetrics.some((m) => m.metric === "score_mean"),
      "Expected score_mean to be flagged as an unreliable proxy metric",
    );

    // 3. Editable & Reversible snapshots
    const versionBeforeEdit = state.version;
    const edited = await store.editState({
      reason: "Increase fairness weight and record explicit studio belief",
      collectiveWeights: { fairness: 1.85 },
      addBelief: {
        statement: "Fair telegraphing matters more than raw survival time.",
        scope: "collective",
      },
    });
    assert.equal(edited.collectiveWeights.fairness, 1.85);
    assert.ok(
      edited.beliefs.some((b) =>
        b.statement.includes("Fair telegraphing matters more"),
      ),
    );

    const reverted = await store.revertToVersion(
      versionBeforeEdit,
      "Testing rollback",
    );
    assert.notEqual(reverted.collectiveWeights.fairness, 1.85);
    assert.ok(
      !reverted.beliefs.some((b) =>
        b.statement.includes("Fair telegraphing matters more"),
      ),
    );

    // 4. Designer uses learned positive areaAffinity ("overheating") to prioritize experiment selection
    const designer = new ResearchDesignerRole(new MockLLMProvider(), store);
    const proposal = await designer.proposeNext({
      game: createOverheatDescriptor(),
      priorIterations: [],
      allowLLMCall: false,
    });
    assert.ok(proposal.hypothesis);
    assert.equal(proposal.hypothesis.area, "overheating");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
