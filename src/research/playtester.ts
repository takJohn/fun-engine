import type { GameAdapter, WorkspaceIsolator } from "../core/interfaces.js";
import type { ParameterOverrides } from "../core/types.js";
import { DEFAULT_HOLDOUT_SEEDS } from "../evaluation/holdout.js";
import { PlayerProfileRegistry } from "../players/profiles.js";
import { PopulationRunner } from "../players/runner.js";
import type { PlayerProfile, PopulationRunReport } from "../players/types.js";

export function assertDisjointFromHoldout(
  screeningSeeds: readonly number[],
  holdoutSeeds: readonly number[] = DEFAULT_HOLDOUT_SEEDS,
): void {
  const reserved = new Set(holdoutSeeds);
  const overlap = screeningSeeds.filter((s) => reserved.has(s));
  if (overlap.length > 0) {
    throw new Error(
      `Screening seeds [${overlap.join(", ")}] overlap reserved holdout seeds [${holdoutSeeds.join(", ")}] — holdout separation violated.`,
    );
  }
}

/**
 * Playtester Agent Role.
 *
 * Conducts reproducible multi-seed, multi-profile automated gameplay sessions
 * under identical conditions for baseline and experimental versions.
 * Prioritizes inexpensive fast simulations for screening before running
 * holdout or browser verification.
 */
export class ResearchPlaytesterRole {
  readonly roleName = "Playtester";
  private readonly runner: PopulationRunner;
  private readonly profiles: PlayerProfile[];

  constructor(
    dataDir: string,
    isolator: WorkspaceIsolator,
    profileIds: readonly string[] = [
      "beginner",
      "intermediate",
      "expert",
      "aggressive",
      "cautious",
      "exploratory",
    ],
  ) {
    this.runner = new PopulationRunner(dataDir, isolator);
    const reg = new PlayerProfileRegistry();
    this.profiles = profileIds.map((id) => reg.require(id));
  }

  async runScreening(
    adapter: GameAdapter,
    overrides: ParameterOverrides,
    attemptsPerProfile: number,
    baseSeed = 2026,
    explicitSeeds?: readonly number[],
  ): Promise<PopulationRunReport> {
    const seeds =
      explicitSeeds && explicitSeeds.length > 0
        ? [...explicitSeeds]
        : Array.from(
            { length: attemptsPerProfile },
            (_, i) => baseSeed + i * 101,
          );
    assertDisjointFromHoldout(seeds, DEFAULT_HOLDOUT_SEEDS);

    return this.runner.run(adapter, {
      profiles: this.profiles,
      attemptsPerProfile: seeds.length,
      seeds,
      mode: "simulated",
      parameterOverrides: overrides,
    });
  }

  /**
   * Independent holdout verification using the exact reserved holdout seed set
   * never seen during screening, to catch overfitting and metric gaming.
   */
  async runHoldout(
    adapter: GameAdapter,
    overrides: ParameterOverrides,
  ): Promise<PopulationRunReport> {
    return this.runner.run(adapter, {
      profiles: this.profiles,
      attemptsPerProfile: DEFAULT_HOLDOUT_SEEDS.length,
      seeds: DEFAULT_HOLDOUT_SEEDS,
      mode: "simulated",
      parameterOverrides: overrides,
    });
  }
}
