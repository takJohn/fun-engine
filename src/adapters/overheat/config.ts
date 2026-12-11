import { loadLocalConfig } from "../../core/config.js";
import type {
  GameDescriptor,
  GameSource,
  TunableParameter,
} from "../../core/types.js";

export const OVERHEAT_DEFAULT_URL = "https://takjohn.github.io/overheat/";

/**
 * Tunable parameters grounded directly in OVERHEAT's real MECH_ROSTER and
 * gameplay loop (src/entities.js).
 */
export const OVERHEAT_TUNABLE_PARAMETERS: TunableParameter[] = [
  {
    key: "mechId",
    label: "Playable Mech",
    type: "enum",
    defaultValue: "vanguard",
    options: ["vanguard", "razorwing", "juggernaut"],
    description:
      "Selects which mech from MECH_ROSTER is deployed (MK-IV Vanguard, VX-09 Razorwing, HV-88 Juggernaut).",
  },
  {
    key: "speedMult",
    label: "Mech Speed Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.6,
    max: 1.6,
    step: 0.05,
    description:
      "Multiplier on the selected mech's movement speed and acceleration.",
  },
  {
    key: "attackMult",
    label: "Weapon Damage Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.6,
    max: 1.8,
    step: 0.05,
    description: "Multiplier applied on top of the mech's base attackMult.",
  },
  {
    key: "rateMult",
    label: "Fire Rate Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.6,
    max: 1.8,
    step: 0.05,
    description: "Multiplier applied on top of the mech's base rateMult.",
  },
  {
    key: "shoulderCdMult",
    label: "Shoulder Weapon Cooldown Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.5,
    max: 1.8,
    step: 0.05,
    description:
      "Multiplier on shoulderMaxCd (Lock-On Missiles / Blitz Rail-Lance / Siege Mortar).",
  },
  {
    key: "lockoutDurationMult",
    label: "Overheat Lockout Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.5,
    max: 2.0,
    step: 0.05,
    description: "Multiplier on post-special lockoutDuration.",
  },
  {
    key: "heatGainMult",
    label: "Reactor Heat Gain Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.5,
    max: 2.0,
    step: 0.05,
    description:
      "Multiplier on heat gained from landing hits and kills toward the 80% Red Zone and 100% Overheat Special.",
  },
  {
    key: "maxHpOffset",
    label: "Armor Offset",
    type: "number",
    defaultValue: 0,
    min: -2,
    max: 3,
    step: 1,
    description: "Integer adjustment to the selected mech's starting maxHp.",
  },
  {
    key: "enemyFireRateMult",
    label: "Enemy Attack Rate Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.6,
    max: 1.6,
    step: 0.05,
    description:
      "Multiplier on enemy firing cadence (lower = slightly longer cooldown between enemy volleys).",
  },
  {
    key: "bulletSpeedMult",
    label: "Enemy Bullet Speed Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.7,
    max: 1.4,
    step: 0.05,
    description:
      "Multiplier on enemy projectile speed (affects bullet density and dodging window).",
  },
  {
    key: "spawnIntervalMult",
    label: "Wave Spawn Pacing Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.7,
    max: 1.5,
    step: 0.05,
    description:
      "Multiplier on spacing between enemy waves (higher = slightly more breathing room; lower = denser action).",
  },
  {
    key: "grazeHeatVentMult",
    label: "Graze Risk-Reward Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.5,
    max: 2.0,
    step: 0.1,
    description:
      "Multiplier on heat-vent and score bonus earned from 8px bullet grazes.",
  },
  {
    key: "pickupFrequencyMult",
    label: "Supply Pod Frequency Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.6,
    max: 1.8,
    step: 0.1,
    description:
      "Multiplier on floating Health Repair & Weapon Power-Up supply pod frequency.",
  },
  {
    key: "redZoneScoreMult",
    label: "Red Zone Score Multiplier",
    type: "number",
    defaultValue: 2.0,
    min: 1.5,
    max: 3.0,
    step: 0.25,
    description:
      "Score multiplier active while operating in the 80-100% Red Zone (default 2.0x).",
  },
  {
    key: "hitstopMult",
    label: "Hitstop & Impact Feel Multiplier",
    type: "number",
    defaultValue: 1.0,
    min: 0.5,
    max: 1.8,
    step: 0.1,
    description:
      "Multiplier on kinesthetic hitstop and directional screen-shake intensity.",
  },
  {
    key: "gameMode",
    label: "Experimental Game Mode",
    type: "enum",
    defaultValue: "standard",
    options: [
      "standard",
      "overdrive_blitz",
      "graze_vampire",
      "glass_cannon",
      "bullet_time_vent",
    ],
    description:
      "Phase 6 structural gameplay mode: overdrive_blitz (rapid heat + extended Red Zone), graze_vampire (grazes repair shield fragments), glass_cannon (high firepower / tight armor), bullet_time_vent (specials briefly slow enemy bullets).",
  },
  {
    key: "enemyBehaviorMod",
    label: "Enemy Behaviour Archetype",
    type: "enum",
    defaultValue: "standard",
    options: [
      "standard",
      "flanking_pressure",
      "telegraphed_burst",
      "kamikaze_swarm",
    ],
    description:
      "Phase 6 structural enemy AI variation: flanking_pressure, telegraphed_burst (spaced high-impact volleys), or kamikaze_swarm (faster aggressive formations).",
  },
  {
    key: "controlSchemeMod",
    label: "Control Scheme & Handling Mod",
    type: "enum",
    defaultValue: "standard",
    options: [
      "standard",
      "twin_pulse_focus",
      "auto_vent_assist",
      "snap_dodge_boost",
    ],
    description:
      "Phase 6 control scheme experiment: twin_pulse_focus (precision focus cadence), auto_vent_assist (auto-triggers vent at 100%), or snap_dodge_boost (extra-snappy reversal counter-thrust).",
  },
  {
    key: "stageNum",
    label: "Stage Number",
    type: "number",
    defaultValue: 1,
    min: 1,
    max: 3,
    step: 1,
    description:
      "Target OVERHEAT stage: 1 = Scrapyard Express (opening_stage), 2 = Sky Foundry (mid_game), 3 = Reactor Citadel (endgame).",
  },
];

