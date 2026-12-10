import {
  CriticCalibrationStore,
  DEFAULT_PREFERENCE_WEIGHTS,
} from "../calibration/store.js";
import type {
  DisagreementLesson,
  PreferenceModelWeights,
} from "../calibration/types.js";
import type { LLMProvider } from "../core/interfaces.js";
import type { HumanFeedbackStore } from "../human/store.js";
import type { PopulationRunReport } from "../players/types.js";
import type { BlindCriticVerdict, BlindVariantPayload } from "./types.js";

const BLIND_CRITIC_SYSTEM_PROMPT = `You are an independent Game Critic evaluating two anonymized versions of a game: "Variant A" and "Variant B".
You DO NOT know which variant is the baseline and which is experimental.
Rules:
- NEVER prefer a variant merely because it is easier, has higher raw scores, or 0 hits for beginners.
- Value genuine skill expression (Expert > Intermediate > Beginner), fair challenge (Experts avoid most hits while Beginners still learn), meaningful risk-reward (Red Zone & strategy viability), and reduced frustration (lower beginner cognitive overload without collapsing skill depth).
- Explicitly report improvements, regressions, trade-offs, and uncertainties.
- Return strict JSON: { "blindPreference": "A"|"B"|"tie", "improvements": string[], "regressions": string[], "tradeOffs": string[], "uncertainties": string[], "rationale": string }.`;

function toBlindPayload(
  label: "A" | "B",
  pop: PopulationRunReport,
): BlindVariantPayload {
  const beg = pop.profiles.find((p) => p.profileId === "beginner");
  const exp = pop.profiles.find((p) => p.profileId === "expert");
  const skillGapRatio =
    beg && exp ? Number((exp.score.mean / Math.max(1, beg.score.mean)).toFixed(2)) : 1;

  return {
    label,
    summaryByProfile: pop.profiles.map((p) => ({
      profileId: p.profileId,
      skillTier: p.skillTier,
      scoreMean: Math.round(p.score.mean),
      scoreStdDev: Math.round(p.score.stdDev),
      survivalMean: Number(p.survivalSec.mean.toFixed(1)),
      hitsMean: Number(p.hitsTaken.mean.toFixed(2)),
      overloadMean: Number(p.overloadRate.mean.toFixed(3)),
      redZoneMean: Number(p.redZoneRatio.mean.toFixed(3)),
      movementEfficiencyMean: Number(p.movementEfficiency.mean.toFixed(3)),
      spatialCoverageMean: Number(p.spatialCoverage.mean.toFixed(1)),
    })),
    skillGapRatio,
    allChecksPassed: pop.allDifferentiationChecksPassed,
  };
}

/**
 * Independent Blind Game Critic Role.
 *
 * Evaluates Variant A vs Variant B WITHOUT knowing which is baseline and which
 * is the experiment. The Coordinator unblinds the preference afterward.
 */
export class BlindGameCriticRole {
  readonly roleName = "Blind Game Critic";

  constructor(
    private readonly llm: LLMProvider,
    private readonly calibrationStore?: CriticCalibrationStore,
    private readonly humanFeedbackStore?: HumanFeedbackStore,
  ) {}

  get providerLabel(): string {
    return `${this.llm.name}/${this.llm.model}`;
  }

