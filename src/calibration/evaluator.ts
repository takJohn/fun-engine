import {
  buildPreferenceModelFromHistory,
  DEFAULT_PREFERENCE_WEIGHTS,
} from "./store.js";
import type {
  DisagreementLesson,
  DisagreementRootCause,
  HumanDisagreementRecord,
  PreferenceChoice,
  PreferenceModelWeights,
  PredictiveAccuracyReport,
  WalkForwardPredictionItem,
} from "./types.js";

const ALL_ROOT_CAUSES: readonly DisagreementRootCause[] = [
  "misaligned_evaluation_criteria",
  "incorrect_weighting",
  "misinterpretation_of_telemetry",
  "game_identity_misunderstanding",
  "overemphasis_on_performance",
  "insufficient_subjective_enjoyment",
  "personal_preference_difference",
];

/**
 * Predicts whether a human will prefer `experiment`, `baseline`, or `tie`
 * from a blind metric snapshot using the given PreferenceModelWeights.
 */
export function predictPreferenceFromSnapshot(
  snap: NonNullable<HumanDisagreementRecord["metricSnapshot"]>,
  w: PreferenceModelWeights,
): PreferenceChoice {
  const scoreOne = (
    skillGap: number,
    begOverload: number,
    expRedZone: number,
    expHits: number,
    begHits: number,
  ) => {
    let pts = 0;
    if (skillGap >= 1.6 && skillGap <= 3.5) pts += 2.0 * w.skillSeparationWeight;
    else if (skillGap < 1.3) pts -= 3.0 * w.antiTrivializationWeight;

    if (begHits < 0.5) pts -= 2.0 * w.antiTrivializationWeight;
    else pts += (1 - begOverload) * 2.5 * w.beginnerOverloadWeight;

    if (expRedZone >= 0.22 && expRedZone <= 0.55) {
      pts += (1.2 + expRedZone) * w.redZoneEngagementWeight;
    } else if (expRedZone > 0.7) {
      pts -= 0.8 * w.antiTrivializationWeight;
    }

    if (expHits <= 1.2) pts += 1.0 * w.expertSurvivabilityWeight;
    else pts -= (expHits - 1.2) * 0.6 * w.expertSurvivabilityWeight;

    return pts;
  };

  const basePts = scoreOne(
    snap.baselineSkillGap,
    snap.baselineBegOverload,
    snap.baselineExpRedZone,
    snap.baselineExpHits,
    snap.baselineBegHits,
  );
  const expPts = scoreOne(
    snap.experimentSkillGap,
    snap.experimentBegOverload,
    snap.experimentExpRedZone,
    snap.experimentExpHits,
    snap.experimentBegHits,
  );

  const diff = expPts - basePts;
  if (diff > 0.2) return "experiment";
  if (diff < -0.2) return "baseline";
  return "tie";
}

/**
 * Temporal walk-forward evaluation on previously unseen human judgments:
 * For each recorded human judgment at time `t`, builds the preference model
 * using ONLY lessons from `0..t-1` (strictly unseen!) and measures whether
 * calibration improves prediction accuracy over the uncalibrated baseline.
 */
export function evaluateWalkForwardAccuracy(
  disagreements: HumanDisagreementRecord[],
  lessons: DisagreementLesson[],
): PredictiveAccuracyReport {
  const rootCauseCounts = Object.fromEntries(
    ALL_ROOT_CAUSES.map((c) => [c, 0]),
  ) as Record<DisagreementRootCause, number>;

  for (const l of lessons) {
    for (const rc of l.rootCauses) {
      rootCauseCounts[rc] = (rootCauseCounts[rc] ?? 0) + 1;
    }
  }

  const lessonByDisagreementId = new Map(
    lessons.map((l) => [l.disagreementId, l]),
  );

  const items: WalkForwardPredictionItem[] = [];
  const seenDisagreements: HumanDisagreementRecord[] = [];
  const seenLessons: DisagreementLesson[] = [];

  for (const rec of disagreements) {
    if (rec.metricSnapshot) {
      const priorModel = buildPreferenceModelFromHistory(
        seenDisagreements,
        seenLessons,
      );
      const uncalPred = predictPreferenceFromSnapshot(
        rec.metricSnapshot,
        DEFAULT_PREFERENCE_WEIGHTS,
      );
      const calPred = predictPreferenceFromSnapshot(
        rec.metricSnapshot,
        priorModel.weights,
      );

      items.push({
        disagreementId: rec.id,
        experimentId: rec.experimentId,
        humanJudgment: rec.humanJudgment,
        uncalibratedPrediction: uncalPred,
        calibratedPrediction: calPred,
        uncalibratedCorrect: uncalPred === rec.humanJudgment,
        calibratedCorrect: calPred === rec.humanJudgment,
        priorLessonsUsed: seenLessons.length,
      });
    }

    seenDisagreements.push(rec);
    const derived = lessonByDisagreementId.get(rec.id);
    if (derived) seenLessons.push(derived);
  }

  const n = items.length;
  const uncalibratedAccuracy =
    n > 0
      ? Number(
          (items.filter((i) => i.uncalibratedCorrect).length / n).toFixed(3),
        )
      : null;
  const calibratedAccuracy =
    n > 0
      ? Number(
          (items.filter((i) => i.calibratedCorrect).length / n).toFixed(3),
        )
      : null;
  const accuracyDelta =
    uncalibratedAccuracy !== null && calibratedAccuracy !== null
      ? Number((calibratedAccuracy - uncalibratedAccuracy).toFixed(3))
      : null;

  const honestCaveat =
    n === 0
      ? "No real human judgments with metric snapshots recorded yet. Log real human disagreements/verdicts to measure predictive accuracy honestly."
      : n < 5
        ? `Only ${n} real unseen comparison(s) recorded so far — treat accuracy percentages as preliminary until 10+ real human comparisons are logged.`
        : `Evaluated across ${n} real unseen walk-forward comparisons (using strictly prior lessons at each step).`;

  return {
    evaluatedAt: new Date().toISOString(),
    totalRealHumanJudgments: disagreements.length,
    evaluableUnseenCases: n,
    uncalibratedAccuracy,
    calibratedAccuracy,
    accuracyDelta,
    rootCauseCounts,
    items,
    honestCaveat,
  };
}
