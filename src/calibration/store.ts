import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  DisagreementLesson,
  HumanDisagreementRecord,
  PreferenceModel,
  PreferenceModelWeights,
} from "./types.js";

export const DEFAULT_PREFERENCE_WEIGHTS: PreferenceModelWeights = {
  skillSeparationWeight: 1.0,
  beginnerOverloadWeight: 1.0,
  redZoneEngagementWeight: 1.0,
  expertSurvivabilityWeight: 1.0,
  strategyViabilityWeight: 1.0,
  antiTrivializationWeight: 1.0,
};

function clampWeight(v: number): number {
  // Bounded guardrails prevent sycophancy or collapsing core design criteria
  return Number(Math.max(0.35, Math.min(2.2, v)).toFixed(3));
}

export function createDefaultPreferenceModel(): PreferenceModel {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    weights: { ...DEFAULT_PREFERENCE_WEIGHTS },
    gameIdentityNotes: {},
    personalTasteNotes: [],
    generalPrincipleNotes: [],
    totalHumanJudgments: 0,
    totalDisagreements: 0,
    distinctReviewers: [],
    representativenessCaveat:
      "No real human judgments recorded yet. Never fabricate human feedback; log genuine playtest judgments to calibrate the critic.",
  };
}

/**
 * Persistent store for human–AI disagreements, derived lessons, and the
 * evolving preference model under `<dataDir>/critic-calibration/`.
 */
export class CriticCalibrationStore {
  private readonly dir: string;
  private readonly disagreementsPath: string;
  private readonly lessonsPath: string;
  private readonly modelPath: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "critic-calibration");
    this.disagreementsPath = path.join(this.dir, "disagreements.jsonl");
    this.lessonsPath = path.join(this.dir, "lessons.json");
    this.modelPath = path.join(this.dir, "preference-model.json");
  }

  async listDisagreements(gameId?: string): Promise<HumanDisagreementRecord[]> {
    try {
      const raw = await readFile(this.disagreementsPath, "utf8");
      const items = raw
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l) as HumanDisagreementRecord);
      return gameId ? items.filter((x) => x.gameId === gameId) : items;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async listLessons(gameId?: string): Promise<DisagreementLesson[]> {
    try {
      const raw = await readFile(this.lessonsPath, "utf8");
      const items = JSON.parse(raw) as DisagreementLesson[];
      return gameId ? items.filter((x) => x.gameId === gameId) : items;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async getPreferenceModel(): Promise<PreferenceModel> {
    try {
      const raw = await readFile(this.modelPath, "utf8");
      return JSON.parse(raw) as PreferenceModel;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return createDefaultPreferenceModel();
      }
      throw err;
    }
  }

  /**
   * Appends a real human judgment/disagreement and (if a lesson was derived)
   * updates the persistent lesson library and evolving preference model.
   */
  async recordJudgment(
    record: HumanDisagreementRecord,
    lesson?: DisagreementLesson,
  ): Promise<PreferenceModel> {
    await mkdir(this.dir, { recursive: true });
    await appendFile(
      this.disagreementsPath,
      JSON.stringify(record) + "\n",
      "utf8",
    );

    const allLessons = await this.listLessons();
    if (lesson) {
      allLessons.push(lesson);
      await writeFile(
        this.lessonsPath,
        JSON.stringify(allLessons, null, 2) + "\n",
        "utf8",
      );
    }

    const allDisagreements = await this.listDisagreements();
    const model = buildPreferenceModelFromHistory(allDisagreements, allLessons);
    await writeFile(
      this.modelPath,
      JSON.stringify(model, null, 2) + "\n",
      "utf8",
    );
    return model;
  }

  /**
   * Retrieves the most relevant past disagreement lessons before evaluating a
   * new experiment (by gameId, targetVariable, area, and keyword overlap).
   */
  async retrieveRelevantLessons(input: {
    gameId: string;
    area?: string;
    targetVariable?: string;
    query?: string;
    topK?: number;
  }): Promise<DisagreementLesson[]> {
    const topK = input.topK ?? 4;
    const lessons = await this.listLessons(input.gameId);
    if (lessons.length === 0) return [];

    const queryLower = (input.query ?? "").toLowerCase();
    const scored = lessons.map((l) => {
      let score = 0.5; // base recency/same-game relevance
      if (
        input.targetVariable &&
        l.appliesToVariables.includes(input.targetVariable)
      ) {
        score += 4.0;
      }
      if (input.area && l.appliesToAreas.includes(input.area)) {
        score += 2.5;
      }
      for (const kw of l.keywords) {
        if (queryLower.includes(kw)) score += 0.8;
      }
      return { lesson: l, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((s) => s.lesson);
  }
}

/**
 * Rebuilds a PreferenceModel deterministically from any prefix of historical
 * disagreements & lessons (also used by walk-forward unseen accuracy evaluation!).
 */
export function buildPreferenceModelFromHistory(
  disagreements: HumanDisagreementRecord[],
  lessons: DisagreementLesson[],
): PreferenceModel {
  const weights: PreferenceModelWeights = { ...DEFAULT_PREFERENCE_WEIGHTS };
  const gameIdentityNotes: Record<string, string[]> = {};
  const personalTasteNotes: string[] = [];
  const generalPrincipleNotes: string[] = [];

  for (const lesson of lessons) {
    for (const [k, delta] of Object.entries(lesson.weightAdjustments)) {
      if (typeof delta === "number") {
        const key = k as keyof PreferenceModelWeights;
        weights[key] = clampWeight(weights[key] + delta);
      }
    }

    if (lesson.scope === "game_specific_identity") {
      const list = gameIdentityNotes[lesson.gameId] ?? [];
      list.push(lesson.revisedAssumption);
      gameIdentityNotes[lesson.gameId] = list.slice(-10);
    } else if (lesson.scope === "personal_preference") {
      personalTasteNotes.push(lesson.revisedAssumption);
    } else {
      generalPrincipleNotes.push(lesson.revisedAssumption);
    }
  }

  const reviewers = [...new Set(disagreements.map((d) => d.reviewerId))];
  const totalDisagreements = disagreements.filter((d) => d.isDisagreement).length;

  const representativenessCaveat =
    reviewers.length === 0
      ? "No real human judgments recorded yet."
      : reviewers.length === 1
        ? `Calibrated from ${disagreements.length} judgment(s) by a SINGLE human reviewer ("${reviewers[0]}"). Personal taste notes should NOT be treated as universally representative of all players.`
        : `Calibrated from ${disagreements.length} judgment(s) across ${reviewers.length} reviewers (${reviewers.join(", ")}). Continue expanding reviewer diversity.`;

  return {
    version: lessons.length + 1,
    updatedAt: new Date().toISOString(),
    weights,
    gameIdentityNotes,
    personalTasteNotes: personalTasteNotes.slice(-12),
    generalPrincipleNotes: generalPrincipleNotes.slice(-12),
    totalHumanJudgments: disagreements.length,
    totalDisagreements,
    distinctReviewers: reviewers,
    representativenessCaveat,
  };
}
