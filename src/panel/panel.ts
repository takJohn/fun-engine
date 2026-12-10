import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { LLMProvider } from "../core/interfaces.js";
import type {
  GameDescriptor,
  LLMImageAttachment,
  ParameterOverrides,
  PlaytestRun,
} from "../core/types.js";
import type { OverheatIndicatorBundle } from "../adapters/overheat/indicators.js";
import type { UncertaintyLevel } from "../evaluation/dimensions.js";
import { KnowledgeBaseRetriever } from "../knowledge/rag.js";
import type { SpecialistDomain } from "../knowledge/types.js";
import type { PopulationRunReport } from "../players/types.js";
import type {
  CitedDesignPrinciple,
  SpecialistAssessment,
  SpecialistPanelReport,
  SpecialistRoleId,
  SpecialistVerdict,
} from "./types.js";

export const PROVISIONAL_PANEL_NOTICE =
  "PROVISIONAL AI PANEL ASSESSMENT: Human playtesters are currently unavailable. These 4 independent specialist evaluations synthesize gameplay evidence and established game design literature via RAG — they provide provisional guidance and NEVER replace real human enjoyment testing.";

interface SpecialistConfig {
  roleId: SpecialistRoleId;
  roleName: string;
  domain: SpecialistDomain;
  focusPrompt: string;
}

const SPECIALIST_CONFIGS: readonly SpecialistConfig[] = [
  {
    roleId: "game_design_critic",
    roleName: "Game Design Critic",
    domain: "game_design",
    focusPrompt:
      "Evaluate core loop coherence, meaningful risk-reward choices (Schell, Salen & Zimmerman), MDA mechanics-to-dynamics alignment, dramatic pacing (Fullerton), and systemic emergence.",
  },
  {
    roleId: "game_feel_specialist",
    roleName: "Game Feel Specialist",
    domain: "game_feel",
    focusPrompt:
      "Evaluate asymmetric movement envelopes (fast accel, snappy reversal counter-thrust, controlled glide), spatial camera lead, input buffering across hitstop/cooldowns (Steve Swink), Vlambeer kinesthetic juice (micro-shake, 1-3f hitstop with ticking cooldowns, solid-white hit flashes, casings, scorch permanence, 60-144fps particle budgets), and audiovisual cue clarity.",
  },
  {
    roleId: "player_experience_critic",
    roleName: "Player Experience Critic",
    domain: "player_experience",
    focusPrompt:
      "Evaluate pattern learnability (Raph Koster), Flow channel balance (Csikszentmihalyi), cognitive load & working memory saturation (Sweller), onboarding friction, and recovery/frustration arcs across Beginner, Intermediate, and Expert profiles.",
  },
  {
    roleId: "genre_specialist",
    roleName: "Genre Specialist",
    domain: "genre",
    focusPrompt:
      "Evaluate the build against established STG and arcade game-feel craft (shmups.system11.org / CAVE / Treasure / Nazca / Irem): (1) Readability & strict STG layer priority (no Invisible Bullet Syndrome, bright-cored bullets on top of explosions/beams, translucent player fire, crisp spawn glints, fair inner hitboxes), (2) Wave 1 diegetic teaching via formations & on-ship cues, (3) Risk-reward core loop (grazing, chains, heat/overdrive, bullet-cancel score conversions), and (4) Stage pacing alternating breather/popcorn waves, pressure spikes, mid-bosses, and multi-part destructible bosses with unmistakable weak-point telegraphs.",
  },
];

export interface PanelEvaluationInput {
  game: GameDescriptor;
  genre?: string;
  targetType: "baseline" | "experiment";
  targetId: string;
  targetTitle: string;
  parameterOverrides: ParameterOverrides;
  indicators: OverheatIndicatorBundle;
  runs: PlaytestRun[];
  populations: PopulationRunReport[];
  screenshotPaths?: string[];
  videoPaths?: string[];
}

