import type { PlayerPersona } from "../core/types.js";

/**
 * Default suite of player personas spanning skill levels and playstyles.
 * Simulating diverse players helps detect changes that only benefit one
 * archetype (or accidentally flatten skill expression).
 */
export const DEFAULT_PERSONAS: readonly PlayerPersona[] = [
  {
    id: "novice-cautious",
    name: "Novice (Cautious)",
    skillLevel: "novice",
    playstyle: "cautious",
    reactionTimeMs: 420,
    riskTolerance: 0.2,
    explorationRate: 0.35,
    description:
      "New player still learning controls and mechanics; plays conservatively and reacts slower to sudden hazards.",
  },
  {
    id: "intermediate-balanced",
    name: "Intermediate (Balanced)",
    skillLevel: "intermediate",
    playstyle: "balanced",
    reactionTimeMs: 260,
    riskTolerance: 0.5,
    explorationRate: 0.4,
    description:
      "Familiar with the core loop; balances safety with moderate risk-reward opportunities.",
  },
  {
    id: "intermediate-aggressive",
    name: "Intermediate (Aggressive)",
    skillLevel: "intermediate",
    playstyle: "aggressive",
    reactionTimeMs: 240,
    riskTolerance: 0.85,
    explorationRate: 0.3,
    description:
      "Pushes mechanics to their limits (e.g., high heat / combo chains) chasing momentum and high scores.",
  },
  {
    id: "expert-perfectionist",
    name: "Expert (Perfectionist)",
    skillLevel: "expert",
    playstyle: "perfectionist",
    reactionTimeMs: 165,
    riskTolerance: 0.65,
    explorationRate: 0.2,
    description:
      "Experienced player with crisp timing who tests skill ceilings, fairness of edge cases, and mastery depth.",
  },
  {
    id: "curious-explorer",
    name: "Curious Explorer",
    skillLevel: "intermediate",
    playstyle: "explorer",
    reactionTimeMs: 300,
    riskTolerance: 0.55,
    explorationRate: 0.9,
    description:
      "Experiments with unconventional strategies and edge-case interactions to probe emergent gameplay.",
  },
];

export function getPersonaById(id: string): PlayerPersona | undefined {
  return DEFAULT_PERSONAS.find((p) => p.id === id);
}
