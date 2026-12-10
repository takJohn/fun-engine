import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BlindGameCriticRole,
  DiscoveryEngine,
  FileExperimentStore,
  HumanFeedbackStore,
  MockLLMProvider,
  OverheatAdapter,
  ResearchPlaytesterRole,
  SafeWorkspaceIsolator,
} from "../src/index.js";

test("Phase 6: DiscoveryEngine runs exploration mode, updates Research Memory, generates periodic report, and supports checkpoints & cancellation", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-p6-"));
  try {
    const store = new FileExperimentStore(dataDir);
    const isolator = new SafeWorkspaceIsolator(dataDir);
    const humanStore = new HumanFeedbackStore(dataDir);
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });

    const engine = new DiscoveryEngine({
      dataDir,
      store,
      isolator,
      playtester: new ResearchPlaytesterRole(dataDir, isolator, [
        "beginner",
        "expert",
      ]),
      critic: new BlindGameCriticRole(new MockLLMProvider()),
      humanFeedbackStore: humanStore,
    });

    // 1. Run an Exploration session (6 iterations across novel modes, enemy behaviors, controls, combos/revisits)
    const { checkpoint, report, memory } = await engine.runSession(adapter, {
      mode: "exploration",
      attemptsPerProfile: 2,
      limits: {
        maxIterations: 6,
        maxDurationMs: 60_000,
        maxTotalRuns: 1000,
      },
    });

    assert.equal(checkpoint.status, "completed");
    assert.equal(checkpoint.iterations.length, 6);
    assert.ok(report.markdownPath);
    const md = await readFile(report.markdownPath!, "utf8");
    assert.match(md, /Periodic Research Report \(EXPLORATION\)/);

    // Distinct niches explored (diversity check)
    const niches = new Set(
      checkpoint.iterations.map((it) => it.hypothesis.nicheTag),
    );
    assert.ok(niches.size >= 5, `Expected >=5 distinct niches, got ${niches.size}`);

    // Research Memory recorded outcomes & principles
    assert.ok(
      memory.successfulExperiments.length + memory.failedExperiments.length >= 6,
    );
    assert.ok(memory.evidenceBackedPrinciples.length >= 2);
    assert.ok(memory.openResearchQuestions.length >= 1);

    // 2. Clean cancellation via AbortSignal + persistent checkpoint + resume
    const ac = new AbortController();
    ac.abort();
    const cancelledRes = await engine.runSession(adapter, {
      mode: "refinement",
      attemptsPerProfile: 2,
      signal: ac.signal,
      limits: { maxIterations: 3 },
    });
    assert.equal(cancelledRes.checkpoint.status, "cancelled");
    assert.equal(cancelledRes.checkpoint.iterations.length, 0);

    // Resume the cancelled session from its saved checkpoint
    const resumed = await engine.runSession(adapter, {
      mode: "refinement",
      attemptsPerProfile: 2,
      resumeSessionId: cancelledRes.checkpoint.sessionId,
      limits: { maxIterations: 2 },
    });
    assert.equal(resumed.checkpoint.status, "completed");
    assert.equal(resumed.checkpoint.iterations.length, 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