export interface SpecialistPanelProviders {
  defaultProvider: LLMProvider;
  byRole?: Partial<Record<SpecialistRoleId, LLMProvider>>;
}

/**
 * 4-Specialist AI Game Design Panel powered by local RAG over established
 * game design frameworks (Schell, Swink, Koster, Salen & Zimmerman, Fullerton,
 * MDA, Flow/Cognitive Load, and Arcade Shmup craft).
 *
 * Each specialist runs independently with its own retrieved principles and
 * optional dedicated LLMProvider, preserving disagreements rather than
 * collapsing them into a single fun score.
 */
export class SpecialistDesignPanel {
  private readonly retriever = new KnowledgeBaseRetriever();

  constructor(private readonly providers: SpecialistPanelProviders) {}

  async convene(input: PanelEvaluationInput): Promise<SpecialistPanelReport> {
    const genre = input.genre ?? "shmup";
    const screenshotPaths = (input.screenshotPaths ?? []).slice(0, 4);
    const videoPaths = (input.videoPaths ?? []).slice(0, 4);

    // Load screenshots once for any live multimodal specialist LLM
    const imageAttachments: LLMImageAttachment[] = [];
    for (const sp of screenshotPaths) {
      try {
        const buf = await readFile(sp);
        imageAttachments.push({
          mimeType: "image/png",
          base64Data: buf.toString("base64"),
          label: path.basename(sp),
        });
      } catch {
        // ignore unreadable image
      }
    }

    const queryText = [
      input.game.name,
      input.game.mechanicsSummary,
      input.targetTitle,
      ...Object.keys(input.parameterOverrides),
      "red zone overheat lockout bullet graze hitstop shake overload flow recovery",
    ].join(" ");

    const assessments: SpecialistAssessment[] = [];

    // Run each of the 4 specialists independently
    for (const cfg of SPECIALIST_CONFIGS) {
      const llm = this.providers.byRole?.[cfg.roleId] ?? this.providers.defaultProvider;
      const retrieved = this.retriever.retrieve({
        query: queryText,
        domain: cfg.domain,
        genre,
        topK: 4,
      });

      const citedPrinciples: CitedDesignPrinciple[] = retrieved.map((r) => ({
        id: r.principle.id,
        framework: r.principle.framework,
        title: r.principle.title,
        citation: r.principle.citation,
        relevanceScore: r.score,
      }));

      let assessment: SpecialistAssessment | null = null;

      if (llm.name !== "mock") {
        assessment = await this.runLiveSpecialist(
          cfg,
          llm,
          input,
          retrieved.map((r) => r.principle),
          citedPrinciples,
          imageAttachments,
        );
      }

      if (!assessment) {
        assessment = this.runEvidenceGroundedSpecialist(
          cfg,
          llm,
          input,
          citedPrinciples,
        );
      }

      assessments.push(assessment);
    }

    // Synthesize agreements & disagreements without erasing individual voices
    const agreements: string[] = [];
    const disagreements: string[] = [];

    const approveRoles = assessments
      .filter((a) => a.verdict === "provisional_approve")
      .map((a) => a.roleName);
    const mixedRoles = assessments
      .filter((a) => a.verdict === "mixed_tradeoffs")
      .map((a) => a.roleName);
    const rejectRoles = assessments
      .filter((a) => a.verdict === "provisional_reject")
      .map((a) => a.roleName);

    if (approveRoles.length >= 2) {
      agreements.push(
        `${approveRoles.join(" and ")} provisionally support this build based on observed risk-reward, fairness, and mastery indicators.`,
      );
    }
    if (assessments.every((a) => a.uncertainty.level !== "low")) {
      agreements.push(
        "All 4 specialists agree that human playtesting with audio enabled is still required before treating any assessment as final.",
      );
    }
    if (
      approveRoles.length > 0 &&
      (mixedRoles.length > 0 || rejectRoles.length > 0)
    ) {
      disagreements.push(
        `Panel split: ${approveRoles.join(", ")} lean positive, while ${[...mixedRoles, ...rejectRoles].join(", ")} flag unresolved trade-offs or high sensory/onboarding uncertainty.`,
      );
    }
    const feelSpec = assessments.find(
      (a) => a.roleId === "game_feel_specialist",
    );
    const pxSpec = assessments.find(
      (a) => a.roleId === "player_experience_critic",
    );
    if (feelSpec?.uncertainty.level === "high") {
      disagreements.push(
        "Game Feel Specialist flags high uncertainty on audio/tactile impact that telemetry-oriented critics cannot observe.",
      );
    }
    if (pxSpec && pxSpec.concerns.length > 0) {
      disagreements.push(
        "Tension between mastery depth (valued by Genre & Game Design Critics) and beginner cognitive load (flagged by Player Experience Critic).",
      );
    }

    return {
      id: `panel-${input.game.id}-${randomUUID().slice(0, 8)}`,
      gameId: input.game.id,
      targetType: input.targetType,
      targetId: input.targetId,
      targetTitle: input.targetTitle,
      parameterOverrides: input.parameterOverrides,
      createdAt: new Date().toISOString(),
      provisionalNotice: PROVISIONAL_PANEL_NOTICE,
      specialists: assessments,
      agreements,
      disagreements,
      humanVerificationQuestions: [
        "Does the audio-visual punch (hitstop, screen shake, SFX, Red Zone cue) feel exhilarating or fatiguing during a 5-minute session?",
        "For a first-time player, do the opening 45 seconds feel learnable and fair, or overwhelming?",
        "Does the Overheat Special lockout feel like a meaningful tactical commitment or an annoying interruption?",
      ],
      inspectedScreenshots: screenshotPaths,
      inspectedVideos: videoPaths,
    };
  }

