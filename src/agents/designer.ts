import { randomUUID } from "node:crypto";
import type { GameDesignAgent, LLMProvider } from "../core/interfaces.js";
import type {
  ExperimentRecord,
  GameDescriptor,
  Hypothesis,
  ParameterOverrides,
} from "../core/types.js";

const SYSTEM_PROMPT = `You are a thoughtful game design researcher working inside Fun Engine ("Powered by AI. Optimised for humans.").
Your goal is NOT to make games easier, more addictive, or easier for AI to beat.
Your goal is to formulate testable hypotheses that make games genuinely more enjoyable, satisfying, engaging, fair, and rewarding for human players.

Rules:
1. Ground every hypothesis in observed telemetry, game mechanics, and prior human feedback (including past failed experiments).
2. Only modify parameters listed in the game's tunableParameters, staying within their min/max bounds.
3. Explicitly articulate expected human emotional/experiential impact AND potential design risks.
4. Return strict JSON: { "hypotheses": [ { "title", "observation", "proposedChange", "expectedHumanImpact", "risks": [], "parameterOverrides": {} } ] }.`;

interface RawHypothesisPayload {
  hypotheses?: Array<{
    title?: string;
    observation?: string;
    proposedChange?: string;
    expectedHumanImpact?: string;
    risks?: string[];
    parameterOverrides?: ParameterOverrides;
  }>;
}

export class DefaultGameDesignAgent implements GameDesignAgent {
  constructor(private readonly llm: LLMProvider) {}

  async proposeHypotheses(input: {
    game: GameDescriptor;
    baseline: ExperimentRecord;
    history: ExperimentRecord[];
    count?: number;
  }): Promise<Hypothesis[]> {
    const count = input.count ?? 2;

    const historySummary = input.history
      .filter((e) => !e.isBaseline)
      .slice(-10)
      .map((e) => ({
        id: e.id,
        status: e.status,
        title: e.hypothesis?.title,
        overrides: e.parameterOverrides,
        recommendation: e.evaluation?.recommendation,
        humanFeedback: e.humanFeedback.map((f) => ({
          enjoyment: f.enjoymentRating,
          fairness: f.fairnessRating,
          preferred: f.preferredVariant,
          notes: f.notes,
        })),
        failureReason: e.failureReason,
      }));

    const userPrompt = JSON.stringify(
      {
        task: `Propose ${count} distinct, high-value game design hypotheses for ${input.game.name}.`,
        game: {
          id: input.game.id,
          name: input.game.name,
          description: input.game.description,
          mechanicsSummary: input.game.mechanicsSummary,
          tunableParameters: input.game.tunableParameters,
        },
        baseline: {
          id: input.baseline.id,
          runCount: input.baseline.playtestRuns.length,
          evaluation: input.baseline.evaluation?.proxyMetrics,
        },
        priorExperiments: historySummary,
      },
      null,
      2,
    );

    const response = await this.llm.complete({
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
      responseFormat: "json",
      temperature: 0.7,
    });

    let parsed: RawHypothesisPayload;
    try {
      parsed = JSON.parse(response.content) as RawHypothesisPayload;
    } catch {
      throw new Error(
        `Design agent received non-JSON response from ${response.provider}/${response.model}.`,
      );
    }

    const rawList = parsed.hypotheses ?? [];
    const now = new Date().toISOString();

    return rawList.slice(0, count).map((item, idx) => ({
      id: `hyp-${randomUUID().slice(0, 8)}`,
      gameId: input.game.id,
      title: item.title ?? `Hypothesis #${idx + 1}`,
      observation: item.observation ?? "Observed baseline behavior.",
      proposedChange: item.proposedChange ?? "Adjust game parameters.",
      expectedHumanImpact:
        item.expectedHumanImpact ??
        "Improve human-perceived game feel and fairness.",
      risks: Array.isArray(item.risks) ? item.risks : [],
      parameterOverrides: item.parameterOverrides ?? {},
      authoredBy: "ai",
      createdAt: now,
    }));
  }
}