  async compareBlind(input: {
    baselinePop: PopulationRunReport;
    experimentPop: PopulationRunReport;
    seed: number;
    allowLLMCall: boolean;
    area?: string;
    targetVariable?: string;
  }): Promise<{ verdict: BlindCriticVerdict; usedLLM: boolean }> {
    // Phase 4.5: Retrieve relevant lessons & calibrated preference weights BEFORE evaluating
    let weights: PreferenceModelWeights = { ...DEFAULT_PREFERENCE_WEIGHTS };
    let relevantLessons: DisagreementLesson[] = [];
    const calibrationNotes: string[] = [];

    if (this.calibrationStore) {
      const prefModel = await this.calibrationStore.getPreferenceModel();
      weights = prefModel.weights;
      relevantLessons = await this.calibrationStore.retrieveRelevantLessons({
        gameId: input.baselinePop.gameId,
        area: input.area,
        targetVariable: input.targetVariable,
        query: `${input.area ?? ""} ${input.targetVariable ?? ""}`,
        topK: 4,
      });
      if (relevantLessons.length > 0) {
        calibrationNotes.push(
          `Consulted ${relevantLessons.length} prior human disagreement lesson(s) before blind evaluation.`,
        );
      }
    }

    if (this.humanFeedbackStore) {
      const humanState = await this.humanFeedbackStore.getState();
      if (humanState.unreliableMetrics.length > 0) {
        calibrationNotes.push(
          `Phase 5 human feedback flagged unreliable proxy metric(s): ${humanState.unreliableMetrics.map((m) => m.metric).join(", ")} — treat automated telemetry cautiously.`,
        );
      }
      if (
        input.area &&
        humanState.areaAffinity[input.area] !== undefined &&
        Math.abs(humanState.areaAffinity[input.area]!) >= 0.3
      ) {
        const aff = humanState.areaAffinity[input.area]!;
        calibrationNotes.push(
          `Prior blind human A/B tests in "${input.area}" showed ${aff > 0 ? "positive" : "negative"} affinity (${aff > 0 ? "+" : ""}${aff}).`,
        );
      }
    }

    const appliedLessonIds = relevantLessons.map((l) => l.id);
    const independentChallenge = relevantLessons.find(
      (l) => l.inconsistencyNote,
    )?.inconsistencyNote;

    // Deterministically randomize which slot (A or B) holds the experiment
    const experimentIsA = (input.seed & 1) === 0;
    const experimentWasLabel: "A" | "B" = experimentIsA ? "A" : "B";
    const variantA = toBlindPayload(
      "A",
      experimentIsA ? input.experimentPop : input.baselinePop,
    );
    const variantB = toBlindPayload(
      "B",
      experimentIsA ? input.baselinePop : input.experimentPop,
    );

    if (input.allowLLMCall && this.llm.name !== "mock") {
      try {
        const res = await this.llm.complete({
          messages: [
            { role: "system", content: BLIND_CRITIC_SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify(
                {
                  variantA,
                  variantB,
                  priorHumanLessons: relevantLessons.map((l) => ({
                    scope: l.scope,
                    rootCauses: l.rootCauses,
                    revisedAssumption: l.revisedAssumption,
                  })),
                  guidance:
                    "Use priorHumanLessons to calibrate your weighting and understanding of this game's identity, while keeping independent judgement and distinguishing personal preference from general design principles.",
                },
                null,
                2,
              ),
            },
          ],
          responseFormat: "json",
          temperature: 0.3,
        });
        const parsed = JSON.parse(res.content) as {
          blindPreference?: "A" | "B" | "tie";
          improvements?: string[];
          regressions?: string[];
          tradeOffs?: string[];
          uncertainties?: string[];
          rationale?: string;
        };
        const blindPref =
          parsed.blindPreference === "A" || parsed.blindPreference === "B"
            ? parsed.blindPreference
            : "tie";
        const unblinded =
          blindPref === "tie"
            ? "tie"
            : blindPref === experimentWasLabel
              ? "experiment"
              : "baseline";

        return {
          verdict: {
            blindPreference: blindPref,
            unblindedPreference: unblinded,
            experimentWasLabel,
            criticProvider: this.llm.name,
            criticModel: this.llm.model,
            improvements: parsed.improvements ?? [],
            regressions: parsed.regressions ?? [],
            tradeOffs: parsed.tradeOffs ?? [],
            uncertainties: parsed.uncertainties ?? [
              "Automated proxy comparison cannot measure human audiovisual delight.",
            ],
            rationale: parsed.rationale ?? "Blind LLM critic comparison.",
            appliedLessonIds,
            calibrationNotes,
            independentChallenge,
          },
          usedLLM: true,
        };
      } catch {
        // Fall through to deterministic blind evaluator
      }
    }

    // Deterministic blind comparator using calibrated PreferenceModelWeights
    // (symmetric: cannot tell A from B; bounded weights prevent sycophancy!)
    const scoreVariant = (v: BlindVariantPayload) => {
      const beg = v.summaryByProfile.find((p) => p.profileId === "beginner");
      const mid = v.summaryByProfile.find((p) => p.profileId === "intermediate");
      const exp = v.summaryByProfile.find((p) => p.profileId === "expert");
      const agg = v.summaryByProfile.find((p) => p.profileId === "aggressive");
      const cau = v.summaryByProfile.find((p) => p.profileId === "cautious");

      let points = 0;
      if (v.skillGapRatio >= 1.6 && v.skillGapRatio <= 3.5) {
        points += 2.0 * weights.skillSeparationWeight;
      } else if (v.skillGapRatio < 1.3) {
        points -= 3.0 * weights.antiTrivializationWeight;
      }

      if (v.allChecksPassed) points += 1.5;
      else points -= 2.5;

      if (beg) {
        if (beg.hitsMean < 0.5) points -= 2.0 * weights.antiTrivializationWeight;
        else points += (1 - beg.overloadMean) * 2.5 * weights.beginnerOverloadWeight;
      }

      if (exp) {
        const rz = exp.redZoneMean;
        if (rz >= 0.22 && rz <= 0.55) {
          points += (1.2 + rz) * weights.redZoneEngagementWeight;
        } else if (rz > 0.7) {
          points -= 0.8 * weights.antiTrivializationWeight;
        }
        if (exp.hitsMean <= 1.2) points += 1.0 * weights.expertSurvivabilityWeight;
        else points -= (exp.hitsMean - 1.2) * 0.6 * weights.expertSurvivabilityWeight;
      }

      if (mid && beg) {
        if (mid.scoreMean > beg.scoreMean && mid.survivalMean >= beg.survivalMean) {
          points += 0.8;
        }
      }

      if (agg && cau) {
        const ratio =
          Math.min(agg.scoreMean, cau.scoreMean) /
          Math.max(1, Math.max(agg.scoreMean, cau.scoreMean));
        points += ratio * 1.2 * weights.strategyViabilityWeight;
      }

      return Number(points.toFixed(3));
    };

    const scoreA = scoreVariant(variantA);
    const scoreB = scoreVariant(variantB);
    const diff = Number((scoreA - scoreB).toFixed(3));

    const blindPreference: "A" | "B" | "tie" =
      diff > 0.2 ? "A" : diff < -0.2 ? "B" : "tie";
    const unblindedPreference: "experiment" | "baseline" | "tie" =
      blindPreference === "tie"
        ? "tie"
        : blindPreference === experimentWasLabel
          ? "experiment"
          : "baseline";

    // Compute clear improvements/regressions/trade-offs between experiment & baseline
    const expV = experimentIsA ? variantA : variantB;
    const baseV = experimentIsA ? variantB : variantA;
    const improvements: string[] = [];
    const regressions: string[] = [];
    const tradeOffs: string[] = [];

    const expBeg = expV.summaryByProfile.find((p) => p.profileId === "beginner");
    const baseBeg = baseV.summaryByProfile.find((p) => p.profileId === "beginner");
    const expExp = expV.summaryByProfile.find((p) => p.profileId === "expert");
    const baseExp = baseV.summaryByProfile.find((p) => p.profileId === "expert");

    if (expBeg && baseBeg) {
      const ovDelta = Number(((expBeg.overloadMean - baseBeg.overloadMean) * 100).toFixed(1));
      if (ovDelta <= -3) {
        improvements.push(`Beginner cognitive overload dropped by ${Math.abs(ovDelta)}% (${Math.round(baseBeg.overloadMean * 100)}% → ${Math.round(expBeg.overloadMean * 100)}%).`);
      } else if (ovDelta >= 3) {
        regressions.push(`Beginner cognitive overload increased by +${ovDelta}% (${Math.round(baseBeg.overloadMean * 100)}% → ${Math.round(expBeg.overloadMean * 100)}%).`);
      }
      if (expBeg.hitsMean < 0.5) {
        regressions.push("Beginner hits dropped near zero — risk of trivializing early challenge.");
      }
    }

    if (expExp && baseExp) {
      const rzDelta = Number(((expExp.redZoneMean - baseExp.redZoneMean) * 100).toFixed(1));
      if (rzDelta >= 3 && expExp.redZoneMean <= 0.6) {
        improvements.push(`Expert Red Zone engagement rose +${rzDelta}% (${Math.round(baseExp.redZoneMean * 100)}% → ${Math.round(expExp.redZoneMean * 100)}%).`);
      } else if (rzDelta <= -3) {
        regressions.push(`Expert Red Zone engagement dropped ${rzDelta}% (${Math.round(baseExp.redZoneMean * 100)}% → ${Math.round(expExp.redZoneMean * 100)}%).`);
      }
      if (expExp.hitsMean > baseExp.hitsMean + 0.5) {
        regressions.push(`Expert hits taken increased (${baseExp.hitsMean} → ${expExp.hitsMean}).`);
      } else if (expExp.hitsMean < baseExp.hitsMean - 0.3) {
        improvements.push(`Expert survivability improved (${baseExp.hitsMean} → ${expExp.hitsMean} hits).`);
      }
    }

    if (expV.skillGapRatio < baseV.skillGapRatio - 0.25) {
      tradeOffs.push(`Skill gap narrowed (${baseV.skillGapRatio}x → ${expV.skillGapRatio}x); verify mastery ceiling wasn't compressed.`);
    } else if (expV.skillGapRatio > baseV.skillGapRatio + 0.25) {
      tradeOffs.push(`Skill gap widened (${baseV.skillGapRatio}x → ${expV.skillGapRatio}x); verify beginners aren't left behind.`);
    }

    if (improvements.length === 0 && regressions.length === 0) {
      tradeOffs.push("Minimal measurable shift across simulated profiles; human feel testing may still detect subtle differences.");
    }

    return {
      verdict: {
        blindPreference,
        unblindedPreference,
        experimentWasLabel,
        criticProvider: this.llm.name,
        criticModel: this.llm.model,
        improvements,
        regressions,
        tradeOffs,
        uncertainties: [
          "Blind comparison used simulated player distributions; human sensory feel, audio punch, and emotional enjoyment require live human playtesting.",
        ],
        rationale:
          blindPreference === "tie"
            ? `Blind evaluation scored Variant A (${scoreA}) and Variant B (${scoreB}) within tie margin.`
            : `Blind evaluation preferred Variant ${blindPreference} (A=${scoreA} vs B=${scoreB}; unblinded: ${unblindedPreference}).`,
        appliedLessonIds,
        calibrationNotes,
        independentChallenge,
      },
      usedLLM: false,
    };
  }
}
