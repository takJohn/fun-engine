# Fun Engine — Phase 2 Validation Report
**Human-Like Automated Playtesting & Profile Differentiation**

> **Core Principle:** Simulated players are approximate models of human behaviour and cognitive limitations — **never** accurate substitutes for real human playtesters.

---

## 1. Root-Cause Investigation (Why Profiles Previously Converged)

Before refactoring, initial Phase 2 runs showed `beginner` and `expert` performing too similarly in both the offline simulator (`expert` 70k vs `beginner` 52k, with `cautious` outscoring `expert`) and early live Chromium runs (`expert` taking 3–5 hits in 18s and dying at 95s). Investigation of telemetry and controller code identified **five concrete root causes**:

1. **Disconnected Dodge vs. Aim Modes:** Previously, when no bullet was directly on a collision course, the controller entered an aiming branch that steered straight toward the next enemy — frequently flying *directly into adjacent bullets* on the way.
2. **Single-Point Lookahead Blind Spot:** Checking bullet clearance at only one future timestamp (`t = 0.24s`) allowed the controller to fly *through* a bullet at `t = 0.08s` because the bullet had already passed by `t = 0.24s`.
3. **Bridge Field Mismatch & Missing Boss Dimensions:** OVERHEAT stores bullet radius in `b.radius` (not `b.r`), and multi-part bosses (`Kiln04MidBoss`, `IroncladLeviathan`) needed their visible `w`/`h` reflected in `radius` so agents could judge boss clearance visually.
4. **Conflated Skill & Personality + Artificial Random Mistakes:** Earlier profiles bundled `skillTier` and `motivation` into 6 rigid presets and relied on an artificial random `mistakeProbability` coin flip rather than letting lower performance emerge from realistic cognitive limits.
5. **Evaluation Cap Compression:** Short 18–20s browser caps and 30s simulated caps compressed survival distributions before escalating waves separated skill tiers.

---

## 2. Architectural Improvements

### 2.1 Orthogonal Skill × Personality Separation (`src/players/profiles.ts`)
Skill and personality are now completely independent, composable axes via `composePlayerProfile(skill, personality)`:

| Skill Preset | Reaction Delay | Decision Cadence | Prediction Horizon | Velocity Noise | Threat Capacity | Aim Noise | Heat Mastery |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Beginner** | 420ms ± 110ms | 240ms | 0.08s | 60% | 2 threats | 26px | 0.20 |
| **Intermediate** | 250ms ± 55ms | 120ms | 0.22s | 28% | 5 threats | 13px | 0.58 |
| **Expert** | 130ms ± 20ms | 35ms | 0.40s | 6% | 14 threats | 4px | 0.95 |

Personalities (`balanced`, `aggressive`, `cautious`, `exploratory`) govern `preferredXFraction`, `riskTolerance`, `riskRewardChase`, `explorationDrive`, `secondaryAffinity`, and `specialAggression`. Any combination (e.g., `beginner-aggressive`, `expert-aggressive`, `beginner-cautious`, `expert-cautious`) can be run on the fly or added via JSON in `.fun-engine/profiles/*.json`.

### 2.2 Competent Expert Controller & Natural Limitations (`src/players/human-model.ts`)
- **Zero hidden state:** Consumes strictly `VisibleObservation` (`window.__FUN_ENGINE_OBSERVATION__`, on-screen `480×270` entities & HUD only — no enemy HP, spawn timers, or future scripts).
- **Zero artificial random mistakes:** Lower skill emerges naturally from delayed perception buffers, slower re-planning cadence (`decisionIntervalMs`), shorter/noisier trajectory foresight, smaller simultaneous-threat tracking capacity (causing cognitive overload), aiming imprecision, and weaker heat/special timing.
- **Unified 9-direction multi-step predictive planner:** Evaluates all 9 movement directions across 5 future timesteps (with perception-lag compensation), combining hard collision avoidance with soft target-chaining, safe pickup pursuit, and defensive/offensive Overheat Special timing.

---

## 3. Controlled Multi-Seed Validation Results

### 3.1 High-Volume Controlled Simulation (`pop-overheat-18baa1cb`)
**Conditions:** 8 profiles × 15 identical seeds (`2026..3440`, 120 total runs), 45s escalating 3-phase scenario, identical rules and difficulty.

| Profile | Score (mean ± sd) | Survival (s) | Hits Taken | Avg X (px) | Spatial Cells | Red Zone % | Move Eff | Overload | Learning ΔFam |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **beginner** | 73,358 ± 29,081 | 36.1 | 5.4 | 167.9 | 19.8 | 20% | 0.89 | 82% | +0.296 |
| **intermediate** | 100,768 ± 28,342 | 40.5 | 5.6 | 108.0 | 17.3 | 22% | 0.89 | 57% | +0.292 |
| **expert** | **158,085 ± 13,374** | **45.0** | **0.9** | 92.9 | 14.5 | **29%** | **0.92** | **8%** | +0.424 |
| **aggressive** | 112,332 ± 26,125 | 43.2 | 5.1 | **175.9** | 21.1 | 23% | 0.89 | 57% | +0.291 |
| **cautious** | 106,445 ± 25,479 | 41.9 | 5.1 | **95.8** | 16.3 | 24% | 0.91 | 51% | +0.389 |
| **exploratory** | 61,213 ± 27,104 | 32.4 | 6.0 | 225.4 | **21.6** | 21% | 0.90 | 54% | +0.422 |
| **beginner-aggressive** | 70,358 ± 24,419 | 38.1 | 6.1 | 243.2 | 22.7 | 21% | 0.89 | 81% | +0.327 |
| **expert-aggressive** | **161,122 ± 11,155** | **45.0** | **0.5** | 165.2 | 18.5 | 23% | **0.92** | **5%** | +0.446 |

