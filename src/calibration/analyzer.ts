import { randomUUID } from "node:crypto";
import type { LLMProvider } from "../core/interfaces.js";
import type {
  DisagreementLesson,
  DisagreementRootCause,
  HumanDisagreementRecord,
  LessonScope,
  PreferenceWeightDeltas,
} from "./types.js";

const ANALYZER_SYSTEM_PROMPT = `You are a Meta-Evaluation Analyst calibrating Fun Engine's AI Game Critic against real human designer feedback.
When a human disagrees with the AI critic, diagnose WHY using one or more of these 7 exact root causes:
1. "misaligned_evaluation_criteria"
2. "incorrect_weighting"
3. "misinterpretation_of_telemetry"
4. "game_identity_misunderstanding"
5. "overemphasis_on_performance"
6. "insufficient_subjective_enjoyment"
7. "personal_preference_difference"

Also classify scope as "personal_preference" | "game_specific_identity" | "general_design_principle".
Do NOT blindly agree with the human: check prior human disagreements for inconsistencies and note them respectfully if present.
Return strict JSON: { "rootCauses": [], "scope": string, "title": string, "whatCriticGotWrong": string, "revisedAssumption": string, "weightAdjustments": { "skillSeparationWeight"?: number, "beginnerOverloadWeight"?: number, "redZoneEngagementWeight"?: number, "expertSurvivabilityWeight"?: number, "strategyViabilityWeight"?: number, "antiTrivializationWeight"?: number }, "inconsistencyNote"?: string }.`;

function extractKeywords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4),
    ),
  ].slice(0, 16);
}

/**
 * Checks whether a new human disagreement potentially conflicts with an earlier
 * judgment by the same reviewer on the same variable or closely related area.
 */
function detectInconsistency(
  record: HumanDisagreementRecord,
  priorRecords: HumanDisagreementRecord[],
): string | undefined {
  const sameReviewer = priorRecords.filter(
    (p) => p.reviewerId === record.reviewerId && p.gameId === record.gameId,
  );
  if (sameReviewer.length === 0) return undefined;

  const expLower = record.humanExplanation.toLowerCase();
  const wantsHarder = /too easy|trivial|harder|intense|challeng|soft|nerf|weak/.test(
    expLower,
  );
  const wantsEasier = /too hard|unfair|overwhelm|forgiv|easier|punish|brutal/.test(
    expLower,
  );

  for (const prev of [...sameReviewer].reverse()) {
    const prevLower = prev.humanExplanation.toLowerCase();
    const prevHarder = /too easy|trivial|harder|intense|challeng|soft|nerf|weak/.test(
      prevLower,
    );
    const prevEasier = /too hard|unfair|overwhelm|forgiv|easier|punish|brutal/.test(
      prevLower,
    );

    if (
      prev.targetVariable &&
      prev.targetVariable === record.targetVariable &&
      prev.humanJudgment !== record.humanJudgment &&
      JSON.stringify(prev.parameterOverrides) ===
        JSON.stringify(record.parameterOverrides)
    ) {
      return `Potential inconsistency: on ${prev.experimentId} with identical overrides (${JSON.stringify(prev.parameterOverrides)}), you previously chose "${prev.humanJudgment}" ("${prev.humanExplanation}"), whereas here you chose "${record.humanJudgment}".`;
    }

    if (
      prev.area &&
      prev.area === record.area &&
      ((wantsHarder && prevEasier) || (wantsEasier && prevHarder))
    ) {
      return `Design tension noted: in area "${record.area}", your prior note on ${prev.experimentId} leaned the opposite way ("${prev.humanExplanation}"). Clarify whether this is context-dependent or a shifting preference.`;
    }
  }
  return undefined;
}

/**
 * Analyses a human–AI disagreement to diagnose root causes across the 7
 * taxonomy categories, distinguish personal taste from general principles,
 * detect inconsistencies, and derive a reusable calibration lesson.
 */
export class DisagreementAnalyzer {
  constructor(private readonly llm?: LLMProvider) {}

  async analyze(
    record: HumanDisagreementRecord,
    priorRecords: HumanDisagreementRecord[],
  ): Promise<DisagreementLesson> {
    const inconsistencyNote = detectInconsistency(record, priorRecords);

    if (this.llm && this.llm.name !== "mock") {
      try {
        const res = await this.llm.complete({
          messages: [
            { role: "system", content: ANALYZER_SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify(
                {
                  disagreement: record,
                  priorHumanJudgments: priorRecords.slice(-8).map((p) => ({
                    experimentId: p.experimentId,
                    area: p.area,
                    overrides: p.parameterOverrides,
                    ai: p.aiRecommendation,
                    human: p.humanJudgment,
                    explanation: p.humanExplanation,
                  })),
                },
                null,
                2,
              ),
            },
          ],
          responseFormat: "json",
          temperature: 0.3,
        });

        const parsed = JSON.parse(res.content) as Partial<DisagreementLesson>;
        if (
          Array.isArray(parsed.rootCauses) &&
          parsed.rootCauses.length > 0 &&
          parsed.revisedAssumption
        ) {
          return {
            id: `lesson-${randomUUID().slice(0, 8)}`,
            disagreementId: record.id,
            gameId: record.gameId,
            reviewerId: record.reviewerId,
            createdAt: new Date().toISOString(),
            rootCauses: parsed.rootCauses,
            scope: parsed.scope ?? "personal_preference",
            title: parsed.title ?? `Lesson from ${record.experimentTitle}`,
            whatCriticGotWrong:
              parsed.whatCriticGotWrong ?? "Critic diverged from human judgment.",
            revisedAssumption: parsed.revisedAssumption,
            weightAdjustments: clampWeightDeltas(parsed.weightAdjustments ?? {}),
            appliesToAreas: record.area ? [record.area] : [],
            appliesToVariables: record.targetVariable
              ? [record.targetVariable]
              : [],
            inconsistencyNote: parsed.inconsistencyNote ?? inconsistencyNote,
            keywords: extractKeywords(
              `${record.experimentTitle} ${record.humanExplanation} ${record.area ?? ""} ${record.targetVariable ?? ""}`,
            ),
          };
        }
      } catch {
        // Fall through to deterministic rule-based root-cause analyzer
      }
    }

    return this.analyzeDeterministic(record, inconsistencyNote);
  }

