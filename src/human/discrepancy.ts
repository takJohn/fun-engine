import { randomUUID } from "node:crypto";
import type {
  DiscrepancyInvestigation,
  HumanPlaytestSession,
  UnreliableMetricFlag,
} from "./types.js";

/**
 * Analyses completed human playtest sessions to detect consistent contradictions
 * between automated evaluations and actual human preferences, flag unreliable
 * proxy metrics, and open structured discrepancy investigations.
 *
 * Never dismisses human feedback; treats recurring mismatches as evidence that
 * automated metrics or critic criteria need investigation.
 */
export function investigateDiscrepancies(
  sessions: readonly HumanPlaytestSession[],
): {
  discrepancies: DiscrepancyInvestigation[];
  unreliableMetrics: UnreliableMetricFlag[];
} {
  const completed = sessions.filter(
    (s) => s.status === "completed" && s.unblindedChoice !== undefined,
  );
  const comparable = completed.filter(
    (s) =>
      s.automatedPrediction.predictedPreference !== "unknown" &&
      s.agreedWithAutomation !== undefined,
  );

  const discrepancies: DiscrepancyInvestigation[] = [];
  const unreliableMetrics: UnreliableMetricFlag[] = [];
  const now = new Date().toISOString();

  if (comparable.length === 0) {
    return { discrepancies, unreliableMetrics };
  }

  // 1. Check per-area contradictions
  const byArea = new Map<string, HumanPlaytestSession[]>();
  for (const s of comparable) {
    const area = s.area ?? "general";
    const list = byArea.get(area) ?? [];
    list.push(s);
    byArea.set(area, list);
  }

  for (const [area, areaSessions] of byArea.entries()) {
    const disagreements = areaSessions.filter((s) => s.agreedWithAutomation === false);
    if (
      disagreements.length >= 2 &&
      disagreements.length / areaSessions.length >= 0.5
    ) {
      const avgEnjoyment =
        disagreements.reduce((a, s) => a + (s.ratings?.enjoyment ?? 3), 0) /
        disagreements.length;
      const avgFairness =
        disagreements.reduce((a, s) => a + (s.ratings?.fairness ?? 3), 0) /
        disagreements.length;
      const avgPacing =
        disagreements.reduce((a, s) => a + (s.ratings?.pacing ?? 3), 0) /
        disagreements.length;

      const hypotheses: string[] = [
        `Automated critic disagreed with human players on ${disagreements.length}/${areaSessions.length} blind comparisons in "${area}".`,
      ];
      const suspectedMetrics: string[] = [];

      const autoPreferredExpButHumanRejected = disagreements.filter(
        (s) =>
          s.automatedPrediction.predictedPreference === "experiment" &&
          s.unblindedChoice === "baseline",
      ).length;
      const autoRejectedExpButHumanPreferred = disagreements.filter(
        (s) =>
          s.automatedPrediction.predictedPreference === "baseline" &&
          s.unblindedChoice === "experiment",
      ).length;

      if (autoPreferredExpButHumanRejected > 0) {
        hypotheses.push(
          `Automation favoured the experiment ${autoPreferredExpButHumanRejected}x while humans preferred baseline — proxy metrics (e.g., raw score or survival) may be rewarding easier or less exciting gameplay.`,
        );
        suspectedMetrics.push("score_mean", "survival_sec_mean");
      }
      if (autoRejectedExpButHumanPreferred > 0) {
        hypotheses.push(
          `Humans preferred the experiment ${autoRejectedExpButHumanPreferred}x despite automated rejection — sensory game feel, pacing (avg ${avgPacing.toFixed(1)}/5), or player agency may not be captured by current telemetry proxies.`,
        );
        suspectedMetrics.push("beginner_overload_rate", "hits_taken_mean");
      }
      if (avgFairness < 3.0) {
        hypotheses.push(
          `Low human fairness ratings (avg ${avgFairness.toFixed(1)}/5) indicate perceived unfairness not detected by automated hit counts.`,
        );
      }
      if (avgEnjoyment >= 4.0 && autoRejectedExpButHumanPreferred > 0) {
        hypotheses.push(
          `High voluntary enjoyment (avg ${avgEnjoyment.toFixed(1)}/5) suggests the critic is over-penalising exciting risk-reward tension.`,
        );
      }

      discrepancies.push({
        id: `disc-${area}-${randomUUID().slice(0, 6)}`,
        createdAt: now,
        gameId: areaSessions[0]!.gameId,
        scope: "area",
        subject: area,
        humanWinCount: areaSessions.filter(
          (s) => s.unblindedChoice === "experiment",
        ).length,
        automationDisagreementCount: disagreements.length,
        sampleSessionIds: disagreements.slice(-5).map((s) => s.id),
        hypotheses,
        suspectedUnreliableMetrics: [...new Set(suspectedMetrics)],
        recommendedAction: `Audit "${area}" experiments with qualitative playtest notes and down-weight suspected proxy metrics (${[...new Set(suspectedMetrics)].join(", ") || "telemetry proxies"}) until validation agreement improves.`,
        status: "open",
      });
    }
  }

  // 2. Check individual keyMetrics attached to automated predictions for unreliability
  const metricStats = new Map<
    string,
    { total: number; contradicted: number; humanPreferredLower: number }
  >();
  for (const s of comparable) {
    const metrics = s.automatedPrediction.keyMetrics ?? {};
    for (const [metric, delta] of Object.entries(metrics)) {
      if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0) {
        continue;
      }
      const stat = metricStats.get(metric) ?? {
        total: 0,
        contradicted: 0,
        humanPreferredLower: 0,
      };
      stat.total += 1;
      // Positive delta predicted experiment better; check if human disagreed
      const metricSuggestedExp = delta > 0;
      const humanChoseExp = s.unblindedChoice === "experiment";
      const humanChoseBase = s.unblindedChoice === "baseline";
      if (
        (metricSuggestedExp && humanChoseBase) ||
        (!metricSuggestedExp && humanChoseExp)
      ) {
        stat.contradicted += 1;
        if (metricSuggestedExp && humanChoseBase) {
          stat.humanPreferredLower += 1;
        }
      }
      metricStats.set(metric, stat);
    }
  }

  for (const [metric, st] of metricStats.entries()) {
    const rate = st.contradicted / Math.max(1, st.total);
    if (st.contradicted >= 2 && rate >= 0.5) {
      unreliableMetrics.push({
        metric,
        contradictionCount: st.contradicted,
        totalObservations: st.total,
        contradictionRate: Number(rate.toFixed(3)),
        directionNote:
          st.humanPreferredLower > st.contradicted / 2
            ? `Higher "${metric}" repeatedly correlated with humans preferring the other build.`
            : `Automated direction of "${metric}" frequently diverged from human blind choice.`,
        recommendation: `Treat "${metric}" as a low-reliability proxy until recalibrated against human validation feedback.`,
        flaggedAt: now,
      });
    }
  }

  // 3. Overall discrepancy check if >= 3 comparable sessions and agreement < 55%
  const totalDisagreements = comparable.filter(
    (s) => s.agreedWithAutomation === false,
  ).length;
  const agreementRate = 1 - totalDisagreements / comparable.length;
  if (comparable.length >= 3 && agreementRate < 0.55) {
    discrepancies.push({
      id: `disc-overall-${randomUUID().slice(0, 6)}`,
      createdAt: now,
      gameId: comparable[0]!.gameId,
      scope: "overall",
      subject: "overall_automated_critic",
      humanWinCount: comparable.filter(
        (s) => s.unblindedChoice === "experiment",
      ).length,
      automationDisagreementCount: totalDisagreements,
      sampleSessionIds: comparable
        .filter((s) => s.agreedWithAutomation === false)
        .slice(-5)
        .map((s) => s.id),
      hypotheses: [
        `Overall automated prediction agreement is only ${Math.round(agreementRate * 100)}% (${comparable.length - totalDisagreements}/${comparable.length} blind human comparisons).`,
        "Automated telemetry proxies are likely diverging from what human players feel as fun, fair, and satisfying.",
      ],
      suspectedUnreliableMetrics: unreliableMetrics.map((m) => m.metric),
      recommendedAction:
        "Review recent human moment notes and free-text explanations, calibrate critic weights, and avoid promoting experiments without human blind verification.",
      status: "open",
    });
  }

  return { discrepancies, unreliableMetrics };
}
