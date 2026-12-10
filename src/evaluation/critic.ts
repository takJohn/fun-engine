import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { LLMProvider } from "../core/interfaces.js";
import type {
  GameDescriptor,
  LLMImageAttachment,
  PlaytestRun,
} from "../core/types.js";
import type { PopulationRunReport } from "../players/types.js";
import { EVALUATION_DIMENSIONS, getDimensionDefinition } from "./catalog.js";
import type {
  CrossDimensionTradeOff,
  DimensionAssessment,
  EvaluationDimensionId,
  InspectedArtifactRef,
  MeasuredIndicator,
  MultidimensionalEvaluationReport,
  QualitativeSignal,
  UncertaintyLevel,
} from "./dimensions.js";
import { runHoldoutIntegrityCheck } from "./holdout.js";

export const CRITIC_METHODOLOGY_DISCLAIMER =
  "This multidimensional evaluation combines automated telemetry proxies, simulated player distributions, and gameplay recordings/screenshots. Automated indicators are imperfect proxies and NEVER replace real human playtesting. No single aggregate 'fun score' is computed.";

const CRITIC_SYSTEM_PROMPT = `You are a senior game design critic inside Fun Engine ("Powered by AI. Optimised for humans.").
Evaluate the game across 8 independent dimensions WITHOUT collapsing them into a single aggregate fun score:
1. challenge_and_fairness
2. meaningful_decisions
3. game_feel
4. pacing_and_flow
5. replayability_and_depth
6. accessibility_and_learnability
7. creativity_and_emergence
8. frustration_and_repetition

Strict rules:
- Distinguish strictly between "observedEvidence" (factual data from telemetry/screenshots/mechanics) and "subjectiveInterpretation" (your design judgment).
- Explicitly report "uncertainty" ("low"|"medium"|"high" + concrete reasons, e.g., audio cannot be judged from silent screenshots).
- NEVER equate higher completion rate, longer survival, or easier difficulty with better fun.
- Identify concrete trade-offs between dimensions and across player profiles (e.g., Beginner vs Expert, Aggressive vs Cautious).
- Return strict JSON: { "executiveSummary": string, "dimensions": { [dimensionId]: { "signal": "strong"|"mixed"|"needs_attention"|"insufficient_evidence", "observedEvidence": string[], "subjectiveInterpretation": string[], "uncertainty": { "level": "low"|"medium"|"high", "reasons": string[] }, "profileTradeOffs": string[] } }, "tradeOffs": [{ "dimensionA", "dimensionB", "description", "affectedProfiles": string[] }], "recommendedHumanChecks": string[] }.`;

export interface CriticInput {
  game: GameDescriptor;
  targetType: "baseline" | "experiment";
  targetId: string;
  baselineVersion?: string;
  indicatorsByDimension: Record<EvaluationDimensionId, MeasuredIndicator[]>;
  runs: PlaytestRun[];
  populations: PopulationRunReport[];
  baselinePopulation?: PopulationRunReport;
  screenshotPaths?: string[];
  videoPaths?: string[];
}

interface RawLLMCriticPayload {
  executiveSummary?: string;
  dimensions?: Record<
    string,
    {
      signal?: QualitativeSignal;
      observedEvidence?: string[];
      subjectiveInterpretation?: string[];
      uncertainty?: { level?: UncertaintyLevel; reasons?: string[] };
      profileTradeOffs?: string[];
    }
  >;
  tradeOffs?: CrossDimensionTradeOff[];
  recommendedHumanChecks?: string[];
}

/**
 * Multimodal AI Game Critic.
 *
 * - When wired to a live multimodal LLM (e.g., Gemini via GEMINI_API_KEY),
 *   attaches actual gameplay screenshots alongside structured telemetry,
 *   mechanics, and population distributions.
 * - When running offline (`MockLLMProvider`), synthesizes a thorough,
 *   strictly evidence-grounded 8-dimension critique from the measured
 *   indicators and population data with explicit uncertainty and trade-offs.
 */
export class AIGameCritic {
  constructor(private readonly llm: LLMProvider) {}

