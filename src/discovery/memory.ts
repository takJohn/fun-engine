import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HumanFeedbackStore } from "../human/store.js";
import type {
  ContradictoryFinding,
  DiscoveryHypothesis,
  DistinctVariantEntry,
  EvidenceBackedPrinciple,
  MechanicInteractionRecord,
  MemoryExperimentSummary,
  OpenResearchQuestion,
  ResearchMemoryState,
} from "./types.js";

export function createDefaultResearchMemory(): ResearchMemoryState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    successfulExperiments: [],
    failedExperiments: [],
    unexploredHypotheses: [],
    mechanicInteractions: [],
    humanPreferencePatterns: [],
    evidenceBackedPrinciples: [
      {
        id: "prin-skill-separation",
        statement:
          "Improvements should preserve or widen genuine skill expression rather than making gameplay easier for everyone.",
        genres: ["shmup", "action", "arcade"],
        supportingExperimentIds: [],
        confidence: 0.9,
        updatedAt: new Date().toISOString(),
      },
      {
        id: "prin-readability-vs-juice",
        statement:
          "Kinesthetic impact (hitstop, screenshake, hit flashes) must never obscure lethal projectile readability.",
        genres: ["shmup", "bullet-hell", "action"],
        supportingExperimentIds: [],
        confidence: 0.9,
        updatedAt: new Date().toISOString(),
      },
    ],
    contradictoryFindings: [],
    openResearchQuestions: [
      {
        id: "oq-juice-readability",
        gameId: "overheat",
        question:
          "Does stronger hitstop and screenshake improve human game feel without making dense bullet patterns harder to read?",
        motivation:
          "Automated proxies are neutral on audiovisual feel; requires blind human A/B playtesting.",
        suggestedMode: "exploration",
        status: "open",
        createdAt: new Date().toISOString(),
      },
    ],
    variantPortfolio: [],
  };
}

/**
 * Persistent, cross-game Research Memory Store under `<dataDir>/research-memory/memory.json`.
 */
