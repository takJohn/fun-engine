import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DefaultExperimentEvaluator,
  DefaultGameDesignAgent,
  FileExperimentStore,
  FunEngine,
  GameAdapterRegistry,
  MockLLMProvider,
  OverheatAdapter,
  SafeWorkspaceIsolator,
  SimulatedPlaytester,
} from "../src/index.js";

test("FunEngine end-to-end Milestone 1 flow: baseline -> propose -> isolated experiment -> human feedback -> failure retention", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-e2e-"));
  try {
    const registry = new GameAdapterRegistry();
    registry.register(
      new OverheatAdapter({
        type: "url",
        url: "https://takjohn.github.io/overheat/",
      }),
    );

    const engine = new FunEngine({
      registry,
      store: new FileExperimentStore(dataDir),
      isolator: new SafeWorkspaceIsolator(dataDir),
      playtester: new SimulatedPlaytester(),
      evaluator: new DefaultExperimentEvaluator(),
      designAgent: new DefaultGameDesignAgent(new MockLLMProvider()),
    });

    // 1. Run baseline
    const baseline = await engine.runBaseline("overheat", {
      seedsPerPersona: 1,
    });
    assert.equal(baseline.isBaseline, true);
    assert.equal(baseline.status, "evaluated");
    assert.equal(baseline.playtestRuns.length, 5);
    assert.ok(baseline.evaluation);
    assert.ok(
      baseline.evaluation.proxyMetrics.every((m) => m.isProxy === true),
    );

    // 2. Propose hypotheses via AI design agent (MockLLMProvider)
    const hypotheses = await engine.proposeHypotheses("overheat", 2);
    assert.equal(hypotheses.length, 2);
    assert.equal(hypotheses[0]?.authoredBy, "ai");

    // 3. Run an isolated experiment for the first hypothesis
    const experiment = await engine.runExperiment("overheat", hypotheses[0]!, {
      seedsPerPersona: 1,
    });
    assert.equal(experiment.baselineId, baseline.id);
    assert.equal(experiment.playtestRuns.length, 5);
    assert.ok(experiment.evaluation);
    assert.equal(experiment.workspace?.readOnlyOriginalProtected, true);

    // 4. Record human feedback (ground truth overrides automated proxies)
    const { record: reviewed } = await engine.recordHumanFeedback({
      experimentId: experiment.id,
      reviewerId: "designer-human",
      enjoymentRating: 5,
      fairnessRating: 4,
      satisfactionRating: 5,
      wouldReplay: true,
      preferredVariant: "experiment",
      notes: "High-heat rhythm feels noticeably more rewarding and readable.",
    });
    assert.equal(reviewed.status, "promoted_candidate");
    assert.equal(reviewed.humanFeedback.length, 1);

    // 5. Verify invalid experiment is recorded as failed in persistent history
    const invalidExp = await engine.runExperiment("overheat", {
      ...hypotheses[0]!,
      id: "hyp-invalid",
      parameterOverrides: { heatGainMult: 999 },
    });
    assert.equal(invalidExp.status, "failed");
    assert.ok(invalidExp.failureReason?.includes("exceeds max"));

    const history = await engine.listHistory("overheat");
    assert.equal(history.length, 3);
    assert.ok(history.some((r) => r.status === "failed"));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