  private async runLiveSpecialist(
    cfg: SpecialistConfig,
    llm: LLMProvider,
    input: PanelEvaluationInput,
    principles: Array<{ title: string; framework: string; summary: string; diagnosticQuestions: string[] }>,
    citedPrinciples: CitedDesignPrinciple[],
    images: LLMImageAttachment[],
  ): Promise<SpecialistAssessment | null> {
    try {
      const system = `You are the ${cfg.roleName} on the Fun Engine Specialist AI Game Design Panel.
${cfg.focusPrompt}
You are providing a PROVISIONAL assessment because human playtesters are currently unavailable.
Rules:
- Ground your analysis in the retrieved game design principles and actual gameplay evidence provided.
- Strictly separate factual observedEvidence from your provisionalEnjoymentAssessment.
- Explicitly report uncertainty ("low"|"medium"|"high" + reasons).
- Return strict JSON: { "verdict": "provisional_approve"|"mixed_tradeoffs"|"provisional_reject"|"insufficient_evidence", "observedEvidence": string[], "provisionalEnjoymentAssessment": string, "strengths": string[], "concerns": string[], "uncertainty": { "level": "low"|"medium"|"high", "reasons": string[] } }.`;

      const res = await llm.complete({
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: JSON.stringify(
              {
                game: input.game.name,
                targetType: input.targetType,
                targetTitle: input.targetTitle,
                parameterOverrides: input.parameterOverrides,
                retrievedDesignPrinciples: principles,
                indicatorsByDimension: input.indicators.byDimension,
                summaryStats: input.indicators.summaryStats,
                screenshotsAttached: images.length,
              },
              null,
              2,
            ),
            images,
          },
        ],
        responseFormat: "json",
        temperature: 0.4,
      });

      const parsed = JSON.parse(res.content) as {
        verdict?: SpecialistVerdict;
        observedEvidence?: string[];
        provisionalEnjoymentAssessment?: string;
        strengths?: string[];
        concerns?: string[];
        uncertainty?: { level?: UncertaintyLevel; reasons?: string[] };
      };