  private analyzeDeterministic(
    record: HumanDisagreementRecord,
    inconsistencyNote?: string,
  ): DisagreementLesson {
    const text = record.humanExplanation.toLowerCase();
    const rootCauses: DisagreementRootCause[] = [];
    const weightAdjustments: PreferenceWeightDeltas = {};

    if (
      /score|survival|metric|number|stat|hits|performance|easy|easier|trivial/.test(
        text,
      )
    ) {
      rootCauses.push("overemphasis_on_performance");
      weightAdjustments.antiTrivializationWeight = 0.15;
    }

    if (
      /feel|fun|boring|flat|punch|audio|sound|shake|hitstop|satisf|exciting|thrill|visceral|sluggish/.test(
        text,
      )
    ) {
      rootCauses.push("insufficient_subjective_enjoyment");
    }

    if (
      /identity|spirit|arcade|shmup|overheat|supposed to be|core loop|theme|intense|fast-paced/.test(
        text,
      )
    ) {
      rootCauses.push("game_identity_misunderstanding");
      weightAdjustments.redZoneEngagementWeight = 0.15;
    }

    if (
      /weight|too much|care more|priority|overload|beginner|expert|mastery|skill/.test(
        text,
      )
    ) {
      rootCauses.push("incorrect_weighting");
      if (/beginner|overload|too easy|too forgiving|soft/.test(text)) {
        // Human felt critic over-weighted beginner overload / softness
        weightAdjustments.beginnerOverloadWeight = -0.18;
        weightAdjustments.skillSeparationWeight = 0.14;
      } else if (/unfair|overwhelm|accessible|new player/.test(text)) {
        weightAdjustments.beginnerOverloadWeight = 0.18;
      }
    }

    if (
      /telemetry|misread|proxy|doesn't mean|misinterpret|actually|false positive|noise/.test(
        text,
      )
    ) {
      rootCauses.push("misinterpretation_of_telemetry");
    }

    if (
      /criteria|wrong thing|should measure|doesn't capture|missing/.test(text)
    ) {
      rootCauses.push("misaligned_evaluation_criteria");
    }

    if (
      /i prefer|i like|personally|my taste|for me|i want/.test(text) ||
      rootCauses.length === 0
    ) {
      rootCauses.push("personal_preference_difference");
    }

    // Determine scope: distinguish personal taste from game identity & general principles
    let scope: LessonScope = "general_design_principle";
    if (
      rootCauses.includes("personal_preference_difference") &&
      !rootCauses.includes("game_identity_misunderstanding")
    ) {
      scope = "personal_preference";
    } else if (rootCauses.includes("game_identity_misunderstanding")) {
      scope = "game_specific_identity";
    }

    const whatCriticGotWrong = `Critic recommended "${record.aiRecommendation}" on "${record.experimentTitle}" (${JSON.stringify(record.parameterOverrides)}), whereas human reviewer "${record.reviewerId}" judged "${record.humanJudgment}".`;
    const revisedAssumption = `When evaluating ${record.area ?? "gameplay"} (${record.targetVariable ?? "parameters"}), account for human feedback: "${record.humanExplanation}" [root causes: ${rootCauses.join(", ")}].`;

    return {
      id: `lesson-${randomUUID().slice(0, 8)}`,
      disagreementId: record.id,
      gameId: record.gameId,
      reviewerId: record.reviewerId,
      createdAt: new Date().toISOString(),
      rootCauses: [...new Set(rootCauses)],
      scope,
      title: `${record.targetVariable ?? record.area ?? "Design"}: Human preferred ${record.humanJudgment} over AI's ${record.aiRecommendation}`,
      whatCriticGotWrong,
      revisedAssumption,
      weightAdjustments: clampWeightDeltas(weightAdjustments),
      appliesToAreas: record.area ? [record.area] : [],
      appliesToVariables: record.targetVariable ? [record.targetVariable] : [],
      inconsistencyNote,
      keywords: extractKeywords(
        `${record.experimentTitle} ${record.humanExplanation} ${record.area ?? ""} ${record.targetVariable ?? ""}`,
      ),
    };
  }
}

function clampWeightDeltas(
  deltas: PreferenceWeightDeltas,
): PreferenceWeightDeltas {
  const out: PreferenceWeightDeltas = {};
  for (const [k, v] of Object.entries(deltas)) {
    if (typeof v === "number" && !Number.isNaN(v)) {
      // Conservative per-lesson step clamp so no single disagreement hijacks the critic
      out[k as keyof PreferenceWeightDeltas] = Number(
        Math.max(-0.25, Math.min(0.25, v)).toFixed(3),
      );
    }
  }
  return out;
}
