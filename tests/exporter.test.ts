import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  bakeOverheatEntitiesSource,
  createOverheatDescriptor,
  exportExperimentCopy,
  type ExperimentRecord,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

const SAMPLE_ENTITIES_JS = `export const MECH_ROSTER = [
  {
    id: 'vanguard',
    maxHp: 5,
    speed: 172,
    accel: 28,
    attackMult: 1.0,
    rateMult: 1.0,
    shoulderMaxCd: 3.4,
    lockoutDuration: 1.0,
  },
];

export class GameWorld {
  triggerHitstop(frames = 2) {
    this.hitstop = Math.max(this.hitstop, (frames * 1.0) / 60);
  }

  addShake(mag, dx = 0, dy = 0) {
    const scaled = mag * 1.0;
    this.shakeMag = scaled;
  }

  addScore(basePoints) {
    const redMult = this.player.isRedZone() ? 2 : 1;
    return basePoints * redMult;
  }

  spawnEnemyBullet(x, y, vx, vy, style = 'cyan', radius = 3.5) {
    this.enemyBullets.push({
      x,
      y,
      vx,
      vy,
      style,
      radius,
    });
  }
}
`;

test("Level A exporter bakes source overrides into a separate copy and generates a clean git apply patch", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-export-"));
  try {
    // 1. Direct unit test of source baking
    const baked = bakeOverheatEntitiesSource(SAMPLE_ENTITIES_JS, {
      lockoutDurationMult: 0.75,
      hitstopMult: 1.3,
      redZoneScoreMult: 2.5,
    });
    assert.equal(baked.appliedChanges.length, 3);
    assert.match(baked.updatedSource, /lockoutDuration: 0\.75,/);
    assert.match(baked.updatedSource, /frames \* 1\.3/);
    assert.match(baked.updatedSource, /const scaled = mag \* 1\.3;/);
    assert.match(baked.updatedSource, /\? 2\.5 : 1;/);

    // 1b. Phase 6 structural modes bake cleanly into source overrides too
    const bakedMode = bakeOverheatEntitiesSource(SAMPLE_ENTITIES_JS, {
      gameMode: "glass_cannon",
      controlSchemeMod: "snap_dodge_boost",
    });
    assert.equal(bakedMode.unbakedOverrides.length, 0);
    assert.match(bakedMode.updatedSource, /maxHp: 3,/);
    assert.match(bakedMode.updatedSource, /attackMult: 1\.38,/);
    assert.match(bakedMode.updatedSource, /speed: 200,/);

    // 2. End-to-end export from a local git repo -> separate copy + valid .patch
    const prodRepo = path.join(tmpDir, "prod-overheat");
    const dataDir = path.join(tmpDir, "data");
    await execFileAsync("git", ["init", prodRepo]);
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: prodRepo });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: prodRepo });
    await mkdir(path.join(prodRepo, "src"), { recursive: true });
    await writeFile(
      path.join(prodRepo, "src", "entities.js"),
      SAMPLE_ENTITIES_JS,
      "utf8",
    );
    await execFileAsync("git", ["add", "."], { cwd: prodRepo });
    await execFileAsync("git", ["commit", "-m", "baseline"], { cwd: prodRepo });
    const { stdout: headHash } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: prodRepo,
    });

    const record: ExperimentRecord = {
      id: "exp-overheat-export01",
      gameId: "overheat",
      isBaseline: false,
      baselineVersion: headHash.trim(),
      status: "awaiting_human_review",
      hypothesis: {
        id: "hyp-1",
        gameId: "overheat",
        title: "Snappier Lockout + Stronger Hitstop",
        observation: "Test",
        proposedChange: "Bake lockout & hitstop",
        expectedHumanImpact: "Punchier feel",
        risks: [],
        parameterOverrides: { lockoutDurationMult: 0.75, hitstopMult: 1.3 },
        authoredBy: "ai",
        createdAt: new Date().toISOString(),
      },
      changesMade: [],
      testConditions: {
        mode: "simulated",
        personas: ["expert"],
        seeds: [2026],
        deterministicSeeded: true,
        baselineCommit: headHash.trim(),
      },
      parameterOverrides: { lockoutDurationMult: 0.75, hitstopMult: 1.3 },
      playtestRuns: [],
      humanFeedback: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const res = await exportExperimentCopy({
      dataDir,
      descriptor: createOverheatDescriptor({ type: "local", path: prodRepo }),
      record,
    });

    assert.equal(res.appliedChanges.length, 2);
    assert.ok(res.patchContent.includes("lockoutDuration: 0.75"));
    assert.ok(res.patchContent.includes("frames * 1.3"));

    // Original production repo MUST remain completely untouched
    const { stdout: prodStatus } = await execFileAsync(
      "git",
      ["status", "--porcelain"],
      { cwd: prodRepo },
    );
    assert.equal(prodStatus.trim(), "");

    // Applying the generated .patch cleanly works on a fresh clone
    const applyTarget = path.join(tmpDir, "apply-check");
    await execFileAsync("git", ["clone", "--no-hardlinks", prodRepo, applyTarget]);
    await execFileAsync("git", ["apply", res.patchPath], { cwd: applyTarget });
    const patchedSrc = await readFile(
      path.join(applyTarget, "src", "entities.js"),
      "utf8",
    );
    assert.match(patchedSrc, /lockoutDuration: 0\.75,/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