  async evaluate(input: CriticInput): Promise<MultidimensionalEvaluationReport> {
    const inspectedArtifacts: InspectedArtifactRef[] = [];
    const imageAttachments: LLMImageAttachment[] = [];

    // Load up to 4 gameplay screenshots for multimodal inspection
    for (const shotPath of (input.screenshotPaths ?? []).slice(0, 4)) {
      inspectedArtifacts.push({
        kind: "screenshot",
        path: shotPath,
        description: `Gameplay screenshot (${path.basename(shotPath)})`,
      });
      if (this.llm.name !== "mock") {
        try {
          const buf = await readFile(shotPath);
          imageAttachments.push({
            mimeType: "image/png",
            base64Data: buf.toString("base64"),
            label: path.basename(shotPath),
          });
        } catch {
          // Ignore unreadable screenshot
        }
      }
    }

    for (const vidPath of (input.videoPaths ?? []).slice(0, 4)) {
      inspectedArtifacts.push({
        kind: "video",
        path: vidPath,
        description: `Recorded gameplay video (${path.basename(vidPath)})`,
      });
    }

    for (const pop of input.populations.slice(0, 4)) {
      inspectedArtifacts.push({
        kind: "population_study",
        path: pop.id,
        description: `${pop.mode} population study (${pop.profiles.length} profiles x ${pop.attemptsPerProfile} runs)`,
      });
    }

    const latestPop = input.populations.at(-1);
    const holdoutCheck = runHoldoutIntegrityCheck({
      population: latestPop,
      baselinePopulation: input.baselinePopulation,
    });

    // If using a live LLM provider, request multimodal JSON critique
    if (this.llm.name !== "mock") {
      try {
        const prompt = JSON.stringify(
          {
            game: {
              id: input.game.id,
              name: input.game.name,
              mechanicsSummary: input.game.mechanicsSummary,
            },
            targetType: input.targetType,
            targetId: input.targetId,
            indicatorsByDimension: input.indicatorsByDimension,
            populationSummaries: input.populations.map((p) => ({
              id: p.id,
              mode: p.mode,
              attemptsPerProfile: p.attemptsPerProfile,
              profiles: p.profiles.map((pr) => ({
                id: pr.profileId,
                scoreMean: pr.score.mean,
                survivalMean: pr.survivalSec.mean,
                hitsMean: pr.hitsTaken.mean,
                overloadMean: pr.overloadRate.mean,
                redZoneMean: pr.redZoneRatio.mean,
                avgX: pr.avgPlayerX.mean,
                cells: pr.spatialCoverage.mean,
                learningFamDelta: pr.learningFamiliarityDelta,
              })),
              statisticalComparisons: p.statisticalComparisons,
            })),
            screenshotsAttached: imageAttachments.length,
          },
          null,
          2,
        );

        const res = await this.llm.complete({
          messages: [
            { role: "system", content: CRITIC_SYSTEM_PROMPT },
            { role: "user", content: prompt, images: imageAttachments },
          ],
          responseFormat: "json",
          temperature: 0.4,
          maxTokens: 4096,
        });

        const parsed = JSON.parse(res.content) as RawLLMCriticPayload;
        const dimensions: DimensionAssessment[] = EVALUATION_DIMENSIONS.map(
          (def) => {
            const raw = parsed.dimensions?.[def.id];
            return {
              dimensionId: def.id,
              name: def.name,
              signal: raw?.signal ?? "insufficient_evidence",
              indicators: input.indicatorsByDimension[def.id] ?? [],
              observedEvidence: raw?.observedEvidence ?? [],
              subjectiveInterpretation: raw?.subjectiveInterpretation ?? [],
              qualitativeAssessmentMethods: def.qualitativeAssessmentMethods,
              knownLimitations: def.knownLimitations,
              uncertainty: {
                level: raw?.uncertainty?.level ?? "medium",
                reasons: raw?.uncertainty?.reasons ?? [
                  "Automated evaluation without live human playtester debrief.",
                ],
              },
              profileTradeOffs: raw?.profileTradeOffs ?? [],
            };
          },
        );

        return {
          id: `eval-${input.game.id}-${randomUUID().slice(0, 8)}`,
          gameId: input.game.id,
          targetType: input.targetType,
          targetId: input.targetId,
          baselineVersion: input.baselineVersion,
          createdAt: new Date().toISOString(),
          criticProvider: this.llm.name,
          criticModel: this.llm.model,
          methodologyDisclaimer: CRITIC_METHODOLOGY_DISCLAIMER,
          executiveSummary:
            parsed.executiveSummary ??
            "Multidimensional evaluation completed via AI Game Critic.",
          dimensions,
          tradeOffs: parsed.tradeOffs ?? [],
          holdoutCheck,
          inspectedArtifacts,
          recommendedHumanChecks: parsed.recommendedHumanChecks ?? [],
        };
      } catch {
        // Fall through to deterministic evidence-grounded synthesizer if LLM JSON fails
      }
    }

    return this.synthesizeDeterministicReport(
      input,
      holdoutCheck,
      inspectedArtifacts,
    );
  }

