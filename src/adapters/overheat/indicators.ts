import type { PlaytestRun, TelemetryEvent } from "../../core/types.js";
import type {
  EvaluationDimensionId,
  MeasuredIndicator,
} from "../../evaluation/dimensions.js";
import type { PopulationRunReport } from "../../players/types.js";

export interface OverheatIndicatorBundle {
  byDimension: Record<EvaluationDimensionId, MeasuredIndicator[]>;
  summaryStats: {
    totalRunsAnalyzed: number;
    totalEventsAnalyzed: number;
    totalDamageEvents: number;
    highDensityDamageEvents: number;
    damageClustersWithin4s: number;
    healthRecoveredCount: number;
    totalKills: number;
    redZoneKills: number;
    inactivityGapsOver3s: number;
    distinctEnemyTypes: string[];
    peakBulletCount: number;
    avgOverheatResponseSec: number | null;
    totalAudioSfxEvents: number;
    distinctAudioSfxTypes: string[];
    audioClipEvents: number;
    audioBgmTransitions: number;
  };
}

function shannonEntropy(counts: number[]): number {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let h = 0;
  for (const c of counts) {
    if (c <= 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return Number(h.toFixed(3));
}

function round(n: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

/**
 * Extracts all 12 OVERHEAT-specific gameplay quality indicators from recorded
 * telemetry runs and controlled population studies, organized across the 8
 * independent evaluation dimensions.
 */
export function extractOverheatIndicators(input: {
  runs: PlaytestRun[];
  populations: PopulationRunReport[];
}): OverheatIndicatorBundle {
  const allEvents: TelemetryEvent[] = input.runs.flatMap((r) => r.events);

  // Track bullet counts from movement_sample to estimate density at damage timestamps
  let totalDamageEvents = 0;
  let highDensityDamageEvents = 0;
  let damageClustersWithin4s = 0;
  let healthRecoveredCount = 0;
  let totalKills = 0;
  let redZoneKills = 0;
  let totalGrazes = 0;
  let totalShoulderShots = 0;
  let totalOverheatSpecials = 0;
  let inactivityGapsOver3s = 0;
  let peakBulletCount = 0;
  let totalDurationSec = 0;
  let totalAudioSfxEvents = 0;
  let audioClipEvents = 0;
  let audioBgmTransitions = 0;
  const audioSfxTypes = new Set<string>();
  const enemyTypeCounts = new Map<string, number>();
  const overheatResponseDelays: number[] = [];

  for (const run of input.runs) {
    totalDurationSec += Math.max(1, run.durationMs / 1000);
    let lastBulletCount = 0;
    let lastDamageTimeSec = -999;
    let lastActionMs = 0;
    let lastOverheatReadySec: number | null = null;

    for (const ev of run.events) {
      if (ev.type === "movement_sample") {
        const bc = Number(ev.payload.enemyBulletsCount ?? 0);
        lastBulletCount = bc;
        if (bc > peakBulletCount) peakBulletCount = bc;
      } else if (ev.type === "damage_taken") {
        totalDamageEvents++;
        if (lastBulletCount >= 14) highDensityDamageEvents++;
        const st = Number(ev.payload.stageTime ?? ev.timestampMs / 1000);
        if (st - lastDamageTimeSec <= 4.0) damageClustersWithin4s++;
        lastDamageTimeSec = st;
      } else if (ev.type === "health_recovered") {
        healthRecoveredCount++;
      } else if (ev.type === "enemy_killed") {
        totalKills++;
        if (ev.payload.isRedZone) redZoneKills++;
        if (ev.timestampMs - lastActionMs > 3000 && lastActionMs > 0) {
          inactivityGapsOver3s++;
        }
        lastActionMs = ev.timestampMs;
      } else if (ev.type === "enemy_spawned") {
        const t = String(ev.payload.enemyType ?? "Unknown");
        enemyTypeCounts.set(t, (enemyTypeCounts.get(t) ?? 0) + 1);
      } else if (ev.type === "graze") {
        totalGrazes++;
      } else if (ev.type === "weapon_shoulder") {
        totalShoulderShots++;
      } else if (ev.type === "audio_sfx") {
        totalAudioSfxEvents++;
        if (ev.payload.sfx) audioSfxTypes.add(String(ev.payload.sfx));
      } else if (ev.type === "audio_clip") {
        audioClipEvents++;
      } else if (ev.type === "audio_bgm_mode") {
        audioBgmTransitions++;
      } else if (ev.type === "overheat_ready") {
        lastOverheatReadySec = Number(
          ev.payload.stageTime ?? ev.timestampMs / 1000,
        );
      } else if (ev.type === "overheat_special_triggered") {
        totalOverheatSpecials++;
        const st = Number(ev.payload.stageTime ?? ev.timestampMs / 1000);
        if (lastOverheatReadySec !== null && st >= lastOverheatReadySec) {
          overheatResponseDelays.push(st - lastOverheatReadySec);
          lastOverheatReadySec = null;
        }
      }
    }
  }

  const totalMinutes = Math.max(0.1, totalDurationSec / 60);
  const redZoneKillSharePct =
    totalKills > 0 ? round((redZoneKills / totalKills) * 100, 1) : 0;
  const highDensityDamagePct =
    totalDamageEvents > 0
      ? round((highDensityDamageEvents / totalDamageEvents) * 100, 1)
      : 0;
  const damageClusterPct =
    totalDamageEvents > 0
      ? round((damageClustersWithin4s / totalDamageEvents) * 100, 1)
      : 0;
  const recoveryRatio =
    totalDamageEvents > 0
      ? round(healthRecoveredCount / totalDamageEvents, 2)
      : 0;
  const enemyEntropy = shannonEntropy([...enemyTypeCounts.values()]);
  const avgOverheatResponseSec =
    overheatResponseDelays.length > 0
      ? round(
          overheatResponseDelays.reduce((a, b) => a + b, 0) /
            overheatResponseDelays.length,
          2,
        )
      : null;

  // Pull cross-profile metrics from the richest population studies
  const bestPop =
    [...input.populations].sort(
      (a, b) =>
        b.profiles.length * b.attemptsPerProfile -
        a.profiles.length * a.attemptsPerProfile,
    )[0];
  const bestBrowserPop = [...input.populations]
    .filter((p) => p.mode === "browser")
    .sort(
      (a, b) =>
        b.profiles.length * b.attemptsPerProfile -
        a.profiles.length * a.attemptsPerProfile,
    )[0];

  const popForSkill = bestBrowserPop ?? bestPop;
  const beg = popForSkill?.profiles.find((p) => p.profileId === "beginner");
  const exp = popForSkill?.profiles.find((p) => p.profileId === "expert");
  const agg = bestPop?.profiles.find((p) => p.profileId === "aggressive");
  const cau = bestPop?.profiles.find((p) => p.profileId === "cautious");
  const expl = bestPop?.profiles.find((p) => p.profileId === "exploratory");

  const skillScoreRatio =
    exp && beg ? round(exp.score.mean / Math.max(1, beg.score.mean), 2) : 0;
  const scoreStat = popForSkill?.statisticalComparisons?.find(
    (s) =>
      s.groupA === "expert" && s.groupB === "beginner" && s.metric === "score",
  );

  // Strategy viability: ratio of cautious vs aggressive scores (closer to 1 = multiple viable styles)
  const strategyViabilityRatio =
    agg && cau
      ? round(
          Math.min(agg.score.mean, cau.score.mean) /
            Math.max(1, Math.max(agg.score.mean, cau.score.mean)),
          2,
        )
      : 0;

  const byDimension: Record<EvaluationDimensionId, MeasuredIndicator[]> = {
    challenge_and_fairness: [
      {
        id: "high_density_damage_share",
        name: "High-Density Bullet Damage Share (>=14 bullets)",
        value: highDensityDamagePct,
        unit: "%",
        meaning:
          "Approximates how often hits occur during dense bullet walls (potentially feeling unavoidable) vs. open space (avoidable).",
        limitation:
          "Requires video inspection to verify whether a true safe gap existed during high-density hits.",
        isProxy: true,
      },
      {
        id: "expert_vs_beginner_hits",
        name: "Expert vs. Beginner Hits Taken",
        value:
          exp && beg
            ? `${exp.hitsTaken.mean.toFixed(1)} vs ${beg.hitsTaken.mean.toFixed(1)}`
            : "n/a",
        meaning:
          "Tests whether skillful dodging measurably avoids damage that hits less skilled players.",
        limitation:
          "Zero hits for experts on short runs does not guarantee later bosses feel fair.",
        isProxy: true,
      },
      {
        id: "graze_rate_per_min",
        name: "Skillful Graze Rate",
        value: round(totalGrazes / totalMinutes, 1),
        unit: "grazes/min",
        meaning:
          "Frequency of close-call bullet grazes (within 8px), indicating active micro-dodging opportunities.",
        limitation:
          "Accidental near-misses also register as grazes.",
        isProxy: true,
      },
    ],
    meaningful_decisions: [
      {
        id: "red_zone_kill_share",
        name: "Red Zone (2x Risk-Reward) Kill Share",
        value: redZoneKillSharePct,
        unit: "%",
        meaning:
          "Proportion of enemy kills scored while operating in the 80–100% Red Zone.",
        limitation:
          "High Red Zone share could occur automatically if heat builds too easily without trade-offs.",
        isProxy: true,
      },
      {
        id: "overheat_special_cadence",
        name: "Overheat Special Activation Rate",
        value: round(totalOverheatSpecials / totalMinutes, 2),
        unit: "specials/min",
        meaning:
          "How regularly players earn and deploy their 100% Overheat Special.",
        limitation:
          "Does not distinguish clutch defensive bullet-cancels from thoughtless immediate activation.",
        isProxy: true,
      },
      {
        id: "shoulder_weapon_cadence",
        name: "Shoulder Weapon Usage Rate",
        value: round(totalShoulderShots / totalMinutes, 1),
        unit: "uses/min",
        meaning:
          "Engagement with secondary heavy weapons alongside primary fire.",
        limitation:
          "Frequent firing on cooldown does not prove tactical target selection.",
        isProxy: true,
      },
    ],
    game_feel: [
      {
        id: "movement_efficiency",
        name: "Expert Movement Smoothness",
        value:
          exp?.movementEfficiency?.mean !== undefined
            ? round(exp.movementEfficiency.mean * 100, 1)
            : "n/a",
        unit: "%",
        meaning:
          "Ratio of purposeful movement to jittery direction reversals during combat.",
        limitation:
          "Cannot capture tactile joy, audio punch, hitstop feel, or visual satisfaction.",
        isProxy: true,
      },
      {
        id: "overheat_cue_response",
        name: "Overheat Ready -> Activation Lag",
        value: avgOverheatResponseSec ?? "n/a",
        unit: avgOverheatResponseSec !== null ? "sec" : undefined,
        meaning:
          "Time elapsed between reaching 100% Overheat Ready and activating the special.",
        limitation:
          "Longer lag can mean intentional 2x Red Zone surfing OR an unclear HUD cue.",
        isProxy: true,
      },
      {
        id: "audio_sfx_variety",
        name: "Audio SFX Variety & Density",
        value:
          totalAudioSfxEvents > 0
            ? `${audioSfxTypes.size} types (${round(totalAudioSfxEvents / Math.max(1, totalDurationSec), 1)}/s)`
            : "not captured",
        meaning:
          "Distinct Web Audio SFX triggered and trigger density (detects silence, missing cues, or audio spam/fatigue).",
        limitation:
          "Measures technical SFX presence and density, not subjective aesthetic punch.",
        isProxy: true,
      },
      {
        id: "audio_clipping_events",
        name: "Audio Peak Clipping Events",
        value: audioClipEvents,
        unit: "clips",
        meaning:
          "Web Audio AnalyserNode samples hitting peak >= 0.98 (detects distortion/over-compression).",
        limitation:
          "Zero clipping indicates clean technical mixing, not necessarily exciting sound design.",
        isProxy: true,
      },
    ],
    pacing_and_flow: [
      {
        id: "inactivity_gaps",
        name: "Combat Lulls (>3s without kill)",
        value: inactivityGapsOver3s,
        unit: "gaps",
        meaning:
          "Counts stretches longer than 3 seconds without enemy kills during active gameplay.",
        limitation:
          "Brief breathers before boss entrances can improve pacing rather than hurt it.",
        isProxy: true,
      },
      {
        id: "peak_bullet_density",
        name: "Peak Simultaneous Enemy Bullets",
        value: peakBulletCount,
        unit: "bullets",
        meaning:
          "Highest on-screen bullet density observed across recorded runs (measures climax intensity).",
        limitation:
          "High bullet counts can feel exhilarating in a climax or overwhelming if poorly telegraphed.",
        isProxy: true,
      },
    ],
    replayability_and_depth: [
      {
        id: "strategy_viability_ratio",
        name: "Aggressive vs. Cautious Viability Ratio",
        value: strategyViabilityRatio,
        unit: "0-1",
        meaning:
          "How close Aggressive and Cautious personalities perform (closer to 1.0 = multiple viable playstyles).",
        limitation:
          "Only measures two scripted archetypes; human strategic variety is much broader.",
        isProxy: true,
      },
      {
        id: "skill_ceiling_ratio",
        name: "Mastery Gap (Expert / Beginner Score)",
        value: `${skillScoreRatio}x${scoreStat ? ` (d=${scoreStat.cohensD})` : ""}`,
        meaning:
          "Measures how strongly the scoring and combat systems reward mastery.",
        limitation:
          "Score multipliers can inflate mastery gaps even if core mechanics lack depth.",
        isProxy: true,
      },
    ],
    accessibility_and_learnability: [
      {
        id: "beginner_overload_rate",
        name: "Beginner Cognitive Overload Rate",
        value: beg ? round(beg.overloadRate.mean * 100, 1) : "n/a",
        unit: "%",
        meaning:
          "Percentage of ticks where visible threats exceed a beginner's 2-threat tracking limit.",
        limitation:
          "Parameterized threat cap is an approximation of human attention.",
        isProxy: true,
      },
      {
        id: "learning_familiarity_gain",
        name: "Beginner Pattern Familiarity Gain",
        value: beg ? `+${beg.learningFamiliarityDelta.toFixed(3)}` : "n/a",
        meaning:
          "Growth in enemy pattern recognition across repeated attempts.",
        limitation:
          "Reflects repeated exposure rather than genuine human tutorial comprehension.",
        isProxy: true,
      },
    ],
    creativity_and_emergence: [
      {
        id: "exploratory_spatial_coverage",
        name: "Exploratory vs. Cautious Screen Coverage",
        value:
          expl && cau
            ? `${expl.spatialCoverage.mean.toFixed(1)} vs ${cau.spatialCoverage.mean.toFixed(1)} cells`
            : "n/a",
        meaning:
          "Indicates whether the arena supports roaming and unconventional positioning.",
        limitation:
          "Spatial roaming does not prove emergent mechanic interactions; requires human playtesting.",
        isProxy: true,
      },
    ],
    frustration_and_repetition: [
      {
        id: "damage_cluster_rate",
        name: "Rapid Damage Clustering (<=4s apart)",
        value: damageClusterPct,
        unit: "%",
        meaning:
          "Fraction of hits taken within 4 seconds of a previous hit (proxy for frustrating death spirals / difficulty spikes).",
        limitation:
          "Does not separate player panic after a mistake from unavoidable enemy bursts.",
        isProxy: true,
      },
      {
        id: "health_recovery_ratio",
        name: "Health Recovery per Damage Taken",
        value: recoveryRatio,
        unit: "heals/hit",
        meaning:
          "Measures whether players get meaningful recovery opportunities after taking hits.",
        limitation:
          "Too many heals can erase tension; too few can make mistakes feel unrecoverable.",
        isProxy: true,
      },
      {
        id: "enemy_encounter_diversity",
        name: "Enemy Encounter Diversity (Shannon H)",
        value: `${enemyEntropy} (${enemyTypeCounts.size} types)`,
        meaning:
          "Entropy of enemy archetypes encountered across runs (lower values indicate repetitive encounters).",
        limitation:
          "Short 45s runs only reach Phase 1–2, understating full-stage enemy variety.",
        isProxy: true,
      },
    ],
  };

  return {
    byDimension,
    summaryStats: {
      totalRunsAnalyzed: input.runs.length,
      totalEventsAnalyzed: allEvents.length,
      totalDamageEvents,
      highDensityDamageEvents,
      damageClustersWithin4s,
      healthRecoveredCount,
      totalKills,
      redZoneKills,
      inactivityGapsOver3s,
      distinctEnemyTypes: [...enemyTypeCounts.keys()],
      peakBulletCount,
      avgOverheatResponseSec,
      totalAudioSfxEvents,
      distinctAudioSfxTypes: [...audioSfxTypes],
      audioClipEvents,
      audioBgmTransitions,
    },
  };
}
