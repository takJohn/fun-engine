import type { GameAdapter } from "../core/interfaces.js";

/**
 * Registry of game adapters so Fun Engine can support multiple games cleanly.
 */
export class GameAdapterRegistry {
  private readonly adapters = new Map<string, GameAdapter>();

  register(adapter: GameAdapter): void {
    const id = adapter.descriptor.id;
    if (this.adapters.has(id)) {
      throw new Error(`GameAdapter already registered for id "${id}".`);
    }
    this.adapters.set(id, adapter);
  }

  get(gameId: string): GameAdapter | undefined {
    return this.adapters.get(gameId);
  }

  require(gameId: string): GameAdapter {
    const adapter = this.adapters.get(gameId);
    if (!adapter) {
      const available = [...this.adapters.keys()].join(", ") || "(none)";
      throw new Error(
        `Unknown game "${gameId}". Registered games: ${available}`,
      );
    }
    return adapter;
  }

  list(): GameAdapter[] {
    return [...this.adapters.values()];
  }
}
