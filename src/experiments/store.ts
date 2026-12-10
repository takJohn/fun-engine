import { mkdir, readdir, readFile, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import type { ExperimentStore } from "../core/interfaces.js";
import type { ExperimentRecord, HumanFeedback } from "../core/types.js";

export interface LedgerEntry {
  timestamp: string;
  event: "experiment_saved" | "human_feedback_added";
  experimentId: string;
  gameId: string;
  status: ExperimentRecord["status"];
  isBaseline: boolean;
  failureReason?: string;
}

/**
 * File-backed persistent experiment store.
 *
 * Keeps full JSON snapshots per experiment under `<baseDir>/experiments/`
 * and an append-only audit log at `<baseDir>/ledger.jsonl`.
 * Failed and rejected experiments are permanently retained so the framework
 * learns from what did NOT work as well as what did.
 */
export class FileExperimentStore implements ExperimentStore {
  private readonly experimentsDir: string;
  private readonly ledgerPath: string;

  constructor(private readonly baseDir: string) {
    this.experimentsDir = path.join(baseDir, "experiments");
    this.ledgerPath = path.join(baseDir, "ledger.jsonl");
  }

  private async ensureDirs(): Promise<void> {
    await mkdir(this.experimentsDir, { recursive: true });
  }

  private recordPath(experimentId: string): string {
    const safeId = experimentId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.experimentsDir, `${safeId}.json`);
  }

  async saveExperiment(record: ExperimentRecord): Promise<void> {
    await this.ensureDirs();
    const updated: ExperimentRecord = {
      ...record,
      updatedAt: new Date().toISOString(),
    };
    await writeFile(
      this.recordPath(updated.id),
      JSON.stringify(updated, null, 2) + "\n",
      "utf8",
    );

    const entry: LedgerEntry = {
      timestamp: updated.updatedAt,
      event: "experiment_saved",
      experimentId: updated.id,
      gameId: updated.gameId,
      status: updated.status,
      isBaseline: updated.isBaseline,
      failureReason: updated.failureReason,
    };
    await appendFile(this.ledgerPath, JSON.stringify(entry) + "\n", "utf8");
  }

  async getExperiment(
    experimentId: string,
  ): Promise<ExperimentRecord | undefined> {
    try {
      const raw = await readFile(this.recordPath(experimentId), "utf8");
      return JSON.parse(raw) as ExperimentRecord;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw err;
    }
  }

  async listExperiments(filter?: {
    gameId?: string;
    isBaseline?: boolean;
    status?: ExperimentRecord["status"];
  }): Promise<ExperimentRecord[]> {
    await this.ensureDirs();
    const files = await readdir(this.experimentsDir);
    const records: ExperimentRecord[] = [];

    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const raw = await readFile(path.join(this.experimentsDir, file), "utf8");
      const rec = JSON.parse(raw) as ExperimentRecord;
      if (filter?.gameId !== undefined && rec.gameId !== filter.gameId) {
        continue;
      }
      if (
        filter?.isBaseline !== undefined &&
        rec.isBaseline !== filter.isBaseline
      ) {
        continue;
      }
      if (filter?.status !== undefined && rec.status !== filter.status) {
        continue;
      }
      records.push(rec);
    }

    records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return records;
  }

  async appendHumanFeedback(
    experimentId: string,
    feedback: HumanFeedback,
  ): Promise<ExperimentRecord> {
    const existing = await this.getExperiment(experimentId);
    if (!existing) {
      throw new Error(`Experiment not found: ${experimentId}`);
    }

    const updated: ExperimentRecord = {
      ...existing,
      humanFeedback: [...existing.humanFeedback, feedback],
      updatedAt: new Date().toISOString(),
    };
    await this.saveExperiment(updated);

    const entry: LedgerEntry = {
      timestamp: updated.updatedAt,
      event: "human_feedback_added",
      experimentId: updated.id,
      gameId: updated.gameId,
      status: updated.status,
      isBaseline: updated.isBaseline,
    };
    await appendFile(this.ledgerPath, JSON.stringify(entry) + "\n", "utf8");
    return updated;
  }
}
