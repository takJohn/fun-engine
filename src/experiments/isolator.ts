import { execFile } from "node:child_process";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { WorkspaceIsolator } from "../core/interfaces.js";
import type { GameDescriptor, IsolatedWorkspace } from "../core/types.js";

const execFileAsync = promisify(execFile);

async function isGitRepository(dirPath: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: dirPath,
    });
    return true;
  } catch {
    return false;
  }
}

async function getHeadCommit(dirPath: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: dirPath,
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Isolates every experimental build in its own directory or git worktree under
 * `<workspacesRoot>/<experimentId>`.
 *
 * Safety guarantee:
 * - Never writes to, commits on, or merges into the original game source.
 * - Git worktrees are created in detached HEAD mode from the current commit
 *   so the original working tree and branches remain completely untouched.
 */
export class SafeWorkspaceIsolator implements WorkspaceIsolator {
  private readonly workspacesDir: string;
  private readonly cacheDir: string;

  constructor(baseDir: string) {
    this.workspacesDir = path.join(baseDir, "workspaces");
    this.cacheDir = path.join(baseDir, "repo-cache");
  }

  async isolate(
    experimentId: string,
    descriptor: GameDescriptor,
    options?: { commitRef?: string },
  ): Promise<IsolatedWorkspace> {
    const safeId = experimentId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const targetPath = path.join(this.workspacesDir, safeId);
    await mkdir(this.workspacesDir, { recursive: true });
    await rm(targetPath, { recursive: true, force: true });

    const createdAt = new Date().toISOString();

    if (descriptor.source.type === "url") {
      await mkdir(targetPath, { recursive: true });
      return {
        experimentId,
        strategy: "virtual-overlay",
        rootPath: targetPath,
        sourcePathOrUrl: descriptor.source.url,
        createdAt,
        readOnlyOriginalProtected: true,
      };
    }

    if (descriptor.source.type === "local") {
      const sourcePath = path.resolve(descriptor.source.path);
      await stat(sourcePath); // throws if missing

      if (await isGitRepository(sourcePath)) {
        const requestedRef =
          options?.commitRef &&
          options.commitRef !== "unversioned" &&
          options.commitRef !== "unknown"
            ? options.commitRef
            : "HEAD";
        const { stdout: resolvedCommit } = await execFileAsync(
          "git",
          ["rev-parse", "--verify", `${requestedRef}^{commit}`],
          { cwd: sourcePath },
        );
        const sourceCommit = resolvedCommit.trim() || (await getHeadCommit(sourcePath));
        await execFileAsync(
          "git",
          ["worktree", "add", "--detach", targetPath, sourceCommit ?? "HEAD"],
          { cwd: sourcePath },
        );
        return {
          experimentId,
          strategy: "git-worktree",
          rootPath: targetPath,
          sourcePathOrUrl: sourcePath,
          sourceCommit,
          createdAt,
          readOnlyOriginalProtected: true,
        };
      }

      await cp(sourcePath, targetPath, {
        recursive: true,
        filter: (src) => {
          const base = path.basename(src);
          return base !== "node_modules" && base !== ".git";
        },
      });
      return {
        experimentId,
        strategy: "directory-copy",
        rootPath: targetPath,
        sourcePathOrUrl: sourcePath,
        createdAt,
        readOnlyOriginalProtected: true,
      };
    }

    // source.type === "git"
    await mkdir(this.cacheDir, { recursive: true });
    const safeGameId = descriptor.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    const cachedRepoPath = path.join(this.cacheDir, safeGameId);

    const cacheExists = await stat(cachedRepoPath)
      .then(() => true)
      .catch(() => false);

    if (!cacheExists) {
      await execFileAsync("git", [
        "clone",
        descriptor.source.repoUrl,
        cachedRepoPath,
      ]);
    } else {
      await execFileAsync("git", ["fetch", "--all", "--prune"], {
        cwd: cachedRepoPath,
      });
    }

    const ref = descriptor.source.ref ?? "HEAD";
    await execFileAsync(
      "git",
      ["worktree", "add", "--detach", targetPath, ref],
      { cwd: cachedRepoPath },
    );
    const sourceCommit = await getHeadCommit(targetPath);

    return {
      experimentId,
      strategy: "git-worktree",
      rootPath: targetPath,
      sourcePathOrUrl: descriptor.source.repoUrl,
      sourceCommit,
      createdAt,
      readOnlyOriginalProtected: true,
    };
  }

  async cleanup(workspace: IsolatedWorkspace): Promise<void> {
    if (workspace.strategy === "git-worktree") {
      try {
        // Attempt git worktree remove from the source repo (if local) or cache
        const isLocal = await stat(workspace.sourcePathOrUrl)
          .then(() => true)
          .catch(() => false);
        if (isLocal) {
          await execFileAsync(
            "git",
            ["worktree", "remove", "--force", workspace.rootPath],
            { cwd: workspace.sourcePathOrUrl },
          );
          return;
        }
      } catch {
        // Fall back to removing the directory directly
      }
    }
    await rm(workspace.rootPath, { recursive: true, force: true });
  }
}
