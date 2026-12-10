import { randomUUID } from "node:crypto";
import type { HumanFeedback, HumanFeedbackSummary } from "../core/types.js";

export interface CreateHumanFeedbackInput {
  experimentId: string;
  comparedAgainstId?: string;
  reviewerId: string;
  enjoymentRating: 1 | 2 | 3 | 4 | 5;
  fairnessRating: 1 | 2 | 3 | 4 | 5;
  satisfactionRating: 1 | 2 | 3 | 4 | 5;
  wouldReplay: boolean;
  preferredVariant?: "experiment" | "baseline" | "tie";
  notes: string;
  tags?: string[];
}

export function createHumanFeedback(
  input: CreateHumanFeedbackInput,
): HumanFeedback {
  return {
    id: `fb-${randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    ...input,
  };
}

export function summarizeHumanFeedback(
  entries: HumanFeedback[],
): HumanFeedbackSummary {
  if (entries.length === 0) {
    return {
      count: 0,
      avgEnjoyment: null,
      avgFairness: null,
      avgSatisfaction: null,
      replayRate: null,
      preferredExperimentCount: 0,
      preferredBaselineCount: 0,
      tieCount: 0,
    };
  }

  const avg = (vals: number[]) =>
    Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));

  return {
    count: entries.length,
    avgEnjoyment: avg(entries.map((e) => e.enjoymentRating)),
    avgFairness: avg(entries.map((e) => e.fairnessRating)),
    avgSatisfaction: avg(entries.map((e) => e.satisfactionRating)),
    replayRate: avg(entries.map((e) => (e.wouldReplay ? 1 : 0))),
    preferredExperimentCount: entries.filter(
      (e) => e.preferredVariant === "experiment",
    ).length,
    preferredBaselineCount: entries.filter(
      (e) => e.preferredVariant === "baseline",
    ).length,
    tieCount: entries.filter((e) => e.preferredVariant === "tie").length,
  };
}
