import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { GameAdapter, Playtester } from "../core/interfaces.js";
import type { HumanLikeController } from "../players/human-model.js";
import type {
  BehavioralRunMetrics,
  VisibleObservation,
} from "../players/types.js";
import type {
  GameSessionTarget,
  PlayerPersona,
  PlaytestOutcome,
  PlaytestRun,
  RecordedInputEvent,
  SessionReplayData,
  TelemetryEvent,
} from "../core/types.js";

export interface PlaywrightPlaytesterOptions {
  headless?: boolean;
  defaultMaxDurationMs?: number;
  artifactsDir?: string;
  recordVideo?: boolean;
  viewport?: { width: number; height: number };
}

interface LiveGameState {
  gameState: string;
  stageTime: number;
  score: number;
  chain?: number;
  maxChain?: number;
  hp: number;
  maxHp: number;
  hitsTaken?: number;
  grazeCount?: number;
  weaponLevel?: number;
  heat: number;
  overheatReady: boolean;
  isRedZone: boolean;
  phase: number;
  sectionName: string;
  enemiesCount: number;
  enemyBulletsCount: number;
  playerX: number;
  playerY: number;
  nearestThreat?: { kind: string; x: number; y: number; dist: number } | null;
  stageClear: boolean;
  gameOver: boolean;
}

interface PlaywrightModule {
  chromium: {
    launch: (opts: { headless: boolean }) => Promise<{
      newContext: (opts: {
        viewport: { width: number; height: number };
        recordVideo?: { dir: string; size: { width: number; height: number } };
      }) => Promise<{
        newPage: () => Promise<{
          addInitScript: (
            fn: (arg: {
              overrides: Record<string, unknown>;
              seed: number;
            }) => void,
            arg: { overrides: Record<string, unknown>; seed: number },
          ) => Promise<void>;
          goto: (
            url: string,
            opts: { waitUntil: string; timeout: number },
          ) => Promise<void>;
          waitForFunction: (
            fn: () => boolean,
            arg?: unknown,
            opts?: { timeout?: number },
          ) => Promise<void>;
          waitForTimeout: (ms: number) => Promise<void>;
          screenshot: (opts: { path: string }) => Promise<void>;
          video: () => { path: () => Promise<string> } | null;
          keyboard: {
            down: (key: string) => Promise<void>;
            up: (key: string) => Promise<void>;
            press: (key: string) => Promise<void>;
          };
          evaluate: <T, A = undefined>(fn: (arg: A) => T, arg?: A) => Promise<T>;
        }>;
        close: () => Promise<void>;
      }>;
      close: () => Promise<void>;
    }>;
  };
}

async function loadPlaywright(): Promise<PlaywrightModule> {
  const modName = "playwright";
  try {
    return (await import(modName)) as unknown as PlaywrightModule;
  } catch {
    throw new Error(
      "Playwright is not installed. Run `npm install playwright && npx playwright install chromium` to enable live browser playtesting and recording.",
    );
  }
}

/**
 * Browser-based Playtester powered by Playwright.
 *
 * Capabilities:
 * - Deterministic seeded Math.random() (Mulberry32) injected before game load.
 * - Full WebM video recording, keyframe screenshots, input logs, and telemetry JSON.
 * - Persona-paced gameplay policy that plays OVERHEAT (Title -> Loadout -> Playing).
 * - Deterministic session replay via `replaySession()`.
 */
export class PlaywrightPlaytester implements Playtester {
  readonly id = "playwright-playtester";
  readonly mode = "browser" as const;

  private readonly headless: boolean;
  private readonly defaultMaxDurationMs: number;
  private readonly artifactsDir: string;
  private readonly recordVideo: boolean;
  private readonly viewport: { width: number; height: number };

  constructor(options: PlaywrightPlaytesterOptions = {}) {
    this.headless = options.headless ?? true;
    this.defaultMaxDurationMs = options.defaultMaxDurationMs ?? 25_000;
    this.artifactsDir = path.resolve(
      options.artifactsDir ?? path.join(".fun-engine", "artifacts"),
    );
    this.recordVideo = options.recordVideo ?? true;
    this.viewport = options.viewport ?? { width: 960, height: 540 };
  }