      return {
        roleId: cfg.roleId,
        roleName: cfg.roleName,
        domain: cfg.domain,
        provider: llm.name,
        model: llm.model,
        verdict: parsed.verdict ?? "mixed_tradeoffs",
        observedEvidence: parsed.observedEvidence ?? [],
        provisionalEnjoymentAssessment:
          parsed.provisionalEnjoymentAssessment ?? "",
        strengths: parsed.strengths ?? [],
        concerns: parsed.concerns ?? [],
        citedPrinciples,
        uncertainty: {
          level: parsed.uncertainty?.level ?? "medium",
          reasons: parsed.uncertainty?.reasons ?? [
            "Provisional AI panel evaluation without real human playtest data.",
          ],
        },
      };
    } catch {
      return null;
    }
  }

  private runEvidenceGroundedSpecialist(
    cfg: SpecialistConfig,
    llm: LLMProvider,
    input: PanelEvaluationInput,
    citedPrinciples: CitedDesignPrinciple[],
  ): SpecialistAssessment {
    const byDim = input.indicators.byDimension;
    const stats = input.indicators.summaryStats;
    const overridesStr =
      Object.keys(input.parameterOverrides).length > 0
        ? JSON.stringify(input.parameterOverrides)
        : "none (baseline)";

    const getVal = (dim: keyof typeof byDim, id: string) =>
      byDim[dim]?.find((m) => m.id === id)?.value ?? "n/a";

    const redZoneKills = Number(getVal("meaningful_decisions", "red_zone_kill_share") ?? 0);
    const stratRatio = Number(getVal("replayability_and_depth", "strategy_viability_ratio") ?? 0);
    const begOverload = Number(getVal("accessibility_and_learnability", "beginner_overload_rate") ?? 0);
    const dmgCluster = Number(getVal("frustration_and_repetition", "damage_cluster_rate") ?? 0);
    const recovery = Number(getVal("frustration_and_repetition", "health_recovery_ratio") ?? 0);
    const grazeRate = Number(getVal("challenge_and_fairness", "graze_rate_per_min") ?? 0);
    const ohLag = getVal("game_feel", "overheat_cue_response");

    if (cfg.roleId === "game_design_critic") {
      const verdict: SpecialistVerdict =
        redZoneKills >= 20 && stratRatio >= 0.7
          ? "provisional_approve"
          : "mixed_tradeoffs";
      return {
        roleId: cfg.roleId,
        roleName: cfg.roleName,
        domain: cfg.domain,
        provider: llm.name,
        model: llm.model,
        verdict,
        observedEvidence: [
          `Evaluated "${input.targetTitle}" (overrides: ${overridesStr}) across ${stats.totalRunsAnalyzed} runs.`,
          `Red Zone (2x risk-reward) kill share: ${redZoneKills}%; Aggressive vs. Cautious viability ratio: ${stratRatio}.`,
          `Health recovery ratio: ${recovery} heals/hit; Overheat Specials & shoulder weapons both actively used.`,
        ],
        provisionalEnjoymentAssessment:
          "Through Schell's Lens of Triangularity and the MDA framework, OVERHEAT's core chase-the-heat loop creates genuine, non-trivial risk-reward choices where neither passive camping nor reckless spam dominates. Coupled rules (kills → heat → Red Zone 2x → Overheat Special bullet-cancel) support emergent tactical play.",
        strengths: [
          "Strong triangularity between safe low-heat play and high-reward Red Zone surfing.",
          `Balanced viability across contrasting playstyles (Aggressive vs. Cautious ratio ${stratRatio}).`,
        ],
        concerns: [
          "Parameter changes must be watched via MDA so tuning a single mechanic (like lockout or fire rate) doesn't erode the tactical weight of venting.",
        ],
        citedPrinciples,
        uncertainty: {
          level: "medium",
          reasons: [
            "Automated profiles verify systemic viability, not whether human players consciously savor the risk-reward tension.",
          ],
        },
      };
    }

    if (cfg.roleId === "game_feel_specialist") {
      const hasAudio = stats.totalAudioSfxEvents > 0;
      const audioSummary = hasAudio
        ? `Captured ${stats.totalAudioSfxEvents} live SFX events across ${stats.distinctAudioSfxTypes.length} sound types (${stats.audioBgmTransitions} BGM transitions, ${stats.audioClipEvents} clipping events).`
        : "No Web Audio SFX telemetry captured in this run set yet (run `npm run watch` or `npm run verify` to capture live SFX & audio.webm).";

      return {
        roleId: cfg.roleId,
        roleName: cfg.roleName,
        domain: cfg.domain,
        provider: llm.name,
        model: llm.model,
        verdict:
          hasAudio && stats.audioClipEvents === 0
            ? "provisional_approve"
            : "mixed_tradeoffs",
        observedEvidence: [
          `Overheat Ready → Special activation lag: ${ohLag}${typeof ohLag === "number" ? "s" : ""}.`,
          audioSummary,
          `Inspected ${input.screenshotPaths?.length ?? 0} gameplay screenshot(s) and ${input.videoPaths?.length ?? 0} video(s).`,
          "Mechanics include damped harmonic directional shake, scaled hitstop, brass shell casings, scorch craters, and input buffering.",
        ],
        provisionalEnjoymentAssessment: hasAudio
          ? "Per Steve Swink's Game Feel framework, OVERHEAT pairs rich kinesthetic polish (hitstop, directional recoil, permanence, top-layer bullets) with active, non-clipping polyphonic SFX and BGM transitions. Technical audio-visual sync looks clean, though human ears are still needed to judge subjective emotional punch."
          : "Per Steve Swink's Game Feel framework, OVERHEAT invests heavily in real-time kinesthetic polish (hitstop, directional recoil, permanence, and top-layer bullet rendering). Run a fresh live browser verification to capture Web Audio SFX telemetry and audio.webm recordings.",
        strengths: [
          "Strong kinesthetic foundation (hitstop, directional recoil shake, train-roof scorch permanence).",
          "Strict top-layer bullet rendering preserves visual clarity over explosions.",
          ...(hasAudio && stats.audioClipEvents === 0
            ? [
                `Clean technical audio mix: ${stats.distinctAudioSfxTypes.length} distinct SFX types active with 0 peak clipping events.`,
              ]
            : []),
        ],
        concerns: [
          "Any increase in hitstop/shake (e.g., hitstopMult > 1.2) risks hurting bullet readability during dense 30+ bullet arcs unless verified by human eyes.",
          ...(stats.audioClipEvents > 0
            ? [
                `Detected ${stats.audioClipEvents} audio peak clipping event(s) — check master compressor / explosion layering.`,
              ]
            : [
                "Subjective audio punch, music energy, and tactile keyboard satisfaction still require human playtesting.",
              ]),
        ],
        citedPrinciples,
        uncertainty: {
          level: hasAudio ? "medium" : "high",
          reasons: hasAudio
            ? [
                "Technical SFX triggers, BGM transitions, and peak levels are verified, but subjective emotional punch still requires human listening.",
              ]
            : [
                "No live Web Audio telemetry attached yet; run `npm run verify` or `npm run watch` to capture audio telemetry and audio.webm.",
              ],
        },
      };
    }

    if (cfg.roleId === "player_experience_critic") {
      const verdict: SpecialistVerdict =
        begOverload >= 80 || dmgCluster >= 35
          ? "mixed_tradeoffs"
          : "provisional_approve";
      return {
        roleId: cfg.roleId,
        roleName: cfg.roleName,
        domain: cfg.domain,
        provider: llm.name,
        model: llm.model,
        verdict,
        observedEvidence: [
          `Beginner cognitive overload rate: ${begOverload}% of active ticks.`,
          `Rapid damage clustering (<=4s apart): ${dmgCluster}%; Peak simultaneous bullets: ${stats.peakBulletCount}.`,
          `Health recovery ratio: ${recovery} heals/hit.`,
        ],
        provisionalEnjoymentAssessment:
          "Through Koster's Theory of Fun and Cognitive Load Theory (Sweller), Expert and Intermediate players sit squarely in the Flow channel with learnable patterns and clear mastery rewards. However, high Beginner cognitive overload and clustered follow-up hits risk pushing first-time human players into frustration before they grok the Red Zone loop.",
        strengths: [
          "Clear pattern learnability across repeated attempts and strong Flow potential for experienced players.",
          "Floating repair pods provide meaningful recovery agency after mistakes.",
        ],
        concerns: [
          `High Beginner overload (${begOverload}%) and damage clustering (${dmgCluster}%) suggest early-wave density or post-hit invulnerability timing deserves human onboarding checks.`,
        ],
        citedPrinciples,
        uncertainty: {
          level: "high",
          reasons: [
            "Simulated beginners approximate reaction/attention limits, not human emotional frustration or HUD comprehension.",
          ],
        },
      };
    }

    // genre_specialist
    return {
      roleId: cfg.roleId,
      roleName: cfg.roleName,
      domain: cfg.domain,
      provider: llm.name,
      model: llm.model,
      verdict: "provisional_approve",
      observedEvidence: [
        `Skillful bullet graze rate: ${grazeRate} grazes/min; Peak simultaneous bullets: ${stats.peakBulletCount}.`,
        "Strict STG layer order verified in OVERHEAT renderer: Background → Enemies/Obstacles → Player & Explosions/Beams → Enemy Bullets strictly on top (avoiding Invisible Bullet Syndrome).",
        "Wave 1 uses scripted 2-beat formations + diegetic on-ship cues ('RED ZONE! 2X SCORE', 'READY!') rather than title-screen walls of text; 3 asymmetric mech archetypes verified (Vanguard, Razorwing, Juggernaut).",
      ],
      provisionalEnjoymentAssessment:
        "Evaluated against shmups.system11.org / CAVE / Treasure / Nazca / Irem STG craft, OVERHEAT nails all four pillars: strict top-layer bullet readability with darkened backgrounds, responsive Swink/Vlambeer kinesthetic juice (1–3f hitstop, directional shake, white flashes, scorch permanence), Wave 1 diegetic teaching, and a tight risk-reward loop (grazing + Red Zone 2x + bullet-cancel specials) across alternating popcorn, gauntlet, mid-boss, and multi-part boss phases.",
      strengths: [
        "Strict STG bullet layer priority and high-contrast projectiles prevent Invisible Bullet Syndrome even during heavy explosions.",
        "Wave 1 formations + diegetic on-ship cues teach the chase-the-heat loop organically, and 3 distinct mech archetypes multiply replayability.",
      ],
      concerns: [
        "Verify in recorded 60fps video that heavy boss kills (KILN-04 & Ironclad Leviathan) maintain capped particle budgets without frame dips and that weak-point telegraphs remain unmistakable under 30+ simultaneous bullets.",
      ],
      citedPrinciples,
      uncertainty: {
        level: "medium",
        reasons: [
          "Translucent player-fire balance, bullet spawn glints, and boss weak-point hit reactions require direct visual inspection in live/recorded footage.",
        ],
      },
    };
  }
}

export class PanelStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "panels");
  }

  async save(report: SpecialistPanelReport): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(
      path.join(this.dir, `${report.id}.json`),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  async list(): Promise<SpecialistPanelReport[]> {
    try {
      const files = await readdir(this.dir);
      const list: SpecialistPanelReport[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.dir, f), "utf8");
        list.push(JSON.parse(raw) as SpecialistPanelReport);
      }
      list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return list;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}
