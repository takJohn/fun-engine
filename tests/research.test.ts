import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  assertDisjointFromHoldout,
  assertSingleVariableOverride,
  BlindGameCriticRole,
  createOverheatDescriptor,
  DEFAULT_HOLDOUT_SEEDS,
  FileExperimentStore,
  MockLLMProvider,
  OverheatAdapter,
  ResearchCoordinator,
  ResearchDesignerRole,
  ResearchDeveloperRole,
  ResearchPlaytesterRole,
  SafeWorkspaceIsolator,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

test("assertSingleVariableOverride enforces one major gameplay variable at a time", () => {
  assert.equal(assertSingleVariableOverride({ heatGainMult: 1.2 }), "heatGainMult");
  assert.throws(
    () => assertSingleVariableOverride({}),
    /single-variable constraint/,
  );
  assert.throws(
    () =>
      assertSingleVariableOverride({
        heatGainMult: 1.2,
        bulletSpeedMult: 0.9,
      }),
    /single-variable constraint/,
  );
});

test("ResearchCoordinator runs a 10-iteration blind-evaluated autonomous batch within budget limits", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-res-"));
  try {
    const store = new FileExperimentStore(dataDir);
    const isolator = new SafeWorkspaceIsolator(dataDir);
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });

    const coordinator = new ResearchCoordinator({
      dataDir,
      store,
      isolator,
      designer: new ResearchDesignerRole(new MockLLMProvider()),
      developer: new ResearchDeveloperRole(isolator),
      playtester: new ResearchPlaytesterRole(dataDir, isolator, [
        "beginner",
        "intermediate",
        "expert",
      ]),
      critic: new BlindGameCriticRole(new MockLLMProvider()),
    });

    const batch = await coordinator.runBatch(adapter, {
      attemptsPerProfile: 3,
      baseSeed: 2026,
      limits: {
        maxIterations: 10,
        maxDurationMs: 60_000,
        maxTotalRuns: 2000,
        maxLLMCalls: 20,
        maxEstimatedCostUsd: 1.0,
      },
    });

    assert.equal(batch.usage.iterationsCompleted, 10);
    assert.equal(batch.iterations.length, 10);
    assert.ok(batch.safetyNotice.includes("never auto-merged") || batch.safetyNotice.includes("ever auto-merged"));

    // Every iteration must change exactly 1 variable and have a blind critic verdict
    for (const it of batch.iterations) {
      assert.equal(Object.keys(it.parameterOverrides).length, 1);
      assert.ok(
        it.blindVerdict.experimentWasLabel === "A" ||
          it.blindVerdict.experimentWasLabel === "B",
      );
      assert.ok(
        [
          "refine",
          "further_investigate",
          "inconclusive_on_holdout",
          "abandon",
          "rejected_on_holdout",
        ].includes(it.decision),
      );
      if (it.decision === "inconclusive_on_holdout") {
        assert.equal(it.holdoutPassed, false);
        assert.match(it.decisionReason, /did not reproduce/i);
      }
      if (it.decision === "further_investigate" && it.holdoutPassed === true) {
        assert.doesNotMatch(it.decisionReason, /\(tie\)/i);
      }
    }

    // All experiments (baseline + 10 iterations) must be permanently retained in store
    const storedExps = await store.listExperiments({ gameId: "overheat" });
    assert.equal(storedExps.length, 11);

    // Budget limit test: stop early when maxTotalRuns is tiny
    const limitedBatch = await coordinator.runBatch(adapter, {
      attemptsPerProfile: 2,
      limits: { maxIterations: 10, maxTotalRuns: 1 },
    });
    assert.equal(limitedBatch.usage.stoppedReason, "compute_limit");
    assert.equal(limitedBatch.usage.iterationsCompleted, 0);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("Holdout uses exact reserved seeds, enforces screening disjointness, and isolator pins recorded commits", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-rigor-"));
  try {
    // 1. Disjointness guard rejects overlap with DEFAULT_HOLDOUT_SEEDS
    assert.throws(
      () => assertDisjointFromHoldout([2026, 9137, 2228]),
      /overlap reserved holdout seeds/,
    );

    const isolator = new SafeWorkspaceIsolator(tmpDir);
    const playtester = new ResearchPlaytesterRole(tmpDir, isolator, [
      "beginner",
      "expert",
    ]);
    const adapter = new OverheatAdapter({
      type: "url",
      url: "https://takjohn.github.io/overheat/",
    });

    // 2. runHoldout executes the exact reserved seed list [9001, 9137, 9277, 9419, 9551]
    const holdoutPop = await playtester.runHoldout(adapter, {});
    assert.deepEqual(holdoutPop.seeds, [...DEFAULT_HOLDOUT_SEEDS]);

    // 3. runScreening throws if custom baseSeed collides with holdout seeds
    await assert.rejects(
      () => playtester.runScreening(adapter, {}, 3, DEFAULT_HOLDOUT_SEEDS[0]!),
      /overlap reserved holdout seeds/,
    );

    // 4. SafeWorkspaceIsolator pins worktree to an older recorded commit even after HEAD moves
    const repoDir = path.join(tmpDir, "fake-game");
    await execFileAsync("git", ["init", repoDir]);
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    await writeFile(path.join(repoDir, "version.txt"), "v1\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "v1"], { cwd: repoDir });
    const { stdout: v1HashOut } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDir });
    const v1Hash = v1HashOut.trim();

    await writeFile(path.join(repoDir, "version.txt"), "v2\n", "utf8");
    await execFileAsync("git", ["add", "."], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "v2"], { cwd: repoDir });

    const desc = createOverheatDescriptor({ type: "local", path: repoDir });
    const pinnedWs = await isolator.isolate("pinned-test", desc, {
      commitRef: v1Hash,
    });
    assert.equal(pinnedWs.sourceCommit, v1Hash);
    const pinnedContent = await readFile(
      path.join(pinnedWs.rootPath, "version.txt"),
      "utf8",
    );
    assert.equal(pinnedContent.trim(), "v1");
    await isolator.cleanup(pinnedWs);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
