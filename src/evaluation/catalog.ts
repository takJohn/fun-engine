import type {
  DimensionDefinition,
  EvaluationDimensionId,
} from "./dimensions.js";

/**
 * Canonical definitions of the 8 independent gameplay quality dimensions,
 * including qualitative assessment methods and known proxy limitations.
 */
export const EVALUATION_DIMENSIONS: readonly DimensionDefinition[] = [
  {
    id: "challenge_and_fairness",
    name: "Challenge & Fairness",
    summary:
      "Whether danger feels readable, earned, and proportionate to player skill rather than arbitrary or unavoidable.",
    qualitativeAssessmentMethods: [
      "Frame-by-frame review of damage/death clips in recorded WebM replays to judge whether hits were avoidable.",
      "Human playtest debriefs asking whether deaths felt like player mistakes or unfair spikes.",
    ],
    knownLimitations: [
      "Low survival time does not prove unfairness; some great arcade games are intentionally lethal.",
      "High completion rates can mask trivialized difficulty rather than fair challenge.",
    ],
  },
  {
    id: "meaningful_decisions",
    name: "Meaningful Player Decisions",
    summary:
      "Whether players face genuine tactical trade-offs (risk vs. reward, positioning, resource timing) with clear consequences.",
    qualitativeAssessmentMethods: [
      "Observe whether human players deliberately weigh competing choices (e.g., holding 100% heat for 2x score vs. popping a special to clear bullets).",
      "Inspect whether dominant one-button strategies make other mechanics irrelevant.",
    ],
    knownLimitations: [
      "Frequent ability usage alone does not prove decisions were thoughtful; spamming on cooldown also raises usage counts.",
    ],
  },
  {
    id: "game_feel",
    name: "Game Feel & Sensory Satisfaction",
    summary:
      "Kinesthetic responsiveness, audiovisual punch, hit feedback, and tactile pleasure of movement and combat.",
    qualitativeAssessmentMethods: [
      "Direct human playtesting with audio enabled to judge hitstop, screen shake, muzzle flash, SFX punch, and movement weight.",
      "Visual inspection of screenshots and recorded gameplay for sprite clarity and visual contrast.",
    ],
    knownLimitations: [
      "Headless browser telemetry and static screenshots cannot measure audio timing, controller feel, or emotional satisfaction.",
      "Movement efficiency proxies only approximate control smoothness.",
    ],
  },
  {
    id: "pacing_and_flow",
    name: "Pacing & Flow",
    summary:
      "Rhythm of tension and release across waves, absence of dead air, and smooth escalation without jarring difficulty cliffs.",
    qualitativeAssessmentMethods: [
      "Review full-stage intensity curves alongside recorded video to see if quiet beats feel like welcome breathers or boring lulls.",
      "Ask human players where engagement peaked and where momentum dragged.",
    ],
    knownLimitations: [
      "Short gaps between spawns can be intentional dramatic pauses before a boss rather than dull inactivity.",
    ],
  },
  {
    id: "replayability_and_depth",
    name: "Replayability & Strategic Depth",
    summary:
      "Whether multiple viable playstyles, mastery ceilings, and scoring systems reward repeated runs.",
    qualitativeAssessmentMethods: [
      "Compare viability and enjoyment across multiple mechs, personalities, and score-chasing strategies.",
      "Track whether human players voluntarily want to replay after finishing or dying.",
    ],
    knownLimitations: [
      "Simulated personality spread only tests scripted archetypes; true strategic depth requires creative human players.",
    ],
  },
  {
    id: "accessibility_and_learnability",
    name: "Accessibility & Learnability",
    summary:
      "How clearly new players can read threats, understand core mechanics, and improve across early attempts without lowering the expert ceiling.",
    qualitativeAssessmentMethods: [
      "First-time human playtest observation (think-aloud protocol) during the first 60 seconds.",
      "Check visual readability of enemy bullets vs. background/explosions in screenshots and replays.",
    ],
    knownLimitations: [
      "Simulated beginner learning curves model parameterized familiarity, not genuine human comprehension of UI or rules.",
    ],
  },
  {
    id: "creativity_and_emergence",
    name: "Creativity & Emergence",
    summary:
      "Whether interacting mechanics (e.g., grazing + Red Zone + bullet-cancel specials + boss weak points) combine into expressive, unscripted moments.",
    qualitativeAssessmentMethods: [
      "Review exploratory playtester recordings and human clips for unexpected tactics or expressive combos.",
      "Inspect whether mechanics reinforce each other or operate in isolated silos.",
    ],
    knownLimitations: [
      "Emergence is inherently difficult to quantify automatically; scripted controllers rarely invent genuinely novel strategies.",
    ],
  },
  {
    id: "frustration_and_repetition",
    name: "Frustration & Unnecessary Repetition",
    summary:
      "Presence of tedious enemy loops, unfair death spirals, lack of recovery opportunities, or repetitive early sections after restarts.",
    qualitativeAssessmentMethods: [
      "Watch repeated-attempt human sessions to spot sighs, fatigue, or boredom during early waves.",
      "Examine death-clustering timestamps and recovery pickup availability.",
    ],
    knownLimitations: [
      "High enemy-type repetition in an opening tutorial phase can be good onboarding rather than tedious repetition.",
    ],
  },
];

export function getDimensionDefinition(
  id: EvaluationDimensionId,
): DimensionDefinition {
  const def = EVALUATION_DIMENSIONS.find((d) => d.id === id);
  if (!def) throw new Error(`Unknown evaluation dimension: ${id}`);
  return def;
}
