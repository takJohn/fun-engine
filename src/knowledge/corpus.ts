import type { KnowledgePrinciple } from "./types.js";

/**
 * Curated, legally accessible game design knowledge base synthesizing
 * established design principles, academic frameworks, and genre craft.
 * Used for Retrieval-Augmented Generation (RAG) by the 4-specialist panel
 * without requiring model fine-tuning.
 */
export const GAME_DESIGN_KNOWLEDGE_BASE: readonly KnowledgePrinciple[] = [
  // --- The Art of Game Design (Jesse Schell) ---
  {
    id: "schell-meaningful-choices",
    framework: "The Art of Game Design (Jesse Schell)",
    title: "Meaningful & Triangularity Choices (Risk vs. Reward)",
    domains: ["game_design", "player_experience"],
    summary:
      "Exciting decisions present triangularity: a safe low-reward option vs. a risky high-reward option where neither dominates in every situation.",
    diagnosticQuestions: [
      "Does the player face real trade-offs between safe play and high-reward play?",
      "Is there a degenerate dominant strategy that makes other options irrelevant?",
    ],
    keywords: [
      "choice",
      "risk",
      "reward",
      "red zone",
      "trade-off",
      "dominant",
      "strategy",
      "overheat",
      "special",
      "multiplier",
    ],
    citation: "Schell, The Art of Game Design — Lens of Triangularity & Meaningful Choices",
  },
  {
    id: "schell-endogenous-value",
    framework: "The Art of Game Design (Jesse Schell)",
    title: "Endogenous Value & Earned Rewards",
    domains: ["game_design", "player_experience"],
    summary:
      "In-game resources, multipliers, and upgrades feel rewarding only when they matter inside the game's tension loop and feel earned through skillful play.",
    diagnosticQuestions: [
      "Do score multipliers and specials feel earned rather than automatically handed out?",
      "Does inflating a reward undermine the tension that made it exciting?",
    ],
    keywords: [
      "score",
      "reward",
      "multiplier",
      "upgrade",
      "pickup",
      "earned",
      "inflation",
      "value",
    ],
    citation: "Schell, The Art of Game Design — Lens of Endogenous Value",
  },
  {
    id: "schell-fairness-symmetry",
    framework: "The Art of Game Design (Jesse Schell)",
    title: "Perceived Fairness & Readable Agency",
    domains: ["game_design", "player_experience"],
    summary:
      "Players forgive lethal difficulty when they immediately understand why they got hit and believe they could have avoided it with better execution.",
    diagnosticQuestions: [
      "Do deaths feel attributable to player mistakes rather than unavoidable RNG or clutter?",
      "Can skilled players reliably avoid damage that hits beginners?",
    ],
    keywords: [
      "fairness",
      "avoidable",
      "unavoidable",
      "damage",
      "hits",
      "death",
      "bullet",
      "readability",
    ],
    citation: "Schell, The Art of Game Design — Lens of Fairness",
  },

  // --- Game Feel (Steve Swink) ---
  {
    id: "swink-realtime-control",
    framework: "Game Feel (Steve Swink)",
    title: "Asymmetric Movement Envelopes, Camera Lead & Input Buffering",
    domains: ["game_feel", "genre"],
    genres: ["shmup", "arcade", "action"],
    summary:
      "Use asymmetric movement envelopes (fast acceleration, extra-snappy reversal counter-thrust, controlled glide on release) plus subtle spatial camera lead, and buffer key combat inputs (specials, secondary weapons) across brief hitstop/cooldown windows so inputs never feel dropped.",
    diagnosticQuestions: [
      "Does reversal counter-thrust feel extra snappy without losing controlled glide on release?",
      "Are specials and secondary weapon inputs buffered across hitstop and cooldown edges so nothing feels dropped?",
      "Does directional screenshake stay damped and tied to weapon recoil and impact direction?",
    ],
    keywords: [
      "control",
      "movement",
      "speed",
      "responsiveness",
      "smoothness",
      "buffer",
      "acceleration",
      "camera lead",
      "reversal",
      "handling",
    ],
    citation: "Swink, Game Feel — Asymmetric Envelopes, Camera Lead & Input Buffering",
  },
  {
    id: "swink-polish-impact",
    framework: "Game Feel (Steve Swink)",
    title: "Vlambeer Kinesthetic Juice, Permanence & 60–144fps Budgets",
    domains: ["game_feel", "genre"],
    genres: ["shmup", "arcade", "action"],
    summary:
      "Layer micro-shake on rapid fire, brief 1–3 frame hitstop on kills/heavy hits (while keeping player weapon cooldowns ticking), solid-white arcade hit flashes, knockback, brass shell casings, and environmental permanence (scorch marks, debris) — while capping active particles and avoiding per-frame gradient allocations so heavy boss kills stay locked at 60–144fps.",
    diagnosticQuestions: [
      "Do 1–3 frame hitstops punctuate kills without freezing weapon cooldown responsiveness?",
      "Are solid-white hit flashes, knockback, casings, and scorch permanence crisp without causing framerate drops during heavy boss kills?",
    ],
    keywords: [
      "hitstop",
      "shake",
      "vlambeer",
      "impact",
      "feedback",
      "juice",
      "permanence",
      "scorch",
      "casings",
      "fps",
      "particles",
      "hit flash",
      "feel",
    ],
    citation: "Vlambeer ('The Art of Screenshake') & Swink (Game Feel) — Juice, Permanence & Frame Budgets",
  },
  {
    id: "swink-audiovisual-sync",
    framework: "Game Feel (Steve Swink)",
    title: "Audiovisual Cue Clarity & State Communication",
    domains: ["game_feel", "player_experience"],
    summary:
      "Critical state transitions (like entering Red Zone or reaching 100% Overheat Ready) must be readable via peripheral vision and audio cues so players never have to take their eyes off incoming bullets.",
    diagnosticQuestions: [
      "Can players sense resource readiness without staring at a corner HUD bar?",
      "Do audio and visual cues reinforce each other cleanly?",
    ],
    keywords: [
      "cue",
      "audio",
      "hud",
      "feedback",
      "red zone",
      "overheat",
      "clarity",
      "readability",
    ],
    citation: "Swink, Game Feel — Multisensory Feedback & Perception",
  },

  // --- A Theory of Fun (Raph Koster) ---
  {
    id: "koster-pattern-mastery",
    framework: "A Theory of Fun (Raph Koster)",
    title: "Fun as Pattern Recognition & Grokking",
    domains: ["player_experience", "game_design"],
    summary:
      "Fun arises when the human brain encounters learnable patterns, forms mental models, and masters them. Pure noise feels frustrating; already-mastered static patterns become boring.",
    diagnosticQuestions: [
      "Do players demonstrably improve as they learn enemy and bullet patterns across attempts?",
      "Do new patterns introduce fresh challenges before earlier patterns become tedious?",
    ],
    keywords: [
      "pattern",
      "learning",
      "mastery",
      "familiarity",
      "repetition",
      "variety",
      "skill",
      "grok",
    ],
    citation: "Koster, A Theory of Fun for Game Design — Patterns & Mastery",
  },
  {
    id: "koster-noise-vs-signal",
    framework: "A Theory of Fun (Raph Koster)",
    title: "Signal-to-Noise Ratio in Onboarding",
    domains: ["player_experience"],
    summary:
      "When too many unfamiliar rules or overlapping hazards hit a new player simultaneously, the brain perceives chaos ('noise') instead of a learnable pattern.",
    diagnosticQuestions: [
      "Are beginners overwhelmed by simultaneous threat density before learning the core loop?",
      "Does the opening minute isolate core skills cleanly before layering complexity?",
    ],
    keywords: [
      "beginner",
      "overload",
      "onboarding",
      "learnability",
      "accessibility",
      "noise",
      "density",
    ],
    citation: "Koster, A Theory of Fun for Game Design — Noise & Cognitive Parsing",
  },

  // --- Rules of Play (Katie Salen & Eric Zimmerman) ---
  {
    id: "salen-meaningful-play",
    framework: "Rules of Play (Salen & Zimmerman)",
    title: "Discernible & Integrated Actions (Meaningful Play)",
    domains: ["game_design"],
    summary:
      "Meaningful play requires actions to be both discernible (immediate, clear outcome) and integrated (the outcome affects the larger arc of the session).",
    diagnosticQuestions: [
      "Does every weapon, graze, and special produce an unmistakable immediate effect?",
      "Do moment-to-moment actions meaningfully shape survival and score across the full stage?",
    ],
    keywords: [
      "meaningful",
      "action",
      "discernible",
      "integrated",
      "weapon",
      "shoulder",
      "graze",
      "special",
    ],
    citation: "Salen & Zimmerman, Rules of Play — Ch. 3: Meaningful Play",
  },
  {
    id: "salen-emergence",
    framework: "Rules of Play (Salen & Zimmerman)",
    title: "Emergent Complexity From Coupled Systems",
    domains: ["game_design", "genre"],
    summary:
      "Simple, tightly coupled rules (e.g., kills build heat, grazing vents heat, specials cancel bullets for chain-multiplied score) generate surprising, expressive player strategies.",
    diagnosticQuestions: [
      "Do mechanics reinforce one another into expressive combos rather than existing in isolation?",
      "Can exploratory players discover creative tactics beyond basic shooting and dodging?",
    ],
    keywords: [
      "emergence",
      "creativity",
      "coupled",
      "combo",
      "graze",
      "heat",
      "chain",
      "exploratory",
    ],
    citation: "Salen & Zimmerman, Rules of Play — Games as Systems of Emergence",
  },

  // --- Game Design Workshop (Tracy Fullerton) ---
  {
    id: "fullerton-dramatic-arc",
    framework: "Game Design Workshop (Tracy Fullerton)",
    title: "Dramatic Arc, Escalation & Tension-Release Pacing",
    domains: ["game_design", "player_experience"],
    summary:
      "Compelling levels alternate escalating tension with brief micro-breathers before major climaxes (mid-boss, final boss) so intensity feels structured rather than fatiguing.",
    diagnosticQuestions: [
      "Does intensity build through recognizable phases with satisfying breathers?",
      "Are there dead lulls that break momentum, or unrelenting walls that cause fatigue?",
    ],
    keywords: [
      "pacing",
      "flow",
      "lull",
      "wave",
      "spawn",
      "boss",
      "escalation",
      "climax",
      "tension",
    ],
    citation: "Fullerton, Game Design Workshop — Dramatic Elements & Pacing",
  },

  // --- MDA Framework ---
  {
    id: "mda-alignment",
    framework: "MDA Framework (Hunicke, LeBlanc & Zubek)",
    title: "Mechanics → Dynamics → Aesthetics Alignment",
    domains: ["game_design"],
    summary:
      "Designers tune Mechanics (numbers, cooldowns, rules) to produce Dynamics (run-time behaviors like heat-surfing or corner-camping) that evoke target Aesthetics (thrill, mastery, tension). Always inspect whether a parameter tweak causes an unintended dynamic.",
    diagnosticQuestions: [
      "Did changing a mechanic produce the intended runtime dynamic across all player profiles?",
      "Did a tuning change accidentally encourage passive camping or reckless spam?",
    ],
    keywords: [
      "mechanics",
      "dynamics",
      "aesthetics",
      "camping",
      "aggressive",
      "cautious",
      "lockout",
      "cooldown",
    ],
    citation: "Hunicke, LeBlanc & Zubek (2004), MDA: A Formal Approach to Game Design",
  },

  // --- Player Psychology, Flow, Mastery & Cognitive Load ---
  {
    id: "psych-flow-channel",
    framework: "Player Psychology, Flow & Cognitive Load",
    title: "Flow Channel Balance (Anxiety vs. Boredom)",
    domains: ["player_experience"],
    summary:
      "Flow occurs when challenge closely tracks player skill. Too much challenge causes anxiety and helplessness; too little causes boredom. Games with wide audiences need clear skill-scaled risk-reward options.",
    diagnosticQuestions: [
      "Do experts stay challenged without beginners hitting an immediate frustration wall?",
      "Are optional risk-reward systems (grazing, Red Zone) letting skilled players self-regulate intensity?",
    ],
    keywords: [
      "flow",
      "challenge",
      "skill",
      "anxiety",
      "boredom",
      "expert",
      "beginner",
      "intermediate",
    ],
    citation: "Csikszentmihalyi (1990), Flow: The Psychology of Optimal Experience",
  },
  {
    id: "psych-cognitive-load",
    framework: "Player Psychology, Flow & Cognitive Load",
    title: "Working Memory & Extraneous Cognitive Load",
    domains: ["player_experience"],
    summary:
      "Human working memory tracks only ~3–4 independent moving objects unless players can chunk patterns. Minimizing extraneous clutter frees mental bandwidth for intrinsic tactical mastery.",
    diagnosticQuestions: [
      "Is cognitive overload coming from rewarding intrinsic patterns or avoidable visual/volley clutter?",
      "Do consecutive hits cluster within seconds when working memory saturates?",
    ],
    keywords: [
      "cognitive",
      "overload",
      "working memory",
      "cluster",
      "frustration",
      "threats",
      "bullets",
    ],
    citation: "Sweller (1988), Cognitive Load Theory & Working Memory Limits",
  },
  {
    id: "psych-recovery-agency",
    framework: "Player Psychology, Flow & Cognitive Load",
    title: "Recovery Opportunities & Comeback Tension",
    domains: ["player_experience", "game_design"],
    summary:
      "Providing scarce, earned recovery opportunities (such as destructible repair pods) turns early mistakes into dramatic comeback arcs instead of hopeless death spirals.",
    diagnosticQuestions: [
      "After taking a hit, does the player still have hope and agency to recover?",
      "Are recovery pickups scarce enough to preserve high stakes?",
    ],
    keywords: [
      "recovery",
      "health",
      "pickup",
      "repair",
      "comeback",
      "frustration",
      "death",
    ],
    citation: "Player Psychology — Perceived Agency & Recovery Loops",
  },

  // --- Genre Principles: Arcade Shmup & Action ---
  {
    id: "shmup-bullet-readability",
    framework: "Genre Principles: Arcade Shmup & Action",
    title: "Readability, No Invisible Bullet Syndrome & Strict STG Layer Priority",
    domains: ["genre", "game_feel"],
    genres: ["shmup", "arcade", "action"],
    summary:
      "Avoid 'Invisible Bullet Syndrome' (shmups.system11.org / CAVE): darken/desaturate backgrounds and keep bright-cored enemy bullets popping at all times. Enforce strict render order (Background → Enemies/Obstacles → Player & Explosions/Beams → Boss Weak-Point HUD → Enemy Bullets on top), slightly translucent player fire, crisp bullet spawn glints, and fair inner hitboxes.",
    diagnosticQuestions: [
      "Are enemy bullets always rendered strictly on top of explosions, beams, and player fire?",
      "Do backgrounds stay darkened/desaturated enough that bright-cored enemy bullets never blend in?",
      "Are player projectiles slightly translucent and enemy hitboxes fair and honest?",
    ],
    keywords: [
      "bullet",
      "readability",
      "invisible bullet",
      "layer",
      "priority",
      "contrast",
      "translucent",
      "hitbox",
      "spawn glint",
      "shmup",
      "cave",
      "density",
    ],
    citation: "shmups.system11.org / CAVE — Strict STG Layer Priority & Bullet Readability",
  },
  {
    id: "shmup-bullet-cancel-catharsis",
    framework: "Genre Principles: Arcade Shmup & Action",
    title: "Risk-Reward Core Loop, Wave 1 Diegetic Teaching & Stage Pacing",
    domains: ["genre", "game_design", "player_experience"],
    genres: ["shmup", "arcade", "action"],
    summary:
      "Build clear risk-reward tension (grazing, kill chains, heat/overdrive meters, bullet-cancel score conversions) and teach the loop in Wave 1 via enemy formations and brief diegetic on-ship cues rather than walls of title-screen text. Alternate pacing between breather/popcorn waves, tactical pressure spikes, mid-bosses, and multi-part destructible bosses with unmistakable weak-point telegraphs.",
    diagnosticQuestions: [
      "Does Wave 1 teach movement, heat buildup, and Overheat Specials through formations and diegetic on-ship cues?",
      "Does the stage alternate breather/popcorn waves with tactical pressure spikes, mid-bosses, and multi-part destructible bosses?",
      "Do boss weak points have unmistakable telegraphs and satisfying hit reactions?",
    ],
    keywords: [
      "bullet cancel",
      "special",
      "overheat",
      "lockout",
      "catharsis",
      "score",
      "graze",
      "chain",
      "wave 1",
      "diegetic",
      "popcorn",
      "mid-boss",
      "weak point",
      "pacing",
    ],
    citation: "CAVE / Treasure / Nazca / Irem — Risk-Reward Core Loop & Stage Pacing",
  },
  {
    id: "shmup-roster-archetypes",
    framework: "Genre Principles: Arcade Shmup & Action",
    title: "Asymmetric Ship/Mech Archetypes for Replayability",
    domains: ["genre", "game_design"],
    genres: ["shmup", "arcade", "action"],
    summary:
      "Distinct playable units (Balanced All-Rounder, High-Speed Glass Cannon, Heavy Armored Siege) multiply replayability by letting players self-select their preferred risk-reward curve.",
    diagnosticQuestions: [
      "Does each mech feel genuinely distinct in speed, armor, and special payoff?",
      "Does each mech remain viable without one unit dominating all skill tiers?",
    ],
    keywords: [
      "mech",
      "vanguard",
      "razorwing",
      "juggernaut",
      "replayability",
      "archetype",
      "variety",
      "balance",
    ],
    citation: "Arcade STG Craft — Asymmetric Ship Archetypes & Replayability",
  },
];
