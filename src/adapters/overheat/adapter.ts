import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, readFile, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { GameAdapter } from "../../core/interfaces.js";
import type {
  GameDescriptor,
  GameSessionTarget,
  GameSource,
  IsolatedWorkspace,
  ParameterOverrides,
  PlayerPersona,
  PlaytestOutcome,
  PlaytestRun,
  TelemetryEvent,
} from "../../core/types.js";
import type { HumanLikeController } from "../../players/human-model.js";
import type {
  BehavioralRunMetrics,
  VisibleEntity,
  VisibleObservation,
} from "../../players/types.js";
import { buildOverheatBridgeSource } from "./bridge.js";
import { createOverheatDescriptor, OVERHEAT_DEFAULT_URL } from "./config.js";

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("Could not allocate free port")));
      }
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // keep polling until server starts
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for OVERHEAT dev server at ${url}`);
}

/**
 * GameAdapter for OVERHEAT // Scrapyard Express.
 *
 * - Never touches the original repository.
 * - Inside isolated workspaces, injects `src/fun-engine-bridge.js` for rich
 *   telemetry & parameter overrides and serves the build via Vite on an
 *   ephemeral localhost port when `options.serve` is enabled.
 * - Also provides a deterministic offline simulator (`simulateRun`) for fast
 *   unit tests without a browser.
 */
export class OverheatAdapter implements GameAdapter {
  readonly descriptor: GameDescriptor;

  constructor(source?: GameSource) {
    this.descriptor = createOverheatDescriptor(source);
  }

  validateOverrides(overrides: ParameterOverrides): ParameterOverrides {
    const paramMap = new Map(
      this.descriptor.tunableParameters.map((p) => [p.key, p]),
    );
    const sanitized: ParameterOverrides = {};

    for (const [key, rawValue] of Object.entries(overrides)) {
      const def = paramMap.get(key);
      if (!def) {
        throw new Error(
          `Unknown OVERHEAT parameter "${key}". Allowed: ${[...paramMap.keys()].join(", ")}`,
        );
      }

      if (def.type === "number") {
        if (typeof rawValue !== "number" || Number.isNaN(rawValue)) {
          throw new Error(`Parameter "${key}" must be a number.`);
        }
        if (def.min !== undefined && rawValue < def.min) {
          throw new Error(
            `Parameter "${key}" (${rawValue}) is below min (${def.min}).`,
          );
        }
        if (def.max !== undefined && rawValue > def.max) {
          throw new Error(
            `Parameter "${key}" (${rawValue}) exceeds max (${def.max}).`,
          );
        }
        sanitized[key] = rawValue;
      } else if (def.type === "boolean") {
        if (typeof rawValue !== "boolean") {
          throw new Error(`Parameter "${key}" must be a boolean.`);
        }
        sanitized[key] = rawValue;
      } else if (def.type === "enum") {
        if (
          typeof rawValue !== "string" ||
          (def.options && !def.options.includes(rawValue))
        ) {
          throw new Error(
            `Parameter "${key}" must be one of: ${def.options?.join(", ")}`,
          );
        }
        sanitized[key] = rawValue;
      }
    }

    return sanitized;
  }

  private async instrumentIsolatedWorkspace(
    workspace: IsolatedWorkspace,
    overrides: ParameterOverrides = {},
  ): Promise<boolean> {
    const mainJsPath = path.join(workspace.rootPath, "src", "main.js");
    try {
      await access(mainJsPath);
    } catch {
      return false; // Not a full source checkout (e.g., virtual-overlay)
    }

    // Write the telemetry bridge ONLY into the isolated workspace, baking in
    // the experiment's default overrides so human browser sessions opened via
    // playable dashboard links automatically receive the experimental config!
    const bridgePath = path.join(
      workspace.rootPath,
      "src",
      "fun-engine-bridge.js",
    );
    const bakedOverridesHeader = `if (!window.__FUN_ENGINE_OVERRIDES__) { window.__FUN_ENGINE_OVERRIDES__ = ${JSON.stringify(overrides)}; }\n`;
    await writeFile(
      bridgePath,
      bakedOverridesHeader + buildOverheatBridgeSource(),
      "utf8",
    );

    let mainSrc = await readFile(mainJsPath, "utf8");
    if (!mainSrc.includes("./fun-engine-bridge.js")) {
      mainSrc =
        `import { applyFunEngineOverrides, attachFunEngineAudio, attachFunEngineWorld, recordFunEngineFrame } from './fun-engine-bridge.js';\n` +
        mainSrc;

      mainSrc = mainSrc.replace(
        "import { audio } from './audio.js';",
        "import { audio } from './audio.js';\nattachFunEngineAudio(audio);",
      );

      mainSrc = mainSrc.replace(
        /world = new GameWorld\(sprites, getSelectedMech\(\)(,\s*stageNum)?\);/,
        "world = new GameWorld(sprites, applyFunEngineOverrides(getSelectedMech())$1);\n  attachFunEngineWorld(world);",
      );

      mainSrc = mainSrc.replace(
        "world.update(dt, input);",
        "world.update(dt, input);\n      recordFunEngineFrame(gameState, world, stage);",
      );

      mainSrc = mainSrc.replace(
        "ui.setScreen('TITLE');",
        "ui.setScreen('TITLE');\n    recordFunEngineFrame(gameState, world, stage);",
      );

      await writeFile(mainJsPath, mainSrc, "utf8");
    }

    // Ensure node_modules is available in the isolated worktree via read-only symlink
    const worktreeNodeModules = path.join(workspace.rootPath, "node_modules");
    const hasNodeModules = await access(worktreeNodeModules)
      .then(() => true)
      .catch(() => false);

    if (!hasNodeModules && workspace.strategy === "git-worktree") {
      const sourceNodeModules = path.join(
        workspace.sourcePathOrUrl,
        "node_modules",
      );
      const sourceHasNodeModules = await access(sourceNodeModules)
        .then(() => true)
        .catch(() => false);
      if (sourceHasNodeModules) {
        await symlink(sourceNodeModules, worktreeNodeModules, "dir");
      }
    }

    return true;
  }

  private async startIsolatedViteServer(
    workspace: IsolatedWorkspace,
  ): Promise<{ url: string; stop: () => Promise<void> }> {
    const port = await getFreePort();
    const viteBin = path.join(
      workspace.rootPath,
      "node_modules",
      "vite",
      "bin",
      "vite.js",
    );

    const child: ChildProcess = spawn(
      process.execPath,
      [viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
      {
        cwd: workspace.rootPath,
        stdio: "ignore",
      },
    );

    const url = `http://127.0.0.1:${port}/`;
    try {
      await waitForHttpReady(url, 15_000);
    } catch (err) {
      child.kill("SIGTERM");
      throw err;
    }

    return {
      url,
      stop: async () => {
        if (!child.killed) {
          child.kill("SIGTERM");
          await new Promise((r) => setTimeout(r, 150));
          if (!child.killed) child.kill("SIGKILL");
        }
      },
    };
  }

  async prepareSession(
    experimentId: string,
    workspace: IsolatedWorkspace | undefined,
    overrides: ParameterOverrides,
    options?: { serve?: boolean },
  ): Promise<GameSessionTarget> {
    const sanitized = this.validateOverrides(overrides);
    let launchUrl =
      this.descriptor.source.type === "url"
        ? this.descriptor.source.url
        : OVERHEAT_DEFAULT_URL;
    let stopServer: (() => Promise<void>) | undefined;

    if (workspace) {
      const configPath = path.join(
        workspace.rootPath,
        "fun-engine.overrides.json",
      );
      await writeFile(
        configPath,
        JSON.stringify(
          {
            experimentId,
            gameId: this.descriptor.id,
            overrides: sanitized,
            generatedAt: new Date().toISOString(),
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );

      const hasSource = await this.instrumentIsolatedWorkspace(
        workspace,
        sanitized,
      );
      if (hasSource && options?.serve) {
        const srv = await this.startIsolatedViteServer(workspace);
        launchUrl = srv.url;
        stopServer = srv.stop;
      }
    }

    return {
      experimentId,
      gameId: this.descriptor.id,
      workspace,
      launchUrl,
      parameterOverrides: sanitized,
      cleanup: async () => {
        if (stopServer) {
          await stopServer();
        }
      },
    };
  }

  /**
   * Fast deterministic offline simulator aligned with OVERHEAT's chase-the-heat
   * Red Zone + Overheat Special loop (for unit tests without a browser).
   */
  async simulateRun(
    target: GameSessionTarget,
    persona: PlayerPersona,
    seed: number,
  ): Promise<PlaytestRun> {
    const rand = createPrng(seed);
    const startedAt = new Date().toISOString();

    const heatGainMult = Number(target.parameterOverrides.heatGainMult ?? 1.0);
    const attackMult = Number(target.parameterOverrides.attackMult ?? 1.0);
    const rateMult = Number(target.parameterOverrides.rateMult ?? 1.0);
    const speedMult = Number(target.parameterOverrides.speedMult ?? 1.0);
    const lockoutMult = Number(
      target.parameterOverrides.lockoutDurationMult ?? 1.0,
    );
    const maxHpOffset = Number(target.parameterOverrides.maxHpOffset ?? 0);

    const skillFactor =
      persona.skillLevel === "expert"
        ? 1.35
        : persona.skillLevel === "intermediate"
          ? 1.0
          : 0.65;

    let heat = 0;
    let score = 0;
    let hp = Math.max(1, 5 + maxHpOffset);
    let specialsUsed = 0;
    let grazeCount = 0;
    let redZoneTicks = 0;
    let elapsedMs = 0;
    const events: TelemetryEvent[] = [
      {
        timestampMs: 0,
        type: "run_started",
        payload: { persona: persona.id, seed },
      },
    ];

    const maxTicks = 60;
    const tickMs = 500;
    let outcome: PlaytestOutcome = "completed";

    for (let tick = 1; tick <= maxTicks; tick++) {
      elapsedMs = tick * tickMs;
      const inRedZone = heat >= 80;
      if (inRedZone) redZoneTicks++;

      // Player shoots enemies -> builds Reactor Heat
      const hits = rand() < 0.55 * rateMult * skillFactor;
      if (hits) {
        heat = Math.min(100, heat + (10 + rand() * 8) * heatGainMult);
        const mult = inRedZone ? 2 : 1;
        score += Math.round(150 * attackMult * mult * skillFactor);
        events.push({
          timestampMs: elapsedMs,
          type: "enemy_killed",
          payload: { score, heat: Math.round(heat), isRedZone: inRedZone },
        });
      }

      // Overheat Special when 100% locked
      if (heat >= 100 && rand() < 0.5 + persona.riskTolerance * 0.4) {
        specialsUsed++;
        heat = 0;
        score += Math.round(600 * skillFactor);
        events.push({
          timestampMs: elapsedMs,
          type: "overheat_special_triggered",
          payload: { specialsUsed, lockoutMult },
        });
      }

      // Incoming enemy bullets -> dodge, graze (-8% heat), or take damage
      if (rand() < 0.25) {
        const dodgeProb = Math.min(
          0.94,
          0.5 + (skillFactor - 0.8) * 0.35 + (speedMult - 1) * 0.2,
        );
        if (rand() < dodgeProb) {
          if (rand() < 0.35 + persona.riskTolerance * 0.25) {
            grazeCount++;
            if (heat < 100) heat = Math.max(0, heat - 8);
            score += 75;
            events.push({
              timestampMs: elapsedMs,
              type: "graze",
              payload: { grazeCount, heat: Math.round(heat) },
            });
          }
        } else {
          hp--;
          events.push({
            timestampMs: elapsedMs,
            type: "damage_taken",
            payload: { hp },
          });
        }
      }

      if (hp <= 0) {
        outcome = "failed";
        events.push({
          timestampMs: elapsedMs,
          type: "player_death",
          payload: { score, specialsUsed, grazeCount },
        });
        break;
      }
    }

    if (outcome === "completed") {
      events.push({
        timestampMs: elapsedMs,
        type: "stage_clear",
        payload: { score, specialsUsed, grazeCount },
      });
    }

    const tensionIndex = Math.min(
      1,
      Number(((redZoneTicks + grazeCount * 1.5) / maxTicks).toFixed(3)),
    );

    return {
      id: `run-${randomUUID().slice(0, 8)}`,
      experimentId: target.experimentId,
      gameId: this.descriptor.id,
      personaId: persona.id,
      seed,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs: elapsedMs,
      outcome,
      score,
      events,
      rawMetrics: {
        specialsUsed,
        grazeCount,
        redZoneTicks,
        remainingHp: hp,
        tensionIndex,
      },
    };
  }

  /**
   * High-volume 2D visible-observation simulation of OVERHEAT driven by the
   * game-agnostic HumanLikeController (zero hidden state passed to controller).
   */
  async simulateWithController(
    controller: HumanLikeController,
    target: GameSessionTarget,
    seed: number,
  ): Promise<{ run: PlaytestRun; behavior: BehavioralRunMetrics }> {
    const rand = createPrng(seed);
    const startedAt = new Date().toISOString();

    const W = 480;
    const H = 270;
    const DECK_Y = 216;
    const dt = 0.1; // 10 Hz deterministic simulation
    const maxTicks = 1600; // Full 5-phase Stage 1 arc (~160s: Drop -> Gauntlet -> KILN-04 -> Bridge -> Leviathan)

    const mechId = String(target.parameterOverrides.mechId ?? "vanguard");
    const mechBase =
      mechId === "razorwing"
        ? { hp: 3, speed: 226, attack: 1.25, rate: 1.32, shoulderCd: 1.95, lockout: 0.35 }
        : mechId === "juggernaut"
          ? { hp: 7, speed: 122, attack: 1.28, rate: 0.85, shoulderCd: 2.35, lockout: 1.25 }
          : { hp: 5, speed: 172, attack: 1.0, rate: 1.0, shoulderCd: 2.35, lockout: 1.35 };

    const gameMode = String(target.parameterOverrides.gameMode ?? "standard");
    const enemyBehaviorMod = String(
      target.parameterOverrides.enemyBehaviorMod ?? "standard",
    );
    const controlSchemeMod = String(
      target.parameterOverrides.controlSchemeMod ?? "standard",
    );

    const speedMult =
      Number(target.parameterOverrides.speedMult ?? 1.0) *
      (controlSchemeMod === "snap_dodge_boost" ? 1.16 : 1.0);
    const attackMult =
      Number(target.parameterOverrides.attackMult ?? 1.0) *
      mechBase.attack *
      (gameMode === "glass_cannon" ? 1.38 : 1.0);
    const rateMult =
      Number(target.parameterOverrides.rateMult ?? 1.0) *
      mechBase.rate *
      (controlSchemeMod === "twin_pulse_focus" ? 1.14 : 1.0);
    const heatGainMult =
      Number(target.parameterOverrides.heatGainMult ?? 1.0) *
      (gameMode === "overdrive_blitz" ? 1.35 : 1.0);
    const shoulderCdMult = Number(
      target.parameterOverrides.shoulderCdMult ?? 1.0,
    );
    const lockoutMult =
      Number(target.parameterOverrides.lockoutDurationMult ?? 1.0) *
      (gameMode === "overdrive_blitz" ? 0.72 : 1.0);
    const stageNum = Math.max(
      1,
      Math.min(3, Math.round(Number(target.parameterOverrides.stageNum ?? 1))),
    );
    const stageFireScale = stageNum === 3 ? 1.28 : stageNum === 2 ? 1.15 : 1.0;
    const stageSpeedScale = stageNum === 3 ? 1.14 : stageNum === 2 ? 1.07 : 1.0;
    const stageSpawnScale = stageNum === 3 ? 0.84 : stageNum === 2 ? 0.92 : 1.0;

    const enemyFireRateMult =
      Number(target.parameterOverrides.enemyFireRateMult ?? 1.0) *
      stageFireScale *
      (enemyBehaviorMod === "telegraphed_burst"
        ? 0.82
        : enemyBehaviorMod === "flanking_pressure"
          ? 1.15
          : 1.0);
    const bulletSpeedMult =
      Number(target.parameterOverrides.bulletSpeedMult ?? 1.0) *
      stageSpeedScale *
      (gameMode === "bullet_time_vent"
        ? 0.88
        : enemyBehaviorMod === "telegraphed_burst"
          ? 1.08
          : 1.0);
    const spawnIntervalMult =
      Number(target.parameterOverrides.spawnIntervalMult ?? 1.0) *
      stageSpawnScale *
      (enemyBehaviorMod === "kamikaze_swarm" ? 0.82 : 1.0);
    const grazeHeatVentMult =
      Number(target.parameterOverrides.grazeHeatVentMult ?? 1.0) *
      (gameMode === "graze_vampire" ? 1.75 : 1.0);
    const pickupFrequencyMult =
      Number(target.parameterOverrides.pickupFrequencyMult ?? 1.0) *
      (gameMode === "graze_vampire" ? 1.25 : 1.0);
    const redZoneScoreMult =
      Number(target.parameterOverrides.redZoneScoreMult ?? 2.0) *
      (gameMode === "overdrive_blitz" ? 1.2 : 1.0);
    const maxHpOffset =
      Number(target.parameterOverrides.maxHpOffset ?? 0) +
      (gameMode === "glass_cannon" ? -2 : 0);

    const maxHp = Math.max(1, mechBase.hp + maxHpOffset);
    let hp = maxHp;
    let px = 76;
    let py = 140;
    let invuln = 1.2;
    let heat = 0;
    let lockout = 0;
    let shoulderCd = 0;
    let score = 0;
    let chain = 1;
    let hitsTaken = 0;
    let grazes = 0;
    let secondaryUses = 0;
    let specialUses = 0;
    let primaryTicks = 0;
    let xSum = 0;
    const visitedCells = new Set<string>();

    interface SimEnemy {
      id: string;
      type: string;
      x: number;
      y: number;
      vy: number;
      hp: number;
      fireCd: number;
      points: number;
      isBoss?: boolean;
      radius?: number;
      targetX?: number;
    }
    interface SimBullet {
      id: string;
      x: number;
      y: number;
      vx: number;
      vy: number;
      grazed: boolean;
    }
    interface SimPickup {
      id: string;
      x: number;
      y: number;
      kind: "health" | "power";
    }

    const enemies: SimEnemy[] = [];
    const bullets: SimBullet[] = [];
    const pickups: SimPickup[] = [];
    const events: TelemetryEvent[] = [
      {
        timestampMs: 0,
        type: "run_started",
        payload: {
          profile: controller.profile.id,
          attempt: controller.learningState.attemptsCompleted + 1,
          seed,
        },
      },
    ];

    let nextId = 1;
    let elapsedTicks = 0;
    let outcome: PlaytestOutcome = "completed";
    let midBossSpawned = false;
    let finalBossSpawned = false;
    let stageCleared = false;

    for (let tick = 1; tick <= maxTicks; tick++) {
      elapsedTicks = tick;
      const tMs = tick * 100;
      const stageTime = tick * dt;
      const currentPhase =
        stageTime < 25
          ? 1
          : stageTime < 55
            ? 2
            : stageTime < 85
              ? 3
              : stageTime < 115
                ? 4
                : 5;

      if (invuln > 0) invuln = Math.max(0, invuln - dt);
      if (lockout > 0) lockout = Math.max(0, lockout - dt);
      if (shoulderCd > 0) shoulderCd = Math.max(0, shoulderCd - dt);

      const activeBoss = enemies.find((e) => e.isBoss && e.hp > 0);

      // Phase 3: Spawn KILN-04 Mid-Boss
      if (currentPhase === 3 && !midBossSpawned) {
        midBossSpawned = true;
        enemies.push({
          id: `boss-kiln-${nextId++}`,
          type: "Kiln04MidBoss",
          x: W - 12,
          y: 118,
          vy: 42,
          hp: 900,
          fireCd: 1.0,
          points: 5000,
          isBoss: true,
          radius: 20,
          targetX: 375,
        });
      }

      // Phase 5: Spawn Ironclad Leviathan Final Boss
      if (currentPhase === 5 && !finalBossSpawned) {
        finalBossSpawned = true;
        enemies.push({
          id: `boss-leviathan-${nextId++}`,
          type: "IroncladLeviathan",
          x: W - 12,
          y: 112,
          vy: 36,
          hp: 1650,
          fireCd: 1.0,
          points: 15000,
          isBoss: true,
          radius: 26,
          targetX: 385,
        });
      }

      // Deterministic wave spawning across non-boss phases (light escort during boss fights)
      const baseSpawnMod = activeBoss
        ? 36
        : currentPhase >= 4
          ? 8
          : currentPhase >= 2
            ? 11
            : 14;
      const spawnMod = Math.max(5, Math.round(baseSpawnMod * spawnIntervalMult));
      if (tick % spawnMod === 4) {
        const isSwooper = stageTime > 8 && rand() < 0.45;
        const isTurret = !activeBoss && stageTime > 18 && rand() < (currentPhase >= 4 ? 0.5 : 0.4);
        const type = isTurret
          ? "RailTurret"
          : isSwooper
            ? "SwooperDrone"
            : "ScoutDrone";
        const count = activeBoss ? 1 : isTurret ? 1 : 2 + Math.floor(rand() * 2);
        for (let k = 0; k < count; k++) {
          enemies.push({
            id: `e-${nextId++}`,
            type,
            x: W - 10 + k * 24,
            y: isTurret ? DECK_Y - 14 : 42 + rand() * 145,
            vy: isSwooper ? (rand() < 0.5 ? 52 : -52) : 0,
            hp: isTurret ? 65 : isSwooper ? 30 : 22,
            fireCd: 0.45 + rand() * 0.7,
            points: isTurret ? 400 : isSwooper ? 200 : 150,
          });
        }
      }
      const pickupMod = Math.max(40, Math.round(90 / pickupFrequencyMult));
      if (tick % pickupMod === 45 % pickupMod) {
        pickups.push({
          id: `p-${nextId++}`,
          x: W - 15,
          y: 60 + rand() * 110,
          kind: hp < maxHp ? "health" : "power",
        });
      }

      // Build STRICTLY VISIBLE observation (no hidden HP or off-screen objects)
      const visibleEntities: VisibleEntity[] = [];
      for (const e of enemies) {
        if (e.x >= 0 && e.x <= W && e.y >= 0 && e.y <= H) {
          visibleEntities.push({
            id: e.id,
            kind: "enemy",
            visualType: e.type,
            x: Math.round(e.x),
            y: Math.round(e.y),
            radius: e.radius ?? 10,
          });
        }
      }
      for (const b of bullets) {
        if (b.x >= 0 && b.x <= W && b.y >= 0 && b.y <= H) {
          visibleEntities.push({
            id: b.id,
            kind: "bullet",
            visualType: "plasma",
            x: Math.round(b.x),
            y: Math.round(b.y),
            vx: Math.round(b.vx),
            vy: Math.round(b.vy),
            radius: 4,
          });
        }
      }
      for (const pk of pickups) {
        if (pk.x >= 0 && pk.x <= W && pk.y >= 0 && pk.y <= H) {
          visibleEntities.push({
            id: pk.id,
            kind: "pickup",
            visualType: pk.kind,
            x: Math.round(pk.x),
            y: Math.round(pk.y),
            radius: 10,
          });
        }
      }

      const isRedZone = heat >= 80 && lockout <= 0;
      const specialReady = heat >= 100 && lockout <= 0;

      const obs: VisibleObservation = {
        timestampMs: tMs,
        screenWidth: W,
        screenHeight: H,
        player: {
          x: Math.round(px),
          y: Math.round(py),
          hp,
          maxHp,
          resource: Number(heat.toFixed(1)),
          resourceHighZone: isRedZone,
          specialReady,
          secondaryReady: shoulderCd <= 0,
        },
        hud: {
          score,
          phase: currentPhase,
          stageTimeSec: Number(stageTime.toFixed(1)),
        },
        visibleEntities,
        isTerminal: false,
      };

      const intent = controller.decide(obs);

      // Apply movement (using selected mech's base speed)
      const spd = mechBase.speed * speedMult;
      px = Math.max(18, Math.min(W - 24, px + intent.moveX * spd * dt));
      py = Math.max(24, Math.min(DECK_Y - 12, py + intent.moveY * spd * dt));
      xSum += px;
      visitedCells.add(
        `${Math.floor((px / W) * 8)}:${Math.floor((py / H) * 5)}`,
      );

      // Primary fire
      if (intent.primaryAction && lockout <= 0) {
        primaryTicks++;
        const dmg =
          12 * attackMult * rateMult * (isRedZone ? 1.35 : 1.0);
        // Hit closest visible enemy aligned vertically ahead of player (tighter alignment rewards accuracy)
        let hitEnemy: SimEnemy | undefined;
        let bestX = Infinity;
        for (const e of enemies) {
          const hitHalfH = e.isBoss ? (e.radius ?? 22) + 8 : 15;
          if (e.x > px && e.x < W && Math.abs(e.y - py) < hitHalfH && e.x < bestX) {
            bestX = e.x;
            hitEnemy = e;
          }
        }
        if (hitEnemy) {
          hitEnemy.hp -= dmg;
          heat = Math.min(100, heat + 6 * heatGainMult);
          if (hitEnemy.hp <= 0) {
            const mult = chain * (isRedZone ? redZoneScoreMult : 1);
            score += Math.round(hitEnemy.points * mult);
            chain = Math.min(8, chain + 1);
            heat = Math.min(100, heat + 6 * heatGainMult);
            events.push({
              timestampMs: tMs,
              type: "enemy_killed",
              payload: { score, enemyType: hitEnemy.type, isRedZone },
            });
          }
        }
      } else if (heat < 100) {
        heat = Math.max(0, heat - 5 * dt);
      }

      // Shoulder weapon
      if (intent.secondaryAction && shoulderCd <= 0 && lockout <= 0) {
        secondaryUses++;
        shoulderCd = mechBase.shoulderCd * shoulderCdMult;
        events.push({
          timestampMs: tMs,
          type: "weapon_shoulder",
          payload: { secondaryUses },
        });
        // Homing missiles hit up to 2 visible enemies
        let hits = 0;
        for (const e of enemies) {
          if (e.hp > 0 && e.x > 0 && e.x < W && hits < 2) {
            e.hp -= 35 * attackMult;
            heat = Math.min(100, heat + 9 * heatGainMult);
            hits++;
            if (e.hp <= 0) {
              score += e.points * chain * (isRedZone ? 2 : 1);
              chain = Math.min(8, chain + 1);
            }
          }
        }
      }

      // Overheat Special
      if (intent.specialAction && specialReady) {
        specialUses++;
        heat = 0;
        lockout = mechBase.lockout * lockoutMult;
        const cancelled = bullets.length;
        bullets.length = 0;
        score += cancelled * 50 * chain + 500;
        for (const e of enemies) {
          if (e.x > 0 && e.x < W) {
            e.hp -= 55 * attackMult;
            if (e.hp <= 0) score += e.points * 2;
          }
        }
        events.push({
          timestampMs: tMs,
          type: "overheat_special_triggered",
          payload: { specialUses, cancelledBullets: cancelled },
        });
      }

      // Update enemies & spawn bullets
      for (let i = enemies.length - 1; i >= 0; i--) {
        const e = enemies[i]!;
        if (e.hp <= 0) {
          if (e.type === "IroncladLeviathan") {
            stageCleared = true;
            score += 25000;
            events.push({
              timestampMs: tMs,
              type: "stage_clear",
              payload: { score, stageTime },
            });
          }
          enemies.splice(i, 1);
          continue;
        }
        if (e.isBoss && e.targetX !== undefined) {
          if (e.x > e.targetX) {
            e.x = Math.max(e.targetX, e.x - 56 * dt);
          }
        } else {
          e.x -= (e.type === "SwooperDrone" ? 110 : 72) * dt;
        }
        e.y = Math.max(32, Math.min(DECK_Y - 22, e.y + e.vy * dt));
        if (e.y <= 34 || e.y >= DECK_Y - 24) e.vy = -e.vy;
        e.fireCd -= dt * enemyFireRateMult;
        if (e.fireCd <= 0 && e.x > px + 18 && e.x < W - 10) {
          const ang = Math.atan2(py - e.y, px - e.x);
          const bSpd = (e.isBoss ? 156 : 148) * bulletSpeedMult;
          if (e.type === "IroncladLeviathan") {
            e.fireCd = 0.85;
            const spread = [-0.48, -0.32, -0.16, 0, 0.16, 0.32, 0.48];
            for (const off of spread) {
              bullets.push({
                id: `b-${nextId++}`,
                x: e.x - 14,
                y: e.y,
                vx: Math.cos(ang + off) * bSpd,
                vy: Math.sin(ang + off) * bSpd,
                grazed: false,
              });
            }
          } else if (e.type === "Kiln04MidBoss") {
            e.fireCd = 0.9;
            const spread = [-0.36, -0.18, 0, 0.18, 0.36];
            for (const off of spread) {
              bullets.push({
                id: `b-${nextId++}`,
                x: e.x - 12,
                y: e.y,
                vx: Math.cos(ang + off) * bSpd,
                vy: Math.sin(ang + off) * bSpd,
                grazed: false,
              });
            }
          } else {
            e.fireCd = e.type === "RailTurret" ? 0.95 : 1.2;
            bullets.push({
              id: `b-${nextId++}`,
              x: e.x - 6,
              y: e.y,
              vx: Math.cos(ang) * bSpd,
              vy: Math.sin(ang) * bSpd,
              grazed: false,
            });
            if (e.type === "RailTurret") {
              bullets.push({
                id: `b-${nextId++}`,
                x: e.x - 6,
                y: e.y,
                vx: Math.cos(ang + 0.22) * bSpd,
                vy: Math.sin(ang + 0.22) * bSpd,
                grazed: false,
              });
              bullets.push({
                id: `b-${nextId++}`,
                x: e.x - 6,
                y: e.y,
                vx: Math.cos(ang - 0.22) * bSpd,
                vy: Math.sin(ang - 0.22) * bSpd,
                grazed: false,
              });
            }
          }
        }
        if (e.x < -24) enemies.splice(i, 1);
      }

      if (stageCleared) {
        outcome = "completed";
        break;
      }

      // Update bullets, graze & damage
      for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i]!;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        const d = Math.hypot(b.x - px, b.y - py);
        if (d < 10 && invuln <= 0) {
          hp--;
          hitsTaken++;
          chain = 1;
          invuln = 1.0;
          bullets.splice(i, 1);
          events.push({
            timestampMs: tMs,
            type: "damage_taken",
            payload: { hp, hitsTaken },
          });
          continue;
        } else if (d < 22 && !b.grazed) {
          b.grazed = true;
          grazes++;
          if (heat < 100) heat = Math.max(0, heat - 8 * grazeHeatVentMult);
          score += Math.round(75 * grazeHeatVentMult);
          events.push({
            timestampMs: tMs,
            type: "graze",
            payload: { grazes },
          });
        }
        if (b.x < -10 || b.x > W + 10 || b.y < -10 || b.y > H + 10) {
          bullets.splice(i, 1);
        }
      }

      // Update pickups
      for (let i = pickups.length - 1; i >= 0; i--) {
        const pk = pickups[i]!;
        pk.x -= 48 * dt;
        if (Math.hypot(pk.x - px, pk.y - py) < 22) {
          if (pk.kind === "health") hp = Math.min(maxHp, hp + 1);
          else score += 300;
          pickups.splice(i, 1);
          continue;
        }
        if (pk.x < -20) pickups.splice(i, 1);
      }

      if (hp <= 0) {
        outcome = "failed";
        events.push({
          timestampMs: tMs,
          type: "player_death",
          payload: { score, stageTime },
        });
        break;
      }
    }

    const attemptNumber = controller.learningState.attemptsCompleted + 1;
    const avgFamiliarity =
      controller.totalTicks > 0
        ? Number((controller.familiaritySum / controller.totalTicks).toFixed(3))
        : 0;
    const overloadRate =
      controller.totalTicks > 0
        ? Number((controller.overloadTicks / controller.totalTicks).toFixed(3))
        : 0;

    const movementEfficiency = controller.getMovementEfficiency();
    const redZoneRatio = controller.getRedZoneRatio();
    const finalSec = elapsedTicks * dt;
    const phaseReached =
      finalSec < 25 ? 1 : finalSec < 55 ? 2 : finalSec < 85 ? 3 : finalSec < 115 ? 4 : 5;

    controller.finishAttempt();

    const durationMs = elapsedTicks * 100;
    const behavior: BehavioralRunMetrics = {
      attemptNumber,
      seed,
      score,
      survivalSec: Number((elapsedTicks * dt).toFixed(1)),
      phaseReached,
      outcome,
      avgPlayerX: Number((xSum / Math.max(1, elapsedTicks)).toFixed(1)),
      spatialCoverage: visitedCells.size,
      movementEfficiency,
      redZoneRatio,
      primaryActionRate: Number(
        (primaryTicks / Math.max(1, elapsedTicks)).toFixed(3),
      ),
      secondaryUses,
      specialUses,
      hitsTaken,
      grazes,
      overloadRate,
      avgFamiliarity,
    };

    const run: PlaytestRun = {
      id: `run-${randomUUID().slice(0, 8)}`,
      experimentId: target.experimentId,
      gameId: this.descriptor.id,
      personaId: controller.profile.id,
      seed,
      startedAt,
      endedAt: new Date().toISOString(),
      durationMs,
      outcome,
      score,
      events,
      rawMetrics: {
        score,
        survivalSec: behavior.survivalSec,
        phaseReached,
        avgPlayerX: behavior.avgPlayerX,
        spatialCoverage: behavior.spatialCoverage,
        movementEfficiency,
        redZoneRatio,
        secondaryUses,
        specialUses,
        hitsTaken,
        grazes,
        overloadRate,
        avgFamiliarity,
      },
    };

    return { run, behavior };
  }
}