export class ResearchMemoryStore {
  private readonly dir: string;
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "research-memory");
    this.filePath = path.join(this.dir, "memory.json");
  }

  async load(): Promise<ResearchMemoryState> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return JSON.parse(raw) as ResearchMemoryState;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return createDefaultResearchMemory();
      }
      throw err;
    }
  }

  async save(state: ResearchMemoryState): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    state.version += 1;
    state.updatedAt = new Date().toISOString();
    await writeFile(
      this.filePath,
      JSON.stringify(state, null, 2) + "\n",
      "utf8",
    );
  }

  async syncHumanPreferences(humanStore?: HumanFeedbackStore): Promise<void> {
    if (!humanStore) return;
    const hState = await humanStore.getState();
    const mem = await this.load();
    const patterns: string[] = [];

    for (const [area, aff] of Object.entries(hState.areaAffinity)) {
      if (Math.abs(aff) >= 0.2) {
        patterns.push(
          `Human blind A/B tests show ${aff > 0 ? "positive" : "negative"} preference in "${area}" (${aff > 0 ? "+" : ""}${aff}).`,
        );
      }
    }
    for (const b of hState.beliefs) {
      if (b.editedByHuman) {
        patterns.push(`Human belief (${b.scope}): ${b.statement}`);
      }
    }
    for (const m of hState.unreliableMetrics) {
      patterns.push(
        `Unreliable automated metric flagged by humans: ${m.metric} (${Math.round(m.contradictionRate * 100)}% contradiction rate).`,
      );
    }

    mem.humanPreferencePatterns = [...new Set(patterns)];
    await this.save(mem);
  }

  async recordExperimentOutcome(
    summary: MemoryExperimentSummary,
    succeeded: boolean,
  ): Promise<void> {
    const mem = await this.load();
    if (succeeded) {
      if (
        !mem.successfulExperiments.some(
          (e) => e.experimentId === summary.experimentId,
        )
      ) {
        mem.successfulExperiments.push(summary);
      }
    } else {
      if (
        !mem.failedExperiments.some(
          (e) => e.experimentId === summary.experimentId,
        )
      ) {
        mem.failedExperiments.push(summary);
      }
    }
    // Remove matching unexplored hypothesis if it was tested
    const sig = JSON.stringify(summary.parameterOverrides);
    mem.unexploredHypotheses = mem.unexploredHypotheses.filter(
      (h) => JSON.stringify(h.parameterOverrides) !== sig,
    );
    await this.save(mem);
  }

  async markFailedIdeaRevisited(experimentId: string): Promise<void> {
    const mem = await this.load();
    const target = mem.failedExperiments.find(
      (f) => f.experimentId === experimentId,
    );
    if (target) {
      target.revisitedCount = (target.revisitedCount ?? 0) + 1;
      await this.save(mem);
    }
  }

  async recordInteraction(record: MechanicInteractionRecord): Promise<void> {
    const mem = await this.load();
    mem.mechanicInteractions.push(record);

    if (record.outcome === "synergistic") {
      mem.evidenceBackedPrinciples.push({
        id: `prin-${randomUUID().slice(0, 6)}`,
        statement: `Combining "${record.parentATitle}" + "${record.parentBTitle}" produced a synergistic improvement in ${record.gameId}.`,
        genres: ["shmup", "arcade"],
        supportingExperimentIds: [
          record.parentAId,
          record.parentBId,
          record.experimentId,
        ],
        confidence: 0.72,
        updatedAt: new Date().toISOString(),
      });
    } else if (record.outcome === "antagonistic") {
      mem.contradictoryFindings.push({
        id: `contra-${randomUUID().slice(0, 6)}`,
        gameId: record.gameId,
        subject: `${record.parentATitle} + ${record.parentBTitle}`,
        findingA: `Both "${record.parentATitle}" and "${record.parentBTitle}" showed promise individually.`,
        findingB: `Combining them undermined gameplay (${record.explanation}).`,
        experimentIds: [record.parentAId, record.parentBId, record.experimentId],
        status: "open",
        recordedAt: new Date().toISOString(),
      });
    }

    await this.save(mem);
  }

  async recordContradiction(
    finding: Omit<ContradictoryFinding, "id" | "recordedAt" | "status">,
  ): Promise<void> {
    const mem = await this.load();
    const exists = mem.contradictoryFindings.some(
      (c) => c.gameId === finding.gameId && c.subject === finding.subject,
    );
    if (!exists) {
      mem.contradictoryFindings.push({
        ...finding,
        id: `contra-${randomUUID().slice(0, 6)}`,
        status: "open",
        recordedAt: new Date().toISOString(),
      });
      await this.save(mem);
    }
  }

  async addOpenQuestion(
    q: Omit<OpenResearchQuestion, "id" | "createdAt" | "status">,
  ): Promise<void> {
    const mem = await this.load();
    if (!mem.openResearchQuestions.some((x) => x.question === q.question)) {
      mem.openResearchQuestions.push({
        ...q,
        id: `oq-${randomUUID().slice(0, 6)}`,
        status: "open",
        createdAt: new Date().toISOString(),
      });
      await this.save(mem);
    }
  }

  async addUnexploredHypotheses(items: DiscoveryHypothesis[]): Promise<void> {
    const mem = await this.load();
    const existingSigs = new Set([
      ...mem.unexploredHypotheses.map((h) =>
        JSON.stringify(h.parameterOverrides),
      ),
      ...mem.successfulExperiments.map((e) =>
        JSON.stringify(e.parameterOverrides),
      ),
      ...mem.failedExperiments.map((e) => JSON.stringify(e.parameterOverrides)),
    ]);
    for (const item of items) {
      const sig = JSON.stringify(item.parameterOverrides);
      if (!existingSigs.has(sig)) {
        mem.unexploredHypotheses.push(item);
        existingSigs.add(sig);
      }
    }
    await this.save(mem);
  }

  /**
   * Maintains a curated portfolio of promising but DISTINCT game variants
   * (max 1 per niche so Fun Engine preserves creative diversity instead of
   * collapsing to a single optimum).
   */
  async upsertDistinctVariant(entry: DistinctVariantEntry): Promise<void> {
    const mem = await this.load();
    const idx = mem.variantPortfolio.findIndex(
      (v) => v.gameId === entry.gameId && v.niche === entry.niche,
    );
    if (idx === -1) {
      mem.variantPortfolio.push(entry);
    } else if (entry.holdoutConfirmed && !mem.variantPortfolio[idx]!.holdoutConfirmed) {
      mem.variantPortfolio[idx] = entry;
    }
    await this.save(mem);
  }

  async recordEvidencePrinciple(
    principle: Omit<EvidenceBackedPrinciple, "id" | "updatedAt">,
  ): Promise<void> {
    const mem = await this.load();
    if (
      !mem.evidenceBackedPrinciples.some(
        (p) => p.statement === principle.statement,
      )
    ) {
      mem.evidenceBackedPrinciples.push({
        ...principle,
        id: `prin-${randomUUID().slice(0, 6)}`,
        updatedAt: new Date().toISOString(),
      });
      await this.save(mem);
    }
  }
}
