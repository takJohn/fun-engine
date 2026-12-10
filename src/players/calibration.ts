import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  BehavioralRunMetrics,
  HumanCalibrationSample,
  PopulationRunReport,
  SkillLevelId,
} from "./types.js";

/**
 * Stores real human playthrough baselines under `<dataDir>/calibration/` and
 * compares simulated player profiles against human calibration samples so
 * profile parameters can be grounded against real human gameplay.
 */
export class CalibrationStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "calibration");
  }

  async saveSample(
    input: Omit<HumanCalibrationSample, "id" | "recordedAt">,
  ): Promise<HumanCalibrationSample> {
    await mkdir(this.dir, { recursive: true });
    const sample: HumanCalibrationSample = {
      id: `human-${randomUUID().slice(0, 8)}`,
      recordedAt: new Date().toISOString(),
      ...input,
    };
    await writeFile(
      path.join(this.dir, `${sample.id}.json`),
      JSON.stringify(sample, null, 2) + "\n",
      "utf8",
    );
    return sample;
  }

  async listSamples(gameId?: string): Promise<HumanCalibrationSample[]> {
    try {
      const files = await readdir(this.dir);
      const samples: HumanCalibrationSample[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.dir, f), "utf8");
        const s = JSON.parse(raw) as HumanCalibrationSample;
        if (!gameId || s.gameId === gameId) samples.push(s);
      }
      samples.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
      return samples;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  /**
   * Compares a human calibration sample against the closest matching simulated
   * profile in a PopulationRunReport.
   */
  compareAgainstPopulation(
    sample: HumanCalibrationSample,
    report: PopulationRunReport,
  ): {
    matchedProfileId: string;
    scoreRatio: number;
    survivalDeltaSec: number;
    hitsDelta: number;
    summary: string;
  } | null {
    const match =
      report.profiles.find((p) => p.profileId === sample.selfReportedSkill) ??
      report.profiles.find((p) => p.skillTier === sample.selfReportedSkill);
    if (!match) return null;

    const scoreRatio = Number(
      (match.score.mean / Math.max(1, sample.metrics.score)).toFixed(2),
    );
    const survivalDeltaSec = Number(
      (match.survivalSec.mean - sample.metrics.survivalSec).toFixed(1),
    );
    const hitsDelta = Number(
      (match.hitsTaken.mean - sample.metrics.hitsTaken).toFixed(1),
    );

    return {
      matchedProfileId: match.profileId,
      scoreRatio,
      survivalDeltaSec,
      hitsDelta,
      summary: `Simulated "${match.profileId}" scored ${scoreRatio}x of human "${sample.playerLabel}" (${match.score.mean} vs ${sample.metrics.score}), survival delta ${survivalDeltaSec >= 0 ? "+" : ""}${survivalDeltaSec}s, hits delta ${hitsDelta >= 0 ? "+" : ""}${hitsDelta}.`,
    };
  }
}

export function createHumanCalibrationMetrics(
  partial: Partial<BehavioralRunMetrics> & {
    seed: number;
    score: number;
    survivalSec: number;
  },
): BehavioralRunMetrics {
  return {
    attemptNumber: partial.attemptNumber ?? 1,
    seed: partial.seed,
    score: partial.score,
    survivalSec: partial.survivalSec,
    phaseReached: partial.phaseReached ?? 1,
    outcome: partial.outcome ?? "completed",
    avgPlayerX: partial.avgPlayerX ?? 100,
    spatialCoverage: partial.spatialCoverage ?? 10,
    movementEfficiency: partial.movementEfficiency ?? 0.85,
    redZoneRatio: partial.redZoneRatio ?? 0.3,
    primaryActionRate: partial.primaryActionRate ?? 0.85,
    secondaryUses: partial.secondaryUses ?? 0,
    specialUses: partial.specialUses ?? 0,
    hitsTaken: partial.hitsTaken ?? 0,
    grazes: partial.grazes ?? 0,
    overloadRate: 0,
    avgFamiliarity: 1,
  };
}

export function isValidSkillLevel(val: string): val is SkillLevelId {
  return val === "beginner" || val === "intermediate" || val === "expert";
}
