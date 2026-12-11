import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  FileExperimentStore,
  MockLLMProvider,
  OverheatAdapter,
  runEffectivenessBenchmark,
  SafeWorkspaceIsolator,
} from "../src/index.js";

test("Effectiveness benchmark compares Standard Direct Agent vs Full Fun Engine and runs 3 ablations", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-bench-"));
  try {
    const store = new FileExperimentStore(dataDir);
    const isolator = new SafeWorkspaceIsolator(dataDir);
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });

    const report = await runEffectivenessBenchmark({
      dataDir,
      store,
      isolator,
      adapter,
      llm: new MockLLMProvider(),
      iterations: 3,
      attemptsPerProfile: 2,
    });

    assert.equal(report.arms.standardDirectAgent.humanPreference, "pending_blind_human_test");
    assert.equal(report.arms.funEngineFull.humanPreference, "pending_blind_human_test");
    assert.equal(report.ablations.length, 3);
    assert.ok(report.componentAudit.demonstrablyAddsValue.length >= 3);
    assert.ok(report.componentAudit.potentiallyUnnecessary.length >= 1);

    const md = await readFile(report.markdownPath, "utf8");
    assert.match(md, /Controlled Head-to-Head Comparison/);
    assert.match(md, /Ablation Studies/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
