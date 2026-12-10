import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type {
  ExperimentRecord,
  GameDescriptor,
  ParameterOverrides,
} from "../core/types.js";

const execFileAsync = promisify(execFile);

export interface ExportedBuildResult {
  experimentId: string;
  gameId: string;
  title: string;
  sourceCommit?: string;
  exportDir: string;
  patchPath: string;
  patchContent: string;
  appliedChanges: string[];
  unbakedOverrides: string[];
  applyCommand: string;
  exportedAt: string;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

/**
 * Cleanly bakes OVERHEAT parameter overrides directly into `src/entities.js`
 * inside an isolated exported copy (NEVER into the production repository).
 */
export function bakeOverheatEntitiesSource(
  source: string,
  overrides: ParameterOverrides,
): {
  updatedSource: string;
  appliedChanges: string[];
  unbakedOverrides: string[];
} {
  let out = source;
  const appliedChanges: string[] = [];
  const unbakedOverrides: string[] = [];

  for (const [key, rawVal] of Object.entries(overrides)) {
    if (key === "mechId") continue;

    if (key === "lockoutDurationMult" && typeof rawVal === "number" && rawVal !== 1) {
      let count = 0;
      out = out.replace(
        /(lockoutDuration:\s*)(\d+(?:\.\d+)?)/g,
        (_, prefix: string, num: string) => {
          count++;
          return `${prefix}${round2(Number(num) * rawVal)}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Scaled ${count} mech lockoutDuration values by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "shoulderCdMult" && typeof rawVal === "number" && rawVal !== 1) {
      let count = 0;
      out = out.replace(
        /(shoulderMaxCd:\s*)(\d+(?:\.\d+)?)/g,
        (_, prefix: string, num: string) => {
          count++;
          return `${prefix}${round2(Number(num) * rawVal)}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Scaled ${count} mech shoulderMaxCd values by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "speedMult" && typeof rawVal === "number" && rawVal !== 1) {
      let count = 0;
      out = out.replace(
        /(speed:\s*)(\d+(?:\.\d+)?)(,\s*\n\s*accel:\s*)(\d+(?:\.\d+)?)/g,
        (_, p1: string, spd: string, p2: string, acc: string) => {
          count++;
          return `${p1}${Math.round(Number(spd) * rawVal)}${p2}${Math.round(Number(acc) * rawVal)}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Scaled ${count} mech speed & accel values by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "attackMult" && typeof rawVal === "number" && rawVal !== 1) {
      let count = 0;
      out = out.replace(
        /(attackMult:\s*)(\d+(?:\.\d+)?)/g,
        (_, prefix: string, num: string) => {
          count++;
          return `${prefix}${round3(Number(num) * rawVal)}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Scaled ${count} mech attackMult values by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "rateMult" && typeof rawVal === "number" && rawVal !== 1) {
      let count = 0;
      out = out.replace(
        /(rateMult:\s*)(\d+(?:\.\d+)?)/g,
        (_, prefix: string, num: string) => {
          count++;
          return `${prefix}${round3(Number(num) * rawVal)}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Scaled ${count} mech rateMult values by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "maxHpOffset" && typeof rawVal === "number" && rawVal !== 0) {
      let count = 0;
      out = out.replace(
        /(maxHp:\s*)(\d+)/g,
        (_, prefix: string, num: string) => {
          count++;
          return `${prefix}${Math.max(1, Math.round(Number(num) + rawVal))}`;
        },
      );
      if (count > 0) {
        appliedChanges.push(
          `Adjusted ${count} mech maxHp values by ${rawVal >= 0 ? "+" : ""}${rawVal} in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "hitstopMult" && typeof rawVal === "number" && rawVal !== 1) {
      let changed = false;
      const hitstopRe =
        /(triggerHitstop\(frames = 2\)\s*\{\s*\n\s*this\.hitstop = Math\.max\(this\.hitstop,\s*\(frames(?:\s*\*\s*(\d+(?:\.\d+)?))?\)\s*\/\s*60\);)/;
      if (hitstopRe.test(out)) {
        out = out.replace(hitstopRe, (_, _full: string, cur?: string) => {
          const next = round2((cur ? Number(cur) : 1.0) * rawVal);
          return `triggerHitstop(frames = 2) {\n    this.hitstop = Math.max(this.hitstop, (frames * ${next}) / 60);`;
        });
        changed = true;
      }
      const shakeRe =
        /(addShake\(mag, dx = 0, dy = 0\)\s*\{\s*\n\s*const scaled = mag(?:\s*\*\s*(\d+(?:\.\d+)?))?;)/;
      if (shakeRe.test(out)) {
        out = out.replace(shakeRe, (_, _full: string, cur?: string) => {
          const next = round2((cur ? Number(cur) : 1.0) * rawVal);
          return `addShake(mag, dx = 0, dy = 0) {\n    const scaled = mag * ${next};`;
        });
        changed = true;
      }
      if (changed) {
        appliedChanges.push(
          `Scaled triggerHitstop and addShake multipliers by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "bulletSpeedMult" && typeof rawVal === "number" && rawVal !== 1) {
      const bulletRe =
        /(spawnEnemyBullet\(x, y, vx, vy, style = 'cyan', radius = 3\.5\)\s*\{\s*\n\s*this\.enemyBullets\.push\(\{\s*\n\s*x,\s*\n\s*y,\s*\n\s*)vx,(\s*\n\s*)vy,/;
      if (bulletRe.test(out)) {
        out = out.replace(
          bulletRe,
          `$1vx: vx * ${round3(rawVal)},$2vy: vy * ${round3(rawVal)},`,
        );
        appliedChanges.push(
          `Scaled enemy bullet velocity (vx, vy) by ${rawVal}x in spawnEnemyBullet`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "redZoneScoreMult" && typeof rawVal === "number" && rawVal !== 2) {
      const rzRe =
        /(const redMult = this\.player\.isRedZone\(\) \? )(\d+(?:\.\d+)?)( : 1;)/;
      if (rzRe.test(out)) {
        out = out.replace(rzRe, `$1${round2(rawVal)}$3`);
        appliedChanges.push(
          `Updated Red Zone score multiplier to ${round2(rawVal)}x in addScore`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "heatGainMult" && typeof rawVal === "number" && rawVal !== 1) {
      const heatRe = /(addHeat\(amount\)\s*\{\s*\n)/;
      if (heatRe.test(out)) {
        out = out.replace(
          heatRe,
          `$1    amount = amount * ${round3(rawVal)};\n`,
        );
        appliedChanges.push(
          `Scaled player.addHeat(amount) by ${rawVal}x in src/entities.js`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    if (key === "enemyFireRateMult" && typeof rawVal === "number" && rawVal !== 1) {
      const fireRe = /(for \(let i = this\.enemies\.length - 1; i >= 0; i--\) \{\s*\n\s*const e = this\.enemies\[i\];)/;
      if (fireRe.test(out)) {
        out = out.replace(
          fireRe,
          `$1\n      if (e && typeof e.fireCd === 'number' && e.fireCd > 0) e.fireCd += dt * ${(1 - rawVal).toFixed(3)};`,
        );
        appliedChanges.push(
          `Scaled enemy firing cadence by ${rawVal}x in GameWorld.update`,
        );
      } else {
        unbakedOverrides.push(`${key}=${rawVal}`);
      }
      continue;
    }

    unbakedOverrides.push(`${key}=${JSON.stringify(rawVal)}`);
  }

  return { updatedSource: out, appliedChanges, unbakedOverrides };
}

/**
 * Exports a standalone, clean copy of the target game under
 * `<dataDir>/exports/<experimentId>/` with the experiment's changes baked
 * directly into source files, plus a ready-to-apply `git diff` `.patch` file.
 *
 * Production safety guarantee: NEVER modifies the original game repository.
 */
export async function exportExperimentCopy(input: {
  dataDir: string;
  descriptor: GameDescriptor;
  record: ExperimentRecord;
}): Promise<ExportedBuildResult> {
  if (input.descriptor.source.type !== "local") {
    throw new Error(
      `Exporting a standalone copy requires a local source repository (configured in .fun-engine.json).`,
    );
  }

  const sourcePath = path.resolve(input.descriptor.source.path);
  await stat(sourcePath);

  const exportsRoot = path.resolve(input.dataDir, "exports");
  await mkdir(exportsRoot, { recursive: true });

  const safeId = input.record.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const exportDir = path.join(exportsRoot, safeId);
  const patchPath = path.join(exportsRoot, `${safeId}.patch`);
  await rm(exportDir, { recursive: true, force: true });

  // Clone into a completely independent standalone copy (never touches production repo)
  let sourceCommit: string | undefined;
  let isGit = false;
  try {
    await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: sourcePath,
    });
    isGit = true;
  } catch {
    isGit = false;
  }

  if (isGit) {
    await execFileAsync("git", ["clone", "--no-hardlinks", sourcePath, exportDir]);
    const pinnedRef =
      input.record.testConditions?.baselineCommit ??
      input.record.baselineVersion;
    if (
      pinnedRef &&
      pinnedRef !== "unversioned" &&
      pinnedRef !== "unknown"
    ) {
      try {
        await execFileAsync("git", ["checkout", "--detach", pinnedRef], {
          cwd: exportDir,
        });
      } catch {
        // Stay on cloned HEAD if pinned commit is not present
      }
    }
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: exportDir,
    });
    sourceCommit = stdout.trim() || undefined;
  } else {
    await cp(sourcePath, exportDir, {
      recursive: true,
      filter: (src) => path.basename(src) !== "node_modules",
    });
  }

  // Bake overrides cleanly into OVERHEAT's src/entities.js (if present)
  let appliedChanges: string[] = [];
  let unbakedOverrides: string[] = [];
  const entitiesPath = path.join(exportDir, "src", "entities.js");
  try {
    const originalSrc = await readFile(entitiesPath, "utf8");
    const baked = bakeOverheatEntitiesSource(
      originalSrc,
      input.record.parameterOverrides,
    );
    appliedChanges = baked.appliedChanges;
    unbakedOverrides = baked.unbakedOverrides;
    if (baked.updatedSource !== originalSrc) {
      await writeFile(entitiesPath, baked.updatedSource, "utf8");
    }
  } catch {
    unbakedOverrides = Object.entries(input.record.parameterOverrides).map(
      ([k, v]) => `${k}=${JSON.stringify(v)}`,
    );
  }

  // Generate a clean git diff .patch file (without untracked Fun Engine notes)
  let patchContent = "";
  if (isGit) {
    const { stdout } = await execFileAsync("git", ["diff"], { cwd: exportDir });
    patchContent = stdout;
  }
  await writeFile(patchPath, patchContent, "utf8");

  const title = input.record.hypothesis?.title ?? input.record.id;
  const applyCommand = `cd "${sourcePath}" && git apply "${patchPath}"`;

  return {
    experimentId: input.record.id,
    gameId: input.record.gameId,
    title,
    sourceCommit,
    exportDir,
    patchPath,
    patchContent,
    appliedChanges,
    unbakedOverrides,
    applyCommand,
    exportedAt: new Date().toISOString(),
  };
}