export function resolveOverheatSource(options?: {
  localPath?: string;
  gitUrl?: string;
  url?: string;
}): GameSource {
  const localConfig = loadLocalConfig();
  const cfg = localConfig.games?.overheat;

  const localPath =
    options?.localPath ?? process.env.OVERHEAT_REPO_PATH ?? cfg?.localPath;
  if (localPath) {
    return { type: "local", path: localPath };
  }
  const gitUrl = options?.gitUrl ?? process.env.OVERHEAT_GIT_URL ?? cfg?.gitUrl;
  if (gitUrl) {
    return { type: "git", repoUrl: gitUrl };
  }
  return {
    type: "url",
    url: options?.url ?? cfg?.url ?? OVERHEAT_DEFAULT_URL,
  };
}

export function createOverheatDescriptor(source?: GameSource): GameDescriptor {
  return {
    id: "overheat",
    name: "OVERHEAT // Scrapyard Express",
    description:
      "High-framerate 90s pixel-art arcade mech shooter built with Vite, Vanilla JS, and HTML5 Canvas 2D.",
    source: source ?? resolveOverheatSource(),
    mechanicsSummary:
      "Battle across Stage 1: Scrapyard Express in 5 phases (The Drop, The Gauntlet, KILN-04 Mid-Boss, The Bridge Run, Ironclad Leviathan Boss). Landing hits builds Reactor Heat (0-100%); 80-100% Red Zone grants +35% fire rate, +25% damage, and 2x score; 100% locks until Space/Shift unleashes the mech's Overheat Special; grazing enemy bullets vents heat and awards bonus points.",
    tunableParameters: OVERHEAT_TUNABLE_PARAMETERS,
    progressionTarget: {
      stageRole: "opening_stage",
      expectedStageDurationSec: 160,
    },
    metadata: {
      homepage: OVERHEAT_DEFAULT_URL,
      controls: {
        move: [
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          "KeyW",
          "KeyA",
          "KeyS",
          "KeyD",
        ],
        primaryFire: ["KeyZ", "KeyJ"],
        shoulderFire: ["KeyX", "KeyK"],
        overheatSpecial: ["Space", "ShiftLeft", "ShiftRight"],
        pause: ["Escape", "KeyP"],
      },
      mechs: ["vanguard", "razorwing", "juggernaut"],
    },
  };
}