  private async setupPage(
    pw: PlaywrightModule,
    target: GameSessionTarget,
    seed: number,
    runDir: string,
  ) {
    const browser = await pw.chromium.launch({ headless: this.headless });
    const context = await browser.newContext({
      viewport: this.viewport,
      ...(this.recordVideo
        ? { recordVideo: { dir: runDir, size: this.viewport } }
        : {}),
    });
    const page = await context.newPage();

    // Inject seeded PRNG + overrides + telemetry queue BEFORE the game script runs
    await page.addInitScript(
      ({ overrides, seed: initSeed }) => {
        const w = window as unknown as Record<string, unknown>;
        w.__FUN_ENGINE_OVERRIDES__ = overrides;
        w.__FUN_ENGINE_SEED__ = initSeed;
        w.__FUN_ENGINE_TELEMETRY__ = [];

        // Mulberry32 deterministic PRNG replacing Math.random
        let a = initSeed >>> 0;
        Math.random = function seededRandom() {
          a |= 0;
          a = (a + 0x6d2b79f5) | 0;
          let t = Math.imul(a ^ (a >>> 15), 1 | a);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      },
      { overrides: target.parameterOverrides, seed },
    );

    await page.goto(target.launchUrl!, {
      waitUntil: "networkidle",
      timeout: 25_000,
    });

    // Wait for OVERHEAT's sprites to finish loading
    await page
      .waitForFunction(
        () => {
          const btn = document.getElementById(
            "btn-start",
          ) as HTMLButtonElement | null;
          return btn ? !btn.disabled : true;
        },
        undefined,
        { timeout: 15_000 },
      )
      .catch(() => {
        // Non-OVERHEAT games may not have #btn-start
      });

    return { browser, context, page };
  }

  async runSession(
    adapter: GameAdapter,
    target: GameSessionTarget,
    persona: PlayerPersona,
    options?: { seed?: number; maxDurationMs?: number },
  ): Promise<PlaytestRun> {
    if (!target.launchUrl) {
      throw new Error(
        `PlaywrightPlaytester requires target.launchUrl for game "${adapter.descriptor.id}".`,
      );
    }

    const pw = await loadPlaywright();
    const seed = options?.seed ?? 1337;
    const maxDurationMs = options?.maxDurationMs ?? this.defaultMaxDurationMs;
    const runId = `run-${randomUUID().slice(0, 8)}`;
    const runDir = path.join(this.artifactsDir, target.experimentId, runId);
    await mkdir(runDir, { recursive: true });

    const startedAt = new Date().toISOString();
    const { browser, context, page } = await this.setupPage(
      pw,
      target,
      seed,
      runDir,
    );

    const inputs: RecordedInputEvent[] = [];
    const screenshots: string[] = [];
    const heldKeys = new Set<string>();
    let sessionStartMs = Date.now();

    const pressKey = async (code: string, holdMs = 70) => {
      const atMs = Date.now() - sessionStartMs;
      inputs.push({ atMs, type: "keydown", code });
      await page.keyboard.down(code);
      await page.waitForTimeout(holdMs);
      inputs.push({ atMs: Date.now() - sessionStartMs, type: "keyup", code });
      await page.keyboard.up(code);
    };

    const setKeyHeld = async (code: string, shouldHold: boolean) => {
      const isHeld = heldKeys.has(code);
      if (shouldHold && !isHeld) {
        heldKeys.add(code);
        inputs.push({
          atMs: Date.now() - sessionStartMs,
          type: "keydown",
          code,
        });
        await page.keyboard.down(code);
      } else if (!shouldHold && isHeld) {
        heldKeys.delete(code);
        inputs.push({
          atMs: Date.now() - sessionStartMs,
          type: "keyup",
          code,
        });
        await page.keyboard.up(code);
      }
    };

    try {
      sessionStartMs = Date.now();

      // Navigate TITLE -> LOADOUT -> PLAYING (for OVERHEAT)
      await pressKey("Enter", 60);
      await page.waitForTimeout(250);

      const mechId = String(target.parameterOverrides.mechId ?? "vanguard");
      const mechSteps =
        mechId === "razorwing" ? 1 : mechId === "juggernaut" ? 2 : 0;
      for (let i = 0; i < mechSteps; i++) {
        await pressKey("ArrowRight", 50);
        await page.waitForTimeout(120);
      }

      await pressKey("Enter", 60);
      await page.waitForTimeout(300);

      const startShot = path.join(runDir, "01-start.png");
      await page.screenshot({ path: startShot });
      screenshots.push(startShot);

      // Hold primary weapon continuously for arcade shooter combat
      await setKeyHeld("KeyZ", true);

      let prng = seed >>> 0;
      const nextRand = () => {
        prng = (1664525 * prng + 1013904223) >>> 0;
        return prng / 0xffffffff;
      };

      const stepMs = Math.max(90, Math.round(persona.reactionTimeMs * 0.55));
      const deadline = sessionStartMs + maxDurationMs;
      let midShotTaken = false;
      let lastShoulderMs = 0;
      let outcome: PlaytestOutcome = "timeout";
      let lastState: LiveGameState | null = null;

      while (Date.now() < deadline) {
        const elapsed = Date.now() - sessionStartMs;
        if (!midShotTaken && elapsed >= maxDurationMs * 0.5) {
          midShotTaken = true;
          const midShot = path.join(runDir, "02-mid.png");
          await page.screenshot({ path: midShot });
          screenshots.push(midShot);
        }

        lastState = await page.evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          return (w.__FUN_ENGINE_STATE__ as LiveGameState) ?? null;
        });

        if (lastState?.stageClear) {
          outcome = "completed";
          break;
        }
        if (lastState?.gameOver) {
          outcome = "failed";
          break;
        }

        // Persona-driven movement & dodging
        let moveUp = false;
        let moveDown = false;
        let moveLeft = false;
        let moveRight = false;

        const threat = lastState?.nearestThreat;
        const dodgeChance =
          persona.skillLevel === "expert"
            ? 0.92
            : persona.skillLevel === "intermediate"
              ? 0.72
              : 0.45;

        if (threat && threat.dist < 85 && nextRand() < dodgeChance) {
          if (threat.y >= (lastState?.playerY ?? 140)) {
            moveUp = true;
          } else {
            moveDown = true;
          }
          if (threat.x > (lastState?.playerX ?? 80) && (lastState?.playerX ?? 80) > 45) {
            moveLeft = true;
          }
        } else {
          // Gentle vertical weaving to hit rising/falling drone formations
          const wave = Math.sin(elapsed / 650 + seed);
          if (wave > 0.25) moveUp = true;
          else if (wave < -0.25) moveDown = true;

          if (persona.riskTolerance > 0.65 && (lastState?.playerX ?? 80) < 160) {
            moveRight = nextRand() < 0.35;
          } else if ((lastState?.playerX ?? 80) > 130) {
            moveLeft = nextRand() < 0.35;
          }
        }

        await setKeyHeld("ArrowUp", moveUp);
        await setKeyHeld("ArrowDown", moveDown);
        await setKeyHeld("ArrowLeft", moveLeft);
        await setKeyHeld("ArrowRight", moveRight);

        // Fire shoulder weapon periodically
        if (elapsed - lastShoulderMs > 2500 && nextRand() < 0.7) {
          lastShoulderMs = elapsed;
          await pressKey("KeyX", 50);
        }

        // Unleash Overheat Special when 100% ready
        if (
          lastState?.overheatReady &&
          nextRand() < 0.45 + persona.riskTolerance * 0.45
        ) {
          await pressKey("Space", 60);
        }

        await page.waitForTimeout(stepMs);
      }

      // Release all held keys cleanly
      for (const code of [...heldKeys]) {
        await setKeyHeld(code, false);
      }

      const endShot = path.join(runDir, "03-end.png");
      await page.screenshot({ path: endShot });
      screenshots.push(endShot);

      const events = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_TELEMETRY__ as TelemetryEvent[]) ?? [];
      });

      const finalState = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_STATE__ as LiveGameState) ?? null;
      });

      const durationMs = Date.now() - sessionStartMs;
      const videoObj = page.video();
      await context.close();
      const videoPath = videoObj ? await videoObj.path() : undefined;

      // Save deterministic replay file & full telemetry JSON
      const inputLogPath = path.join(runDir, "replay.json");
      const replayData: SessionReplayData = {
        version: 1,
        gameId: target.gameId,
        experimentId: target.experimentId,
        runId,
        seed,
        personaId: persona.id,
        parameterOverrides: target.parameterOverrides,
        durationMs,
        inputs,
      };
      await writeFile(
        inputLogPath,
        JSON.stringify(replayData, null, 2) + "\n",
        "utf8",
      );

      const telemetryPath = path.join(runDir, "telemetry.json");
      await writeFile(
        telemetryPath,
        JSON.stringify({ runId, finalState, events }, null, 2) + "\n",
        "utf8",
      );

      const redZoneEvents = events.filter(
        (e) => e.type === "red_zone_entered",
      ).length;
      const specialEvents = events.filter(
        (e) => e.type === "overheat_special_triggered",
      ).length;
      const kills = events.filter((e) => e.type === "enemy_killed").length;

      return {
        id: runId,
        experimentId: target.experimentId,
        gameId: target.gameId,
        personaId: persona.id,
        seed,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs,
        outcome:
          outcome === "timeout" && !finalState?.gameOver
            ? "completed"
            : outcome,
        score: finalState?.score ?? 0,
        events,
        rawMetrics: {
          durationMs,
          stageTime: finalState?.stageTime ?? 0,
          score: finalState?.score ?? 0,
          maxChain: finalState?.maxChain ?? 1,
          hitsTaken: finalState?.hitsTaken ?? 0,
          grazeCount: finalState?.grazeCount ?? 0,
          kills,
          redZoneEvents,
          specialEvents,
          phaseReached: finalState?.phase ?? 1,
          tensionIndex: Math.min(
            1,
            Number(
              (
                (redZoneEvents * 0.2 +
                  specialEvents * 0.25 +
                  (finalState?.grazeCount ?? 0) * 0.08) /
                Math.max(1, durationMs / 15_000)
              ).toFixed(3),
            ),
          ),
        },
        artifacts: {
          videoPath,
          screenshotPaths: screenshots,
          inputLogPath,
          telemetryPath,
        },
      };
    } finally {
      await browser.close();
    }
  }

  /**
   * Reproduces a previously recorded gameplay session deterministically using
   * its saved seed and timestamped keyboard input sequence (`replay.json`).
   */
  async replaySession(
    adapter: GameAdapter,
    target: GameSessionTarget,
    replayFilePath: string,
  ): Promise<{ original: SessionReplayData; replayRun: PlaytestRun }> {
    if (!target.launchUrl) {
      throw new Error(
        `PlaywrightPlaytester.replaySession requires target.launchUrl for "${adapter.descriptor.id}".`,
      );
    }

    const raw = await readFile(replayFilePath, "utf8");
    const replayData = JSON.parse(raw) as SessionReplayData;

    const pw = await loadPlaywright();
    const runId = `replay-${randomUUID().slice(0, 8)}`;
    const runDir = path.join(this.artifactsDir, target.experimentId, runId);
    await mkdir(runDir, { recursive: true });

    const startedAt = new Date().toISOString();
    const { browser, context, page } = await this.setupPage(
      pw,
      target,
      replayData.seed,
      runDir,
    );

    const screenshots: string[] = [];
    const startMs = Date.now();

    try {
      for (const evt of replayData.inputs) {
        const waitMs = evt.atMs - (Date.now() - startMs);
        if (waitMs > 0) {
          await page.waitForTimeout(waitMs);
        }
        if (evt.type === "keydown") {
          await page.keyboard.down(evt.code);
        } else {
          await page.keyboard.up(evt.code);
        }
      }

      // Wait briefly for final frames to settle
      const remaining = replayData.durationMs - (Date.now() - startMs);
      if (remaining > 0 && remaining < 2000) {
        await page.waitForTimeout(remaining);
      }

      const endShot = path.join(runDir, "replay-end.png");
      await page.screenshot({ path: endShot });
      screenshots.push(endShot);

      const events = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_TELEMETRY__ as TelemetryEvent[]) ?? [];
      });

      const finalState = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_STATE__ as LiveGameState) ?? null;
      });

      const durationMs = Date.now() - startMs;
      const videoObj = page.video();
      await context.close();
      const videoPath = videoObj ? await videoObj.path() : undefined;

      const telemetryPath = path.join(runDir, "telemetry.json");
      await writeFile(
        telemetryPath,
        JSON.stringify({ runId, replayedFrom: replayFilePath, finalState, events }, null, 2) + "\n",
        "utf8",
      );

      const replayRun: PlaytestRun = {
        id: runId,
        experimentId: target.experimentId,
        gameId: target.gameId,
        personaId: replayData.personaId,
        seed: replayData.seed,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs,
        outcome: finalState?.gameOver
          ? "failed"
          : finalState?.stageClear
            ? "completed"
            : "completed",
        score: finalState?.score ?? 0,
        events,
        rawMetrics: {
          durationMs,
          stageTime: finalState?.stageTime ?? 0,
          score: finalState?.score ?? 0,
          hitsTaken: finalState?.hitsTaken ?? 0,
          grazeCount: finalState?.grazeCount ?? 0,
          kills: events.filter((e) => e.type === "enemy_killed").length,
          phaseReached: finalState?.phase ?? 1,
        },
        artifacts: {
          videoPath,
          screenshotPaths: screenshots,
          inputLogPath: replayFilePath,
          telemetryPath,
        },
      };

      return { original: replayData, replayRun };
    } finally {
      await browser.close();
    }
  }

  /**
   * Executes a live browser session driven by the game-agnostic
   * HumanLikeController using ONLY visible on-screen observations
   * (`window.__FUN_ENGINE_OBSERVATION__` — no hidden game state).
   */
  async runWithController(
    adapter: GameAdapter,
    target: GameSessionTarget,
    controller: HumanLikeController,
    options?: { seed?: number; maxDurationMs?: number },
  ): Promise<{ run: PlaytestRun; behavior: BehavioralRunMetrics }> {
    if (!target.launchUrl) {
      throw new Error(
        `PlaywrightPlaytester.runWithController requires target.launchUrl for "${adapter.descriptor.id}".`,
      );
    }

    const pw = await loadPlaywright();
    const seed = options?.seed ?? 1337;
    const maxDurationMs = options?.maxDurationMs ?? this.defaultMaxDurationMs;
    const runId = `run-${controller.profile.id}-${randomUUID().slice(0, 6)}`;
    const runDir = path.join(this.artifactsDir, target.experimentId, runId);
    await mkdir(runDir, { recursive: true });

    const startedAt = new Date().toISOString();
    const { browser, context, page } = await this.setupPage(
      pw,
      target,
      seed,
      runDir,
    );

    const inputs: RecordedInputEvent[] = [];
    const screenshots: string[] = [];
    const heldKeys = new Set<string>();
    let sessionStartMs = Date.now();

    const pressKey = async (code: string, holdMs = 55) => {
      inputs.push({
        atMs: Date.now() - sessionStartMs,
        type: "keydown",
        code,
      });
      await page.keyboard.down(code);
      await page.waitForTimeout(holdMs);
      inputs.push({ atMs: Date.now() - sessionStartMs, type: "keyup", code });
      await page.keyboard.up(code);
    };

    const setKeyHeld = async (code: string, shouldHold: boolean) => {
      const isHeld = heldKeys.has(code);
      if (shouldHold && !isHeld) {
        heldKeys.add(code);
        inputs.push({
          atMs: Date.now() - sessionStartMs,
          type: "keydown",
          code,
        });
        await page.keyboard.down(code);
      } else if (!shouldHold && isHeld) {
        heldKeys.delete(code);
        inputs.push({
          atMs: Date.now() - sessionStartMs,
          type: "keyup",
          code,
        });
        await page.keyboard.up(code);
      }
    };

    try {
      // Reliable TITLE -> LOADOUT -> PLAYING handshake before starting timer
      await page
        .waitForFunction(
          () => {
            const w = window as unknown as Record<string, unknown>;
            const st = w.__FUN_ENGINE_STATE__ as { gameState?: string } | undefined;
            return st?.gameState === "TITLE" || st?.gameState === "PLAYING";
          },
          undefined,
          { timeout: 10_000 },
        )
        .catch(() => {});

      sessionStartMs = Date.now();
      await pressKey("Enter", 60);
      await page
        .waitForFunction(
          () => {
            const w = window as unknown as Record<string, unknown>;
            const st = w.__FUN_ENGINE_STATE__ as { gameState?: string } | undefined;
            return st?.gameState === "LOADOUT" || st?.gameState === "PLAYING";
          },
          undefined,
          { timeout: 5_000 },
        )
        .catch(async () => {
          await page.waitForTimeout(300);
        });

      const mechId = String(target.parameterOverrides.mechId ?? "vanguard");
      const mechSteps =
        mechId === "razorwing" ? 1 : mechId === "juggernaut" ? 2 : 0;
      for (let i = 0; i < mechSteps; i++) {
        await pressKey("ArrowRight", 50);
        await page.waitForTimeout(110);
      }

      // Select target stage on Loadout screen (Stage 1 / Stage 2 / Stage 3)
      const stageNum = Number(target.parameterOverrides.stageNum ?? 1);
      if (stageNum === 2 || stageNum === 3) {
        await page.evaluate(
          (sNum: number) => {
            const btn = document.getElementById(`btn-stage-${sNum}`);
            if (btn) btn.click();
          },
          stageNum,
        );
        await page.waitForTimeout(120);
      }

      await pressKey("Enter", 60);
      await page
        .waitForFunction(
          () => {
            const w = window as unknown as Record<string, unknown>;
            const st = w.__FUN_ENGINE_STATE__ as { gameState?: string } | undefined;
            return st?.gameState === "PLAYING";
          },
          undefined,
          { timeout: 5_000 },
        )
        .catch(async () => {
          await page.waitForTimeout(300);
        });

      // Reset gameplay timer once actually PLAYING
      sessionStartMs = Date.now();

      const startShot = path.join(runDir, "01-start.png");
      await page.screenshot({ path: startShot });
      screenshots.push(startShot);

      // maxDurationMs === 0 means play until death or Stage Clear (with 5-min safety cap)
      const effectiveMaxMs =
        maxDurationMs <= 0 ? 300_000 : maxDurationMs;
      const deadline = sessionStartMs + effectiveMaxMs;
      let outcome: PlaytestOutcome = "completed";
      let xSum = 0;
      let obsSamples = 0;
      let primaryTicks = 0;
      let secondaryUses = 0;
      let specialUses = 0;
      const visitedCells = new Set<string>();
      let lastObs: VisibleObservation | null = null;

      // 10 Hz observation-decision loop (zero LLM calls per frame)
      while (Date.now() < deadline) {
        const obs = await page.evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          return (w.__FUN_ENGINE_OBSERVATION__ as VisibleObservation) ?? null;
        });

        if (obs) {
          lastObs = obs;
          if (obs.isTerminal) {
            outcome = obs.outcome === "failed" ? "failed" : "completed";
            break;
          }

          obsSamples++;
          xSum += obs.player.x;
          visitedCells.add(
            `${Math.floor((obs.player.x / obs.screenWidth) * 8)}:${Math.floor((obs.player.y / obs.screenHeight) * 5)}`,
          );

          const intent = controller.decide(obs);
          if (intent.primaryAction) primaryTicks++;

          await setKeyHeld("ArrowLeft", intent.moveX < 0);
          await setKeyHeld("ArrowRight", intent.moveX > 0);
          await setKeyHeld("ArrowUp", intent.moveY < 0);
          await setKeyHeld("ArrowDown", intent.moveY > 0);
          await setKeyHeld("KeyZ", intent.primaryAction);

          if (intent.secondaryAction) {
            secondaryUses++;
            await pressKey("KeyX", 25);
          }
          if (intent.specialAction) {
            specialUses++;
            await pressKey("Space", 25);
          }
        }

        await page.waitForTimeout(30);
      }

      for (const code of [...heldKeys]) {
        await setKeyHeld(code, false);
      }

      const endShot = path.join(runDir, "02-end.png");
      await page.screenshot({ path: endShot });
      screenshots.push(endShot);

      const events = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_TELEMETRY__ as TelemetryEvent[]) ?? [];
      });
      const finalState = await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        return (w.__FUN_ENGINE_STATE__ as LiveGameState) ?? null;
      });

      // Stop and save captured Web Audio clip (if MediaRecorder was active)
      let audioPath: string | undefined;
      let audioStats: {
        samplesTaken?: number;
        activeRatio?: number;
        peakMax?: number;
        clipCount?: number;
      } | null = null;
      try {
        const audioRes = await page.evaluate(async () => {
          const w = window as unknown as Record<string, unknown>;
          const stopFn = w.__FUN_ENGINE_STOP_AUDIO__ as
            | (() => Promise<{
                base64: string | null;
                mimeType: string;
                stats: Record<string, number>;
              }>)
            | undefined;
          return stopFn ? await stopFn() : null;
        });
        if (audioRes) {
          audioStats = audioRes.stats;
          if (audioRes.base64) {
            audioPath = path.join(runDir, "audio.webm");
            await writeFile(audioPath, Buffer.from(audioRes.base64, "base64"));
          }
        }
      } catch {
        // Audio capture optional
      }

      const durationMs = Date.now() - sessionStartMs;
      const videoObj = page.video();
      await context.close();
      const videoPath = videoObj ? await videoObj.path() : undefined;

      const inputLogPath = path.join(runDir, "replay.json");
      const replayData: SessionReplayData = {
        version: 1,
        gameId: target.gameId,
        experimentId: target.experimentId,
        runId,
        seed,
        personaId: controller.profile.id,
        parameterOverrides: target.parameterOverrides,
        durationMs,
        inputs,
      };
      await writeFile(
        inputLogPath,
        JSON.stringify(replayData, null, 2) + "\n",
        "utf8",
      );

      const telemetryPath = path.join(runDir, "telemetry.json");
      await writeFile(
        telemetryPath,
        JSON.stringify(
          {
            runId,
            profile: controller.profile.id,
            finalState,
            audioStats,
            events,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );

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
      controller.finishAttempt();

      const behavior: BehavioralRunMetrics = {
        attemptNumber,
        seed,
        score: finalState?.score ?? lastObs?.hud.score ?? 0,
        survivalSec: Number(
          (finalState?.stageTime ?? durationMs / 1000).toFixed(1),
        ),
        phaseReached: finalState?.phase ?? lastObs?.hud.phase ?? 1,
        outcome,
        avgPlayerX: Number((xSum / Math.max(1, obsSamples)).toFixed(1)),
        spatialCoverage: visitedCells.size,
        movementEfficiency,
        redZoneRatio,
        primaryActionRate: Number(
          (primaryTicks / Math.max(1, obsSamples)).toFixed(3),
        ),
        secondaryUses,
        specialUses,
        hitsTaken: finalState?.hitsTaken ?? 0,
        grazes: finalState?.grazeCount ?? 0,
        overloadRate,
        avgFamiliarity,
      };

      const run: PlaytestRun = {
        id: runId,
        experimentId: target.experimentId,
        gameId: target.gameId,
        personaId: controller.profile.id,
        seed,
        startedAt,
        endedAt: new Date().toISOString(),
        durationMs,
        outcome,
        score: behavior.score,
        events,
        rawMetrics: {
          score: behavior.score,
          survivalSec: behavior.survivalSec,
          phaseReached: behavior.phaseReached,
          avgPlayerX: behavior.avgPlayerX,
          spatialCoverage: behavior.spatialCoverage,
          movementEfficiency,
          redZoneRatio,
          hitsTaken: behavior.hitsTaken,
          grazes: behavior.grazes,
          overloadRate,
          avgFamiliarity,
        },
        artifacts: {
          videoPath,
          audioPath,
          screenshotPaths: screenshots,
          inputLogPath,
          telemetryPath,
        },
      };

      return { run, behavior };
    } finally {
      await browser.close();
    }
  }
}