**Statistical Effect Sizes (15 seeds/profile):**
- `expert` vs `beginner` **[score]**: `d = 3.616` (**large**), `t = 9.904`
- `expert` vs `beginner` **[hitsTaken]**: `d = -4.277` (**large**), `t = -11.714`
- `expert` vs `beginner` **[survivalSec]**: `d = 1.666` (**large**), `t = 4.562`
- `expert` vs `beginner` **[redZoneRatio]**: `d = 1.703` (**large**), `t = 4.663`
- `expert` vs `intermediate` **[score]**: `d = 2.499` (**large**), `t = 6.843`
- `intermediate` vs `beginner` **[score]**: `d = 0.922` (**large**), `t = 2.526`
- `aggressive` vs `cautious` **[avgPlayerX]**: `d = 2.798` (**large**), `t = 7.661`
- `exploratory` vs `cautious` **[spatialCoverage]**: `d = 1.812` (**large**), `t = 4.963`
- `expert-aggressive` vs `beginner-aggressive` **[score]**: `d = 4.619` (**large**), `t = 12.650`

### 3.2 Controlled Live Chromium Study Against Real OVERHEAT (`pop-overheat-f5a0a6a2`)
**Conditions:** Real isolated OVERHEAT Vite build in headless Chromium, 2 identical seeds (`2026`, `2127`), 45s cap.

| Profile | Score (mean ± sd) | Survival (s) | Hits Taken | Avg X (px) | Red Zone % | Move Eff | Overload | Learning ΔFam |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **beginner** | 51,763 ± 24,513 | 25.4s | 5.5 | 95.6 | 21% | 0.97 | 86% | +0.153 |
| **intermediate** | 73,075 ± 25,500 | 33.0s | 4.0 | 97.2 | 17% | 0.98 | 49% | +0.128 |
| **expert** | **139,263 ± 9,538** | **42.9s (no-hit!)** | **0.0** | 89.0 | 18% | **0.99** | **8%** | +0.160 |

**Live Browser Effect Sizes:**
- `expert` vs `beginner` **[score]**: `d = 3.327` (**large**)
- `expert` vs `beginner` **[survivalSec]**: `d = 4.128` (**large**)
- `expert` vs `beginner` **[hitsTaken]**: `d = -11.000` (**large**) — `expert` took **0.0 hits** across both 45s runs!
- `expert` vs `intermediate` **[score]**: `d = 2.431` (**large**)
- `intermediate` vs `beginner` **[score]**: `d = 0.603` (**medium**)

Additionally, a 6-profile live browser sweep (`pop-overheat-86eeb89d`) confirmed personality separation directly in OVERHEAT: `aggressive` averaged `218.9px` X vs `cautious` `52.3px`, and `exploratory` covered `17` spatial cells vs `cautious` `8`.

---

## 4. Human Gameplay Calibration

Fun Engine includes `CalibrationStore` (`src/players/calibration.ts`) and `npm run cli -- calibrate`:

```bash
npm run cli -- calibrate --label "Tak" --skill expert --score 145000 --survival 45 --hits 1 --seed 2026 --notes "Baseline human run"
```

Human calibration samples are stored under `.fun-engine/calibration/` and automatically compared against the latest population study (`scoreRatio`, `survivalDeltaSec`, `hitsDelta`) so profile parameters can be iteratively tuned against real human runs.

---

## 5. Honest Remaining Limitations

1. **Human Calibration Samples Pending:** The calibration harness is implemented and tested, but no real human OVERHEAT calibration runs have been recorded yet. Profile reaction/prediction parameters should be calibrated once you record 2–3 human baseline runs.
2. **Multi-Part Boss Target Selection (Phase 3 & Phase 5):** While `expert` now clears *The Drop* and enters *The Gauntlet* cleanly with 0 hits, boss-specific weak-point targeting (e.g., *KILN-04*'s rear yellow fuel tank or *Ironclad Leviathan*'s Gatling/Missile mounts) is not explicitly modeled because the controller intentionally stays game-agnostic.
3. **Browser Timing Jitter:** Real browser runs use wall-clock `requestAnimationFrame` + Playwright keyboard IPC (~30ms cadence), introducing slight run-to-run variance even on identical seeds compared to the deterministic 10Hz simulator.
4. **Red Zone % Sensitivity:** In the live browser run, `beginner` spent 21% in Red Zone vs `expert` 18% because `expert` popped Overheat Specials (resetting heat to 0%) more effectively while clearing waves faster; future heat-management evaluation should pair Red Zone % with kills-in-Red-Zone and bullet-cancel efficiency.
5. **Single Default Mech:** Default validation runs used `MK-IV Vanguard`; multi-mech validation (`VX-09 Razorwing`, `HV-88 Juggernaut`) should be included in Phase 3 experiments.
