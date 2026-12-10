import { randomInt, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { investigateDiscrepancies } from "./discrepancy.js";
import type {
  BlindSlotChoice,
  CreateBlindSessionInput,
  DatasetSplit,
  DesignBelief,
  DimensionRatings,
  HumanModelEditInput,
  HumanPlaytestSession,
  HumanPreferenceState,
  HumanTesterProfile,
  PreferenceModelSnapshot,
  PreferenceModelValidationStats,
  SubmitBlindFeedbackInput,
  UnblindedChoice,
} from "./types.js";

const DIMENSION_KEYS: Array<keyof DimensionRatings> = [
  "enjoyment",
  "challenge",
  "fairness",
  "satisfaction",
  "pacing",
  "replayability",
];

export const ETHICS_GUARDRAIL_STATEMENT =
  "Optimise strictly for voluntary enjoyment, meaningful challenge, fairness, satisfaction, and player agency. Never optimise for compulsive engagement, dark patterns, or manipulative reward loops.";

export const DEFAULT_DIMENSION_WEIGHTS: Record<keyof DimensionRatings, number> = {
  enjoyment: 1.0,
  challenge: 1.0,
  fairness: 1.0,
  satisfaction: 1.0,
  pacing: 1.0,
  replayability: 1.0,
};

function clampWeight(v: number): number {
  return Number(Math.max(0.35, Math.min(2.2, v)).toFixed(3));
}

function clampAffinity(v: number): number {
  return Number(Math.max(-1.0, Math.min(1.0, v)).toFixed(3));
}

export function createDefaultHumanPreferenceState(): HumanPreferenceState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    ethicsGuardrail: ETHICS_GUARDRAIL_STATEMENT,
    representativenessWarning:
      "No human playtest sessions recorded yet. Collect blind A/B feedback from real players (ideally multiple testers) before treating preferences as broadly representative.",
    collectiveWeights: { ...DEFAULT_DIMENSION_WEIGHTS },
    areaAffinity: {},
    testers: {},
    beliefs: [
      {
        id: "belief-voluntary-enjoyment",
        statement:
          "Prioritise voluntary enjoyment, fair challenge, satisfying game feel, and player agency over raw score inflation or compulsive hooks.",
        scope: "collective",
        confidence: 1.0,
        supportingSessionIds: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
    unreliableMetrics: [],
    discrepancies: [],
    validation: {
      trainCount: 0,
      validationCount: 0,
      hasEnoughDataForSplit: false,
      trainAgreementWithHuman: null,
      validationAgreementWithHuman: null,
      automationAgreementWithHuman: null,
      note: "Need at least 5 completed human sessions before holding out an independent validation split.",
    },
  };
}

export function unblindSlotChoice(
  blindChoice: BlindSlotChoice,
  experimentIsA: boolean,
): UnblindedChoice {
  if (blindChoice === "tie") return "tie";
  if (blindChoice === "A") return experimentIsA ? "experiment" : "baseline";
  return experimentIsA ? "baseline" : "experiment";
}

/**
 * Predicts whether a human would prefer an experiment over baseline using the
 * learned training-set area affinities (used to measure out-of-sample
 * validation accuracy without leaking validation labels).
 */
function predictFromAreaAffinity(
  areaAffinity: Record<string, number>,
  session: HumanPlaytestSession,
): UnblindedChoice {
  const area = session.area ?? "general";
  const score = areaAffinity[area] ?? 0;
  if (score >= 0.15) return "experiment";
  if (score <= -0.15) return "baseline";
  return "tie";
}

/**
 * Persistent store and preference-learning engine for Phase 5:
 * Human Feedback & Preference Learning.
 *
 * Stored under `<dataDir>/human-feedback/`:
 * - `sessions.json` — all blind A/B & solo human playtest sessions
 * - `state.json` — current inspectable, editable preference model
 * - `snapshots.json` — full versioned history for reversible rollbacks
 */
export class HumanFeedbackStore {
  private readonly dir: string;
  private readonly sessionsPath: string;
  private readonly statePath: string;
  private readonly snapshotsPath: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "human-feedback");
    this.sessionsPath = path.join(this.dir, "sessions.json");
    this.statePath = path.join(this.dir, "state.json");
    this.snapshotsPath = path.join(this.dir, "snapshots.json");
  }

  async listSessions(filter?: {
    gameId?: string;
    experimentId?: string;
    testerId?: string;
    status?: "in_progress" | "completed";
  }): Promise<HumanPlaytestSession[]> {
    try {
      const raw = await readFile(this.sessionsPath, "utf8");
      let items = JSON.parse(raw) as HumanPlaytestSession[];
      if (filter?.gameId) items = items.filter((s) => s.gameId === filter.gameId);
      if (filter?.experimentId) {
        items = items.filter((s) => s.experimentId === filter.experimentId);
      }
      if (filter?.testerId) {
        items = items.filter((s) => s.testerId === filter.testerId);
      }
      if (filter?.status) items = items.filter((s) => s.status === filter.status);
      return items;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async getSession(sessionId: string): Promise<HumanPlaytestSession | null> {
    const all = await this.listSessions();
    return all.find((s) => s.id === sessionId) ?? null;
  }

  async getState(): Promise<HumanPreferenceState> {
    try {
      const raw = await readFile(this.statePath, "utf8");
      return JSON.parse(raw) as HumanPreferenceState;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return createDefaultHumanPreferenceState();
      }
      throw err;
    }
  }

  async listSnapshots(): Promise<PreferenceModelSnapshot[]> {
    try {
      const raw = await readFile(this.snapshotsPath, "utf8");
      return JSON.parse(raw) as PreferenceModelSnapshot[];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  /**
   * Starts a new blind A/B playtest session with randomised presentation order.
   * Callers should display only Slot A and Slot B until `submitFeedback()` is called.
   */
  async createBlindSession(
    input: CreateBlindSessionInput,
  ): Promise<HumanPlaytestSession> {
    await mkdir(this.dir, { recursive: true });
    const all = await this.listSessions();

    const orderSeed =
      input.orderSeed !== undefined ? input.orderSeed : randomInt(1, 1_000_000);
    const experimentIsA =
      input.orderSeed !== undefined
        ? (orderSeed & 1) === 0
        : randomInt(0, 2) === 0;

    // Assign train vs. independent validation split deterministically once >= 4 completed exist
    // (5th, 9th, 13th... sessions are held out as independent validation = 25% post-warmup)
    const completedCount = all.filter((s) => s.status === "completed").length;
    const split: DatasetSplit =
      completedCount >= 4 && completedCount % 4 === 0
        ? "validation"
        : "train";

    const session: HumanPlaytestSession = {
      id: `hplay-${input.gameId}-${randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      status: "in_progress",
      gameId: input.gameId,
      experimentId: input.experimentId,
      experimentTitle: input.experimentTitle,
      baselineVersion: input.baselineVersion,
      area: input.area,
      targetVariable: input.targetVariable,
      parameterOverrides: input.parameterOverrides,
      testerId: input.testerId?.trim() || "owner",
      testerName: input.testerName?.trim() || input.testerId?.trim() || "Project Owner",
      testerRole: input.testerRole ?? "owner",
      isBlind: true,
      mapping: {
        slotA: experimentIsA ? "experiment" : "baseline",
        slotB: experimentIsA ? "baseline" : "experiment",
        experimentIsA,
        randomizedOrderSeed: orderSeed,
      },
      moments: [],
      telemetryOptIn: input.telemetryOptIn ?? false,
      telemetry: [],
      automatedPrediction: input.automatedPrediction ?? {
        source: "none",
        predictedPreference: "unknown",
        summary: "No prior automated prediction recorded for this experiment.",
      },
      split,
    };

    all.push(session);
    await writeFile(
      this.sessionsPath,
      JSON.stringify(all, null, 2) + "\n",
      "utf8",
    );
    return session;
  }

  /**
   * Completes a blind A/B session, unblinds the human's choice, compares it
   * against the automated prediction, and updates the persistent multi-tester
   * preference model (saving a reversible snapshot).
   */
  async submitFeedback(input: SubmitBlindFeedbackInput): Promise<{
    session: HumanPlaytestSession;
    state: HumanPreferenceState;
  }> {
    await mkdir(this.dir, { recursive: true });
    const all = await this.listSessions();
    const idx = all.findIndex((s) => s.id === input.sessionId);
    if (idx === -1) {
      throw new Error(`Human playtest session not found: ${input.sessionId}`);
    }

    const existing = all[idx]!;
    const unblindedChoice = unblindSlotChoice(
      input.blindChoice,
      existing.mapping.experimentIsA,
    );

    const agreedWithAutomation =
      existing.automatedPrediction.predictedPreference === "unknown"
        ? undefined
        : existing.automatedPrediction.predictedPreference === unblindedChoice;

    const updated: HumanPlaytestSession = {
      ...existing,
      status: "completed",
      completedAt: new Date().toISOString(),
      blindChoice: input.blindChoice,
      unblindedChoice,
      ratings: input.ratings,
      freeText: input.freeText?.trim() ?? "",
      moments: (input.moments ?? [])
        .filter((m) => m.note.trim().length > 0)
        .map((m) => ({
          id: `mom-${randomUUID().slice(0, 6)}`,
          kind: m.kind,
          slot: m.slot,
          timestampSec: m.timestampSec,
          note: m.note.trim(),
        })),
      telemetry: existing.telemetryOptIn ? (input.telemetry ?? []) : [],
      agreedWithAutomation,
    };

    all[idx] = updated;
    await writeFile(
      this.sessionsPath,
      JSON.stringify(all, null, 2) + "\n",
      "utf8",
    );

    const state = await this.recomputeState(
      all,
      `Incorporated blind A/B session ${updated.id} (${updated.testerName} chose ${unblindedChoice})`,
      "system",
    );

    return { session: updated, state };
  }

  /**
   * Allows a human to directly inspect and edit weights, area affinities,
   * beliefs, or discrepancy statuses. Every edit creates a reversible snapshot.
   */
  async editState(input: HumanModelEditInput): Promise<HumanPreferenceState> {
    await mkdir(this.dir, { recursive: true });
    const current = await this.getState();
    const now = new Date().toISOString();

    const nextWeights = { ...current.collectiveWeights };
    if (input.collectiveWeights) {
      for (const key of DIMENSION_KEYS) {
        const val = input.collectiveWeights[key];
        if (typeof val === "number" && Number.isFinite(val)) {
          nextWeights[key] = clampWeight(val);
        }
      }
    }

    const nextAreaAffinity = { ...current.areaAffinity };
    if (input.areaAffinity) {
      for (const [area, val] of Object.entries(input.areaAffinity)) {
        if (typeof val === "number" && Number.isFinite(val)) {
          nextAreaAffinity[area] = clampAffinity(val);
        }
      }
    }

    let nextBeliefs = [...current.beliefs];
    if (input.removeBeliefId) {
      nextBeliefs = nextBeliefs.filter((b) => b.id !== input.removeBeliefId);
    }
    if (input.addBelief && input.addBelief.statement.trim().length > 0) {
      nextBeliefs.push({
        id: `belief-${randomUUID().slice(0, 6)}`,
        statement: input.addBelief.statement.trim(),
        scope: input.addBelief.scope,
        testerId: input.addBelief.testerId,
        confidence: 0.9,
        supportingSessionIds: [],
        editedByHuman: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const nextDiscrepancies = current.discrepancies.map((d) =>
      input.resolveDiscrepancyId && d.id === input.resolveDiscrepancyId
        ? { ...d, status: "resolved" as const }
        : d,
    );

    const nextState: HumanPreferenceState = {
      ...current,
      version: current.version + 1,
      updatedAt: now,
      collectiveWeights: nextWeights,
      areaAffinity: nextAreaAffinity,
      beliefs: nextBeliefs,
      discrepancies: nextDiscrepancies,
    };

    await this.saveStateAndSnapshot(
      nextState,
      input.reason.trim() || "Manual human edit to preference model",
      "human-edit",
    );
    return nextState;
  }

  /**
   * Reverts the preference model to any earlier saved snapshot version.
   * Non-destructive: records the revert itself as the newest version in history.
   */
  async revertToVersion(
    targetVersion: number,
    reason?: string,
  ): Promise<HumanPreferenceState> {
    await mkdir(this.dir, { recursive: true });
    const snapshots = await this.listSnapshots();
    const match = snapshots.find((s) => s.version === targetVersion);
    if (!match) {
      throw new Error(
        `Snapshot version ${targetVersion} not found. Available versions: ${snapshots.map((s) => s.version).join(", ") || "none"}`,
      );
    }

    const current = await this.getState();
    const reverted: HumanPreferenceState = {
      ...structuredClone(match.state),
      version: current.version + 1,
      updatedAt: new Date().toISOString(),
    };

    await this.saveStateAndSnapshot(
      reverted,
      reason?.trim() || `Reverted preference model to v${targetVersion}`,
      "human-revert",
    );
    return reverted;
  }

  /**
   * Rebuilds individual tester profiles, collective weights (equal per-tester
   * contribution), area affinities (fitted ONLY on training split), independent
   * validation accuracy, and discrepancy investigations.
   */
  private async recomputeState(
    allSessions: readonly HumanPlaytestSession[],
    reason: string,
    actor: "system" | "human-edit" | "human-revert",
  ): Promise<HumanPreferenceState> {
    const prev = await this.getState();
    const now = new Date().toISOString();
    const completed = allSessions.filter(
      (s) => s.status === "completed" && s.unblindedChoice !== undefined,
    );

    const trainSessions = completed.filter((s) => s.split === "train");
    const validationSessions = completed.filter((s) => s.split === "validation");

    // 1. Build individual tester profiles (using train sessions for learning, all for counts)
    const byTester = new Map<string, HumanPlaytestSession[]>();
    for (const s of completed) {
      const list = byTester.get(s.testerId) ?? [];
      list.push(s);
      byTester.set(s.testerId, list);
    }

    const testers: Record<string, HumanTesterProfile> = {};
    for (const [testerId, tSessions] of byTester.entries()) {
      const latest = tSessions[tSessions.length - 1]!;
      const dimSums: Record<keyof DimensionRatings, number> = {
        enjoyment: 0,
        challenge: 0,
        fairness: 0,
        satisfaction: 0,
        pacing: 0,
        replayability: 0,
      };
      const dimCounts: Record<keyof DimensionRatings, number> = {
        enjoyment: 0,
        challenge: 0,
        fairness: 0,
        satisfaction: 0,
        pacing: 0,
        replayability: 0,
      };
      const dimWeights: Record<keyof DimensionRatings, number> = {
        ...DEFAULT_DIMENSION_WEIGHTS,
      };
      const areaScores: Record<string, { sum: number; count: number }> = {};

      for (const s of tSessions) {
        for (const key of DIMENSION_KEYS) {
          const val = s.ratings?.[key];
          if (typeof val === "number") {
            dimSums[key] += val;
            dimCounts[key] += 1;
            // Only learn weight emphasis from training split
            if (s.split === "train") {
              // Strong ratings (1 or 5) indicate dimensions the tester cares strongly about
              if (val >= 5) dimWeights[key] = clampWeight(dimWeights[key] + 0.08);
              else if (val <= 2) dimWeights[key] = clampWeight(dimWeights[key] + 0.12);
            }
          }
        }
        if (s.split === "train" && s.area) {
          const cur = areaScores[s.area] ?? { sum: 0, count: 0 };
          const delta =
            s.unblindedChoice === "experiment"
              ? 1
              : s.unblindedChoice === "baseline"
                ? -1
                : 0;
          cur.sum += delta;
          cur.count += 1;
          areaScores[s.area] = cur;
        }
      }

      const dimAvgs = {} as Record<keyof DimensionRatings, number>;
      for (const key of DIMENSION_KEYS) {
        dimAvgs[key] =
          dimCounts[key] > 0
            ? Number((dimSums[key] / dimCounts[key]).toFixed(2))
            : 0;
      }

      const preferredAreas: Record<string, number> = {};
      for (const [area, st] of Object.entries(areaScores)) {
        preferredAreas[area] = clampAffinity(st.sum / Math.max(1, st.count));
      }

      const topArea = Object.entries(preferredAreas).sort(
        (a, b) => b[1] - a[1],
      )[0];
      const tasteSummary = topArea
        ? `${latest.testerName} (${latest.testerRole}) — ${tSessions.length} session(s); strongest positive signal in "${topArea[0]}" (${topArea[1] >= 0 ? "+" : ""}${topArea[1]}).`
        : `${latest.testerName} (${latest.testerRole}) — ${tSessions.length} session(s) recorded.`;

      testers[testerId] = {
        testerId,
        displayName: latest.testerName,
        role: latest.testerRole,
        tasteSummary,
        sessionsCompleted: tSessions.length,
        dimensionAverages: dimAvgs,
        dimensionWeights: dimWeights,
        preferredAreas,
        updatedAt: now,
      };
    }

    // 2. Collective weights & area affinities: equal weight per distinct tester
    // so the project owner's volume cannot drown out other testers.
    const testerList = Object.values(testers);
    const collectiveWeights: Record<keyof DimensionRatings, number> = {
      ...DEFAULT_DIMENSION_WEIGHTS,
    };
    if (testerList.length > 0) {
      for (const key of DIMENSION_KEYS) {
        const avg =
          testerList.reduce((acc, t) => acc + t.dimensionWeights[key], 0) /
          testerList.length;
        collectiveWeights[key] = clampWeight(avg);
      }
    }

    const areaAffinity: Record<string, number> = {};
    const allAreas = new Set<string>();
    for (const t of testerList) {
      for (const area of Object.keys(t.preferredAreas)) allAreas.add(area);
    }
    for (const area of allAreas) {
      const contributing = testerList.filter(
        (t) => t.preferredAreas[area] !== undefined,
      );
      if (contributing.length > 0) {
        const avg =
          contributing.reduce(
            (acc, t) => acc + (t.preferredAreas[area] ?? 0),
            0,
          ) / contributing.length;
        areaAffinity[area] = clampAffinity(avg);
      }
    }

    // 3. Discrepancy investigation & unreliable metric detection
    const { discrepancies, unreliableMetrics } =
      investigateDiscrepancies(completed);

    // 4. Independent train vs. validation predictive accuracy
    const evalSplitAccuracy = (subset: HumanPlaytestSession[]): number | null => {
      const nonTie = subset.filter((s) => s.unblindedChoice !== "tie");
      if (nonTie.length === 0) return null;
      const hits = nonTie.filter(
        (s) => predictFromAreaAffinity(areaAffinity, s) === s.unblindedChoice,
      ).length;
      return Number((hits / nonTie.length).toFixed(3));
    };

    const comparable = completed.filter(
      (s) => s.agreedWithAutomation !== undefined,
    );
    const automationAgreementWithHuman =
      comparable.length > 0
        ? Number(
            (
              comparable.filter((s) => s.agreedWithAutomation === true).length /
              comparable.length
            ).toFixed(3),
          )
        : null;

    const validation: PreferenceModelValidationStats = {
      trainCount: trainSessions.length,
      validationCount: validationSessions.length,
      hasEnoughDataForSplit: validationSessions.length > 0,
      trainAgreementWithHuman: evalSplitAccuracy(trainSessions),
      validationAgreementWithHuman: evalSplitAccuracy(validationSessions),
      automationAgreementWithHuman,
      note:
        validationSessions.length > 0
          ? `Model fitted on ${trainSessions.length} training session(s) and evaluated out-of-sample on ${validationSessions.length} held-out human validation session(s).`
          : `Collected ${trainSessions.length} training session(s). Independent validation split activates automatically once 5+ sessions are recorded.`,
    };

    // 5. Preserve human-edited beliefs and synthesize/refresh evidence-backed beliefs
    const humanEditedBeliefs = prev.beliefs.filter(
      (b) => b.editedByHuman || b.id === "belief-voluntary-enjoyment",
    );
    const derivedBeliefs: DesignBelief[] = [];

    for (const [area, affinity] of Object.entries(areaAffinity)) {
      const supporting = trainSessions
        .filter((s) => s.area === area)
        .map((s) => s.id);
      if (supporting.length === 0) continue;
      const isCollective = testerList.length >= 2;
      if (affinity >= 0.3) {
        derivedBeliefs.push({
          id: `belief-area-pos-${area}`,
          statement: `Changes in "${area}" have generally improved voluntary enjoyment in blind A/B tests (affinity +${affinity}).`,
          scope: isCollective ? "collective" : "individual",
          testerId: isCollective ? undefined : testerList[0]?.testerId,
          confidence: Number(Math.min(0.9, 0.4 + supporting.length * 0.12).toFixed(2)),
          supportingSessionIds: supporting,
          createdAt: now,
          updatedAt: now,
        });
      } else if (affinity <= -0.3) {
        derivedBeliefs.push({
          id: `belief-area-neg-${area}`,
          statement: `Recent "${area}" experiments underperformed baseline in blind A/B tests (affinity ${affinity}); treat automated gains in this area cautiously.`,
          scope: isCollective ? "collective" : "individual",
          testerId: isCollective ? undefined : testerList[0]?.testerId,
          confidence: Number(Math.min(0.9, 0.4 + supporting.length * 0.12).toFixed(2)),
          supportingSessionIds: supporting,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    const distinctTesters = testerList.length;
    const representativenessWarning =
      distinctTesters === 0
        ? "No real human playtest sessions recorded yet."
        : distinctTesters === 1
          ? `Only 1 tester (${testerList[0]!.displayName}, role=${testerList[0]!.role}) has contributed ${completed.length} session(s). Do NOT assume one person's taste represents all players — invite additional testers to separate individual taste from broader human preferences.`
          : `Model aggregates ${completed.length} blind session(s) across ${distinctTesters} distinct human testers with equal per-tester weighting.`;

    const nextState: HumanPreferenceState = {
      version: prev.version + 1,
      updatedAt: now,
      ethicsGuardrail: ETHICS_GUARDRAIL_STATEMENT,
      representativenessWarning,
      collectiveWeights,
      areaAffinity,
      testers,
      beliefs: [...humanEditedBeliefs, ...derivedBeliefs],
      unreliableMetrics,
      discrepancies,
      validation,
    };

    await this.saveStateAndSnapshot(nextState, reason, actor);
    return nextState;
  }

  private async saveStateAndSnapshot(
    state: HumanPreferenceState,
    reason: string,
    actor: "system" | "human-edit" | "human-revert",
  ): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      this.statePath,
      JSON.stringify(state, null, 2) + "\n",
      "utf8",
    );

    const snapshots = await this.listSnapshots();
    snapshots.push({
      version: state.version,
      timestamp: state.updatedAt,
      reason,
      actor,
      state: structuredClone(state),
    });
    // Keep last 50 snapshots so history remains lightweight yet deeply reversible
    const trimmed = snapshots.slice(-50);
    await writeFile(
      this.snapshotsPath,
      JSON.stringify(trimmed, null, 2) + "\n",
      "utf8",
    );
  }
}