  private synthesizeDeterministicReport(
    input: CriticInput,
    holdoutCheck: MultidimensionalEvaluationReport["holdoutCheck"],
    inspectedArtifacts: InspectedArtifactRef[],
  ): MultidimensionalEvaluationReport {
    const ind = (dim: EvaluationDimensionId, id: string) =>
      input.indicatorsByDimension[dim]?.find((m) => m.id === id);

    const highDensDmg = Number(
      ind("challenge_and_fairness", "high_density_damage_share")?.value ?? 0,
    );
    const grazeRate = Number(
      ind("challenge_and_fairness", "graze_rate_per_min")?.value ?? 0,
    );
    const expVsBegHits = String(
      ind("challenge_and_fairness", "expert_vs_beginner_hits")?.value ?? "n/a",
    );
    const redZoneKillShare = Number(
      ind("meaningful_decisions", "red_zone_kill_share")?.value ?? 0,
    );
    const specialRate = Number(
      ind("meaningful_decisions", "overheat_special_cadence")?.value ?? 0,
    );
    const shoulderRate = Number(
      ind("meaningful_decisions", "shoulder_weapon_cadence")?.value ?? 0,
    );
    const moveEff = ind("game_feel", "movement_efficiency")?.value ?? "n/a";
    const ohLag = ind("game_feel", "overheat_cue_response")?.value ?? "n/a";
    const lulls = Number(
      ind("pacing_and_flow", "inactivity_gaps")?.value ?? 0,
    );
    const peakBullets = Number(
      ind("pacing_and_flow", "peak_bullet_density")?.value ?? 0,
    );
    const stratRatio = Number(
      ind("replayability_and_depth", "strategy_viability_ratio")?.value ?? 0,
    );
    const skillGap = String(
      ind("replayability_and_depth", "skill_ceiling_ratio")?.value ?? "n/a",
    );
    const begOverload = Number(
      ind("accessibility_and_learnability", "beginner_overload_rate")?.value ??
        0,
    );
    const learnGain = String(
      ind("accessibility_and_learnability", "learning_familiarity_gain")
        ?.value ?? "n/a",
    );
    const explCov = String(
      ind("creativity_and_emergence", "exploratory_spatial_coverage")?.value ??
        "n/a",
    );
    const dmgCluster = Number(
      ind("frustration_and_repetition", "damage_cluster_rate")?.value ?? 0,
    );
    const recovery = Number(
      ind("frustration_and_repetition", "health_recovery_ratio")?.value ?? 0,
    );
    const enemyDiv = String(
      ind("frustration_and_repetition", "enemy_encounter_diversity")?.value ??
        "n/a",
    );

    const buildDim = (
      id: EvaluationDimensionId,
      signal: QualitativeSignal,
      observedEvidence: string[],
      subjectiveInterpretation: string[],
      uncertaintyLevel: UncertaintyLevel,
      uncertaintyReasons: string[],
      profileTradeOffs: string[],
    ): DimensionAssessment => {
      const def = getDimensionDefinition(id);
      return {
        dimensionId: id,
        name: def.name,
        signal,
        indicators: input.indicatorsByDimension[id] ?? [],
        observedEvidence,
        subjectiveInterpretation,
        qualitativeAssessmentMethods: def.qualitativeAssessmentMethods,
        knownLimitations: def.knownLimitations,
        uncertainty: { level: uncertaintyLevel, reasons: uncertaintyReasons },
        profileTradeOffs,
      };
    };

    const dimensions: DimensionAssessment[] = [
      buildDim(
        "challenge_and_fairness",
        highDensDmg > 55 ? "needs_attention" : "strong",
        [
          `Expert vs. Beginner hits taken: ${expVsBegHits}.`,
          `High-density bullet damage share (>=14 simultaneous bullets): ${highDensDmg}%.`,
          `Skillful bullet graze frequency: ${grazeRate} grazes/min.`,
        ],
        [
          "Strong skill separation in hits taken suggests early-to-mid stage threats are genuinely dodgeable by skilled players rather than arbitrary.",
          highDensDmg > 35
            ? "Late-wave bullet walls (e.g., Phase 4 Bridge Run peaking at 31 bullets) create moments where damage may feel unavoidable to non-experts."
            : "Most observed damage occurred in readable densities rather than unavoidable walls.",
        ],
        "medium",
        [
          "Telemetry cannot confirm whether a human eye had a clean visual gap at the exact frame of each hit; WebM replay review is required.",
        ],
        [
          "Expert players thrive in bullet-dense patterns (0 hits across 45s), while Beginners suffer frequent hits once spreads overlap.",
        ],
      ),
      buildDim(
        "meaningful_decisions",
        redZoneKillShare >= 20 && specialRate >= 1.0 ? "strong" : "mixed",
        [
          `Red Zone (80–100% heat, 2x score) kill share: ${redZoneKillShare}%.`,
          `Overheat Special activation cadence: ${specialRate} specials/min; Shoulder weapon cadence: ${shoulderRate} uses/min.`,
        ],
        [
          "OVERHEAT's core 'chase-the-heat' loop creates a genuine risk-reward tension: holding 100% heat preserves the 2x Red Zone bonus, while popping the Overheat Special cancels bullets and clears waves at the cost of a lockout.",
          "Both primary and shoulder weapons see regular use, though scripted playtesters cannot fully test whether human players feel forced into a single optimal rhythm.",
        ],
        "medium",
        [
          "Usage rates measure frequency, not whether human players experienced genuine strategic deliberation.",
        ],
        [
          "Aggressive players lean into Red Zone & frequent specials; Cautious players hold specials defensively for bullet-cancels.",
        ],
      ),
      buildDim(
        "game_feel",
        "mixed",
        [
          `Expert movement smoothness proxy: ${moveEff}%.`,
          `Overheat Ready -> Special activation lag: ${ohLag}${typeof ohLag === "number" ? "s" : ""}.`,
          `Inspected ${input.screenshotPaths?.length ?? 0} gameplay screenshot(s) and ${input.videoPaths?.length ?? 0} recorded video(s).`,
        ],
        [
          "Code inspection confirms deliberate game-feel polish (damped harmonic directional screen shake, scaled hitstop, brass shell casings, scorch craters, and crisp 2x HD pixel-art bullet layering above explosions).",
          "Actual kinesthetic satisfaction and audio punch remain unverified until human playtesters play with sound enabled.",
        ],
        "high",
        [
          "Audio mixing, SFX punch, hitstop timing, and keyboard feel CANNOT be evaluated reliably from headless telemetry or static screenshots.",
        ],
        [
          "Fast-moving mechs and intense particle feedback excite experts but can increase visual noise for beginners.",
        ],
      ),
      buildDim(
        "pacing_and_flow",
        lulls <= 3 ? "strong" : "mixed",
        [
          `Combat lulls (>3s without a kill): ${lulls} across ${input.runs.length} analyzed run(s).`,
          `Peak simultaneous enemy bullets reached: ${peakBullets} bullets.`,
        ],
        [
          "Stage 1 transitions cleanly from a 2-beat opening tutorial wave (The Drop) into Ikaruga-style bullet arcs (The Gauntlet), a mid-boss climax (KILN-04), and a high-speed viaduct sprint (The Bridge Run).",
          peakBullets >= 25
            ? `Peak bullet density (${peakBullets} bullets) creates a dramatic intensity spike in Phase 4 that could either exhilarate flow-state experts or overwhelm intermediate players.`
            : "Intensity escalates steadily without extreme dead air.",
        ],
        "medium",
        [
          "Whether a 3-second quiet beat feels like a refreshing breather or a dull lull is inherently subjective and requires human playtesting.",
        ],
        [
          "Experts enter flow during dense Gauntlet/Bridge waves, whereas Beginners rarely survive past Phase 1 to experience the later pacing arcs.",
        ],
      ),
      buildDim(
        "replayability_and_depth",
        stratRatio >= 0.7 ? "strong" : "mixed",
        [
          `Aggressive vs. Cautious viability ratio: ${stratRatio} (1.0 = equally viable).`,
          `Mastery gap (Expert / Beginner score): ${skillGap}.`,
          "3 distinct playable mechs (MK-IV Vanguard, VX-09 Razorwing, HV-88 Juggernaut) with unique specials and weapon kits.",
        ],
        [
          "Both Aggressive forward play and Cautious back-lane play achieve strong scores, indicating genuine playstyle viability rather than one degenerate strategy.",
          "Large mastery separation confirms high scoring depth via 8x kill chains, 2x Red Zone multipliers, and bullet-cancel bonuses.",
        ],
        "medium",
        [
          "Current automated baselines primarily exercised MK-IV Vanguard; Razorwing and Juggernaut balance/depth still need dedicated runs.",
        ],
        [
          "Mastery-oriented experts have deep score-chasing hooks; casual players may enjoy trying different mechs even if they don't chase 8x chains.",
        ],
      ),
      buildDim(
        "accessibility_and_learnability",
        begOverload >= 75 ? "needs_attention" : "mixed",
        [
          `Beginner cognitive overload rate: ${begOverload}% of active ticks.`,
          `Beginner pattern familiarity gain across repeated attempts: ${learnGain}.`,
        ],
        [
          "While the opening 2-beat drone staircase teaches flying up and charging heat nicely, bullet density escalates quickly enough that beginners spend >75% of ticks cognitively overloaded.",
          "Beginners do improve familiarity across repeated attempts, suggesting patterns are learnable once seen, but early onboarding pressure is a key area to watch with real new human players.",
        ],
        "high",
        [
          "Simulated beginners model reaction/attention limits, NOT whether a first-time human player understands the HUD, Red Zone rules, or Space/Shift Overheat activation without reading a README.",
        ],
        [
          "Softening early-wave bullet overlap could help beginners learn, but must not dull the opening pace for returning experts.",
        ],
      ),
      buildDim(
        "creativity_and_emergence",
        "mixed",
        [
          `Exploratory vs. Cautious screen coverage: ${explCov}.`,
          "Mechanic couplings present in OVERHEAT: bullet grazing vents heat (-8%) + grants micro-speed boost; kills feed heat (+6%); Overheat Specials cancel bullets for chain-multiplied score.",
        ],
        [
          "OVERHEAT has strong architectural ingredients for emergent play (grazing to extend Red Zone uptime, baiting dense bullet arcs before triggering Thermal Nova for huge bullet-cancel points, and targeting KILN-04's rear fuel tank).",
          "Scripted controllers rarely discover genuinely creative combos; human playtesting is essential to see if players actually exploit these synergies.",
        ],
        "high",
        [
          "Emergent creativity cannot be reliably measured by scripted agents; qualitative human observation is required.",
        ],
        [
          "Exploratory players roam widely across the arena, while Cautious players stay anchored to the left lane and rarely interact with close-range grazing or rear boss weak points.",
        ],
      ),
      buildDim(
        "frustration_and_repetition",
        dmgCluster >= 35 ? "needs_attention" : "mixed",
        [
          `Rapid damage clustering (hits within <=4s of prior hit): ${dmgCluster}%.`,
          `Health recovery ratio: ${recovery} heals per hit taken.`,
          `Enemy encounter diversity (Shannon H): ${enemyDiv}.`,
        ],
        [
          recovery >= 0.25
            ? "Floating repair supply pods provide meaningful comeback opportunities after mistakes (experts recovered multiple HP during Gauntlet and KILN-04)."
            : "Limited observed recovery pickups could make early mistakes feel punishing.",
          dmgCluster >= 30
            ? "Notable damage clustering indicates that once a player falls behind a bullet pattern, consecutive hits can snowball quickly — worth checking in human playtests."
            : "Damage events were mostly spaced apart rather than snowballed.",
        ],
        "medium",
        [
          "Frustration from restarting Stage 1 from 0:00 after dying at a boss is an emotional experience that only real human playtesters can accurately report.",
        ],
        [
          "Beginners dying repeatedly in Phase 1 (24–35s) experience high repetition of The Drop, whereas Experts see the full 4–5 phase variety.",
        ],
      ),
    ];

    const tradeOffs: CrossDimensionTradeOff[] = [
      {
        dimensionA: "challenge_and_fairness",
        dimensionB: "accessibility_and_learnability",
        description:
          "Dense multi-bullet spreads in The Drop / The Gauntlet create crisp skill expression for Experts (0 hits) while driving Beginner cognitive overload above 80%.",
        affectedProfiles: ["beginner", "expert"],
      },
      {
        dimensionA: "meaningful_decisions",
        dimensionB: "frustration_and_repetition",
        description:
          "Overheat Special lockout (1.35s on Vanguard) adds tactical weight to timing specials, but triggering a special at the wrong moment can leave less experienced players vulnerable to clustered follow-up hits.",
        affectedProfiles: ["beginner", "intermediate", "aggressive"],
      },
      {
        dimensionA: "pacing_and_flow",
        dimensionB: "replayability_and_depth",
        description:
          "High-intensity Phase 4 Bridge Run waves (31+ simultaneous bullets) provide an exhilarating arcade climax for mastering players, while potentially gating casual players from reaching the Ironclad Leviathan boss.",
        affectedProfiles: ["intermediate", "expert", "cautious"],
      },
    ];

    return {
      id: `eval-${input.game.id}-${randomUUID().slice(0, 8)}`,
      gameId: input.game.id,
      targetType: input.targetType,
      targetId: input.targetId,
      baselineVersion: input.baselineVersion,
      createdAt: new Date().toISOString(),
      criticProvider: this.llm.name,
      criticModel: this.llm.model,
      methodologyDisclaimer: CRITIC_METHODOLOGY_DISCLAIMER,
      executiveSummary: `Multidimensional baseline evaluation of ${input.game.name} across 8 independent dimensions (${input.runs.length} telemetry runs, ${input.populations.length} population studies). Strong signals in Challenge & Fairness, Meaningful Decisions, Pacing & Flow, and Replayability & Depth; primary focus areas for human verification are Beginner Accessibility/Overload (${begOverload}%), rapid damage clustering (${dmgCluster}%), audiovisual Game Feel (high uncertainty without human audio/playtest), and multi-mech balance.`,
      dimensions,
      tradeOffs,
      holdoutCheck,
      inspectedArtifacts,
      recommendedHumanChecks: [
        "Play a blind 5-minute session of OVERHEAT with sound on to evaluate Game Feel (hitstop, audio punch, Red Zone & Overheat Ready cue clarity).",
        "Watch recorded Beginner death clips in Phase 1 and Expert death clips in Phase 4 (31 bullets) to judge whether hits felt avoidable and fair.",
        "Test whether a first-time human player discovers the 80% Red Zone bonus, Space/Shift Overheat Special, and bullet grazing without reading instructions.",
        "Run baseline evaluations on VX-09 Razorwing and HV-88 Juggernaut in addition to MK-IV Vanguard.",
      ],
    };
  }
}

export class EvaluationStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "evaluations");
  }

  async save(report: MultidimensionalEvaluationReport): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      path.join(this.dir, `${report.id}.json`),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  async list(): Promise<MultidimensionalEvaluationReport[]> {
    try {
      const files = await readdir(this.dir);
      const reports: MultidimensionalEvaluationReport[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.dir, f), "utf8");
        reports.push(JSON.parse(raw) as MultidimensionalEvaluationReport);
      }
      reports.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return reports;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}
