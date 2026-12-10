import type {
  ExperimentEvaluator,
  TelemetryAnalyzer,
} from "../core/interfaces.js";
import type {
  DeltaDirection,
  EvaluationRecommendation,
  EvaluationReport,
  ExperimentRecord,
  MetricDelta,
} from "../core/types.js";
import { summarizeHumanFeedback } from "./feedback.js";
import { DefaultTelemetryAnalyzer } from "./metrics.js";

function classifyDirection(
  metricId: string,
  baselineVal: number,
  experimentVal: number,
): DeltaDirection {
  const delta = experimentVal - baselineVal;
  if (Math.abs(delta) < 1e-6) return "neutral";

  switch (metricId) {
    case "early_failure_rate":
      return delta < 0 ? "improved" : "regressed";
    case "tension_index":
      // Sweet spot around 0.45 - 0.75; moving closer to 0.6 is positive
      return Math.abs(experimentVal - 0.6) < Math.abs(baselineVal - 0.6)
        ? "improved"
        : "regressed";
    case "skill_differentiation_ratio":
      // Healthy skill differentiation > 1.25 without being absurd (> 4.0)
      if (experimentVal < 1.15 && baselineVal >= 1.15) return "regressed";
      if (experimentVal > baselineVal && experimentVal <= 3.5) return "improved";
      return "ambiguous";
    case "completion_rate":
      // Too easy (> 0.95) or too punishing (< 0.1) is undesirable
      if (experimentVal > 0.95 && baselineVal <= 0.95) return "regressed";
      if (experimentVal < 0.1 && baselineVal >= 0.1) return "regressed";
      return "ambiguous";
    default:
      return "ambiguous";
  }
}

/**
 * Evaluates an experiment against its baseline.
 *
 * Safeguards:
 * - Flags anti-patterns (e.g., trivializing difficulty or collapsing skill gap).
 * - Never auto-promotes an experiment into production; at most recommends
 *   `present_to_human` for human playtesting and judgment.
 * - When human feedback exists, human enjoyment takes precedence over proxy metrics.
 */
export class DefaultExperimentEvaluator implements ExperimentEvaluator {
  constructor(
    private readonly analyzer: TelemetryAnalyzer = new DefaultTelemetryAnalyzer(),
    private readonly minRunsForComparison = 3,
  ) {}

  evaluate(
    baseline: ExperimentRecord,
    experiment: ExperimentRecord,
  ): EvaluationReport {
    const baselineMetrics = this.analyzer.analyze(baseline.playtestRuns);
    const expMetrics = this.analyzer.analyze(experiment.playtestRuns);
    const humanFeedbackSummary = summarizeHumanFeedback(
      experiment.humanFeedback,
    );

    const baselineById = new Map(baselineMetrics.map((m) => [m.id, m]));
    const deltas: MetricDelta[] = expMetrics.map((expMetric) => {
      const baseMetric = baselineById.get(expMetric.id);
      const baseVal = baseMetric?.value ?? 0;
      const delta = Number((expMetric.value - baseVal).toFixed(4));
      const percentChange =
        Math.abs(baseVal) > 1e-6
          ? Number(((delta / Math.abs(baseVal)) * 100).toFixed(2))
          : null;

      return {
        metricId: expMetric.id,
        name: expMetric.name,
        baselineValue: baseVal,
        experimentValue: expMetric.value,
        delta,
        percentChange,
        direction: classifyDirection(expMetric.id, baseVal, expMetric.value),
        caveat: expMetric.caveat,
      };
    });

    const warnings: string[] = [];
    const expCompletion = expMetrics.find((m) => m.id === "completion_rate");
    if (expCompletion && expCompletion.value >= 0.95) {
      warnings.push(
        "Completion rate is >= 95% across personas — experiment may have made the game trivially easy.",
      );
    }

    const expSkill = expMetrics.find(
      (m) => m.id === "skill_differentiation_ratio",
    );
    if (expSkill && expSkill.value < 1.15) {
      warnings.push(
        "Skill differentiation between expert and novice personas is very low (< 1.15x) — check whether mastery depth was flattened.",
      );
    }

    let recommendation: EvaluationRecommendation;
    let rationale: string;

    if (
      baseline.playtestRuns.length < this.minRunsForComparison ||
      experiment.playtestRuns.length < this.minRunsForComparison
    ) {
      recommendation = "needs_more_runs";
      rationale = `Need at least ${this.minRunsForComparison} playtest runs for both baseline (${baseline.playtestRuns.length}) and experiment (${experiment.playtestRuns.length}) before comparing.`;
    } else if (humanFeedbackSummary.count > 0) {
      // Human enjoyment is the ultimate criterion.
      const avgEnjoy = humanFeedbackSummary.avgEnjoyment ?? 0;
      if (
        avgEnjoy >= 3.5 &&
        humanFeedbackSummary.preferredExperimentCount >=
          humanFeedbackSummary.preferredBaselineCount
      ) {
        recommendation = "present_to_human";
        rationale = `Human reviewers rated enjoyment ${avgEnjoy}/5 and preferred the experiment (${humanFeedbackSummary.preferredExperimentCount} vs ${humanFeedbackSummary.preferredBaselineCount} baseline). Candidate for broader human review.`;
      } else {
        recommendation = "reject";
        rationale = `Human feedback did not favor this experiment (avg enjoyment ${avgEnjoy}/5, preferred experiment ${humanFeedbackSummary.preferredExperimentCount} vs baseline ${humanFeedbackSummary.preferredBaselineCount}).`;
      }
    } else {
      const improvedCount = deltas.filter(
        (d) => d.direction === "improved",
      ).length;
      const regressedCount = deltas.filter(
        (d) => d.direction === "regressed",
      ).length;

      if (regressedCount > improvedCount || warnings.length >= 2) {
        recommendation = "reject";
        rationale = `Proxy signals show more regressions (${regressedCount}) than improvements (${improvedCount}) or multiple anti-pattern warnings.`;
      } else if (improvedCount > 0) {
        recommendation = "present_to_human";
        rationale = `Proxy signals show ${improvedCount} positive indicator(s) and ${regressedCount} regression(s). Ready for human playtesting to verify actual enjoyment.`;
      } else {
        recommendation = "inconclusive";
        rationale =
          "Proxy signals are neutral or ambiguous relative to baseline. Consider running additional personas or testing a bolder hypothesis.";
      }
    }

    const proxySummary =
      deltas
        .map((d) => {
          const pct =
            d.percentChange !== null
              ? ` (${d.percentChange >= 0 ? "+" : ""}${d.percentChange}%)`
              : "";
          return `${d.name}: ${d.baselineValue} -> ${d.experimentValue}${pct} [${d.direction}]`;
        })
        .join("; ") || "No proxy metrics computed.";

    return {
      experimentId: experiment.id,
      baselineId: baseline.id,
      evaluatedAt: new Date().toISOString(),
      baselineRunCount: baseline.playtestRuns.length,
      experimentRunCount: experiment.playtestRuns.length,
      proxyMetrics: expMetrics,
      deltas,
      proxySummary,
      humanFeedbackSummary,
      recommendation,
      rationale,
      warnings,
    };
  }
}
