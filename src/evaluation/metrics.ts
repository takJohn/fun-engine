import type { TelemetryAnalyzer } from "../core/interfaces.js";
import type { PlaytestRun, ProxyMetricResult } from "../core/types.js";

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function round(value: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Computes proxy gameplay metrics from PlaytestRuns.
 *
 * IMPORTANT: Every metric returned here is explicitly tagged `isProxy: true`
 * with a `caveat`. Automated metrics can flag obvious regressions or promising
 * signals (like early-death frustration or flattened skill expression), but
 * they never replace human enjoyment.
 */
export class DefaultTelemetryAnalyzer implements TelemetryAnalyzer {
  analyze(runs: PlaytestRun[]): ProxyMetricResult[] {
    if (runs.length === 0) {
      return [];
    }

    const avgDurationMs = mean(runs.map((r) => r.durationMs));
    const completionRate = mean(
      runs.map((r) => (r.outcome === "completed" ? 1 : 0)),
    );
    const earlyFailureRate = mean(
      runs.map((r) => (r.outcome === "failed" && r.durationMs < 10_000 ? 1 : 0)),
    );

    const scoredRuns = runs.filter((r) => typeof r.score === "number");
    const avgScore = mean(scoredRuns.map((r) => r.score ?? 0));

    // Skill differentiation: compare expert vs novice average scores if both exist
    const noviceScores = scoredRuns
      .filter((r) => r.personaId.includes("novice"))
      .map((r) => r.score ?? 0);
    const expertScores = scoredRuns
      .filter((r) => r.personaId.includes("expert"))
      .map((r) => r.score ?? 0);
    const skillRatio =
      noviceScores.length > 0 && expertScores.length > 0
        ? mean(expertScores) / Math.max(1, mean(noviceScores))
        : 1;

    // Near-miss / tension proxy: proportion of runs reporting near-miss events or high heat tension
    const tensionValues = runs
      .map((r) => r.rawMetrics.tensionIndex)
      .filter((v): v is number => typeof v === "number");
    const avgTension = tensionValues.length > 0 ? mean(tensionValues) : 0;

    // Agency / action variety proxy: distinct telemetry event types per run
    const avgEventVariety = mean(
      runs.map((r) => new Set(r.events.map((e) => e.type)).size),
    );

    return [
      {
        id: "avg_session_duration_ms",
        name: "Average Session Duration",
        value: round(avgDurationMs, 1),
        unit: "ms",
        proxyFor: "Pacing and survivability before failure or completion",
        caveat:
          "Longer sessions are not automatically more fun; tedious or overly easy loops also increase duration.",
        isProxy: true,
      },
      {
        id: "completion_rate",
        name: "Completion Rate",
        value: round(completionRate, 3),
        unit: "ratio",
        proxyFor: "Achievability across simulated personas",
        caveat:
          "100% completion can indicate trivial difficulty rather than satisfying challenge.",
        isProxy: true,
      },
      {
        id: "early_failure_rate",
        name: "Early Failure Rate (<10s)",
        value: round(earlyFailureRate, 3),
        unit: "ratio",
        proxyFor: "Unfair opening spikes or steep onboarding friction",
        caveat:
          "Some arcade games intentionally feature fast restarts; verify with human playtesters whether early deaths feel fair.",
        isProxy: true,
      },
      {
        id: "skill_differentiation_ratio",
        name: "Skill Differentiation (Expert / Novice)",
        value: round(skillRatio, 3),
        unit: "ratio",
        proxyFor: "Mastery depth and rewarding skill expression",
        caveat:
          "A very low ratio suggests trivialised skill; an extreme ratio can indicate punishing novice onboarding.",
        isProxy: true,
      },
      {
        id: "avg_score",
        name: "Average Score",
        value: round(avgScore, 2),
        proxyFor: "Scoring feedback and progression velocity",
        caveat:
          "Score inflation alone does not mean improved enjoyment; compare alongside tension and skill differentiation.",
        isProxy: true,
      },
      {
        id: "tension_index",
        name: "Risk-Reward Tension Index",
        value: round(avgTension, 3),
        unit: "0-1",
        proxyFor: "Exciting close calls and meaningful risk-reward decisions",
        caveat:
          "Simulated tension is an approximation; human players may experience high tension as either exhilarating or stressful.",
        isProxy: true,
      },
      {
        id: "event_variety",
        name: "Gameplay Event Variety",
        value: round(avgEventVariety, 2),
        unit: "distinct_events",
        proxyFor: "Breadth of mechanics engaged per session",
        caveat:
          "More distinct event types does not guarantee cohesion or clarity.",
        isProxy: true,
      },
    ];
  }
}
