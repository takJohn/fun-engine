import type { GameAdapter, Playtester } from "../core/interfaces.js";
import type {
  GameSessionTarget,
  PlayerPersona,
  PlaytestRun,
} from "../core/types.js";

/**
 * Fast, deterministic simulated playtester that delegates to an adapter's
 * `simulateRun` hook. Useful for offline smoke tests, rapid iteration, and
 * validating the experimentation pipeline before spinning up browser sessions.
 */
export class SimulatedPlaytester implements Playtester {
  readonly id = "simulated-playtester";
  readonly mode = "simulated" as const;

  async runSession(
    adapter: GameAdapter,
    target: GameSessionTarget,
    persona: PlayerPersona,
    options?: { seed?: number; maxDurationMs?: number },
  ): Promise<PlaytestRun> {
    if (!adapter.simulateRun) {
      throw new Error(
        `Game adapter "${adapter.descriptor.id}" does not implement simulateRun(). Use PlaywrightPlaytester for live browser sessions.`,
      );
    }
    const seed = options?.seed ?? 1337;
    return adapter.simulateRun(target, persona, seed);
  }
}
