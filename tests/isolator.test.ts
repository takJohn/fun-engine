import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createOverheatDescriptor } from "../src/adapters/overheat/config.js";
import { SafeWorkspaceIsolator } from "../src/experiments/isolator.js";

const execFileAsync = promisify(execFile);

test("SafeWorkspaceIsolator isolates a local git repo via worktree without modifying original", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fun-engine-iso-"));
  const repoDir = path.join(root, "original-game");
  const engineDataDir = path.join(root, "engine-data");

  try {
    await execFileAsync("git", ["init", repoDir]);
    await execFileAsync("git", ["config", "user.email", "test@funengine.dev"], {
      cwd: repoDir,
    });
    await execFileAsync("git", ["config", "user.name", "Fun Engine Test"], {
      cwd: repoDir,
    });
    await writeFile(path.join(repoDir, "game.txt"), "original-v1\n", "utf8");
    await execFileAsync("git", ["add", "game.txt"], { cwd: repoDir });
    await execFileAsync("git", ["commit", "-m", "initial"], { cwd: repoDir });

    const isolator = new SafeWorkspaceIsolator(engineDataDir);
    const descriptor = createOverheatDescriptor({
      type: "local",
      path: repoDir,
    });

    const workspace = await isolator.isolate("exp-iso-1", descriptor);
    assert.equal(workspace.strategy, "git-worktree");
    assert.equal(workspace.readOnlyOriginalProtected, true);

    // Mutate file inside isolated workspace
    await writeFile(
      path.join(workspace.rootPath, "game.txt"),
      "experimental-v2\n",
      "utf8",
    );

    // Verify original repo is completely untouched
    const originalContent = await readFile(
      path.join(repoDir, "game.txt"),
      "utf8",
    );
    assert.equal(originalContent, "original-v1\n");

    const { stdout: statusOut } = await execFileAsync(
      "git",
      ["status", "--porcelain"],
      { cwd: repoDir },
    );
    assert.equal(statusOut.trim(), "");

    await isolator.cleanup(workspace);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
