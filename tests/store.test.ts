import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHumanFeedback } from "../src/evaluation/feedback.js";
import { FileExperimentStore } from "../src/experiments/store.js";
import type { ExperimentRecord } from "../src/core/types.js";

test("FileExperimentStore persists experiments including failures and human feedback", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-store-"));
  try {
    const store = new FileExperimentStore(tmpDir);
    const now = new Date().toISOString();

    const failedExp: ExperimentRecord = {
      id: "exp-failed-1",
      gameId: "overheat",
      isBaseline: false,
      status: "failed",
      parameterOverrides: { coolingRate: 99 },
      playtestRuns: [],
      humanFeedback: [],
      failureReason: "Parameter coolingRate exceeds max",
      createdAt: now,
      updatedAt: now,
    };

    await store.saveExperiment(failedExp);

    const loaded = await store.getExperiment("exp-failed-1");
    assert.ok(loaded);
    assert.equal(loaded.status, "failed");
    assert.equal(loaded.failureReason, "Parameter coolingRate exceeds max");

    const fb = createHumanFeedback({
      experimentId: "exp-failed-1",
      reviewerId: "tester-1",
      enjoymentRating: 2,
      fairnessRating: 2,
      satisfactionRating: 2,
      wouldReplay: false,
      preferredVariant: "baseline",
      notes: "Broken build; keeping for history.",
    });

    const withFb = await store.appendHumanFeedback("exp-failed-1", fb);
    assert.equal(withFb.humanFeedback.length, 1);

    const all = await store.listExperiments({ gameId: "overheat" });
    assert.equal(all.length, 1);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
