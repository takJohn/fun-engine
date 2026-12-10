# OVERHEAT // Scrapyard Express — Multidimensional Baseline Evaluation
**Evaluation ID:** `eval-overheat-3db166e2`  
**Baseline Commit:** `b4e4075244185b154e1b4d4173dc24491eefce4f`  
**Data Analyzed:** 31 recorded live telemetry runs, 18 population studies (including controlled 15-seed simulated and multi-seed live Chromium runs), recorded WebM replays, and gameplay screenshots.

> **Methodology Notice:** This baseline evaluation inspects **8 independent quality dimensions** without collapsing them into a single aggregate "fun score". Automated telemetry and simulated player distributions are imperfect proxies — they strictly separate **Observed Evidence** from **Subjective Interpretation**, report **Uncertainty** explicitly, and **never** replace real human playtesting.

---

## Executive Summary

OVERHEAT demonstrates **strong baseline foundations** in **Challenge & Fairness**, **Meaningful Player Decisions**, and **Replayability & Strategic Depth**. Its signature "chase-the-heat" mechanic (80–100% Red Zone 2× score multiplier + 100% Overheat Special bullet-cancel + 8px bullet grazing) drives distinct tactical playstyles (`Aggressive` vs `Cautious` viability ratio `0.95`) and a wide, earned mastery ceiling (`Expert` 0.0 hits across 45s live Chromium runs, `4.15×` score gap over `Beginner`, reaching `399,200` points and defeating Mid-Boss *KILN-04*).

The primary **focus areas for human verification** before Phase 4 experimentation are:
1. **Accessibility & Learnability:** Beginner cognitive overload reaches `86%–94%` during active waves, risking early overwhelm for first-time human players.
2. **Frustration & Damage Clustering:** `38.7%` of hits occur within `<= 4s` of a previous hit, and `41.2%` occur when `>= 14` enemy bullets are simultaneously on screen (peaking at `49` bullets in later phases).
3. **Game Feel & Sensory Satisfaction (High Uncertainty):** Headless telemetry and screenshots cannot verify audio mixing, SFX punch, hitstop rhythm, or keyboard feel — direct human playtesting with audio is required.

---

## 8 Independent Evaluation Dimensions

### 1. Challenge & Fairness — `STRONG` *(Uncertainty: Medium)*
- **Indicators:** Expert vs. Beginner hits taken `1.0 vs 6.0` (and `0.0 vs 5.5` in the controlled 2-seed 45s Chromium study); high-density bullet damage share (`>=14` bullets) `41.2%`.
- **Observed Evidence:** Skilled playtesters consistently avoid early- and mid-stage damage that hits less skilled profiles; grazing occurs frequently during bullet arcs.
- **Subjective Interpretation:** Early-to-mid threats appear readable and genuinely dodgeable rather than arbitrary. However, late-stage bullet bursts (peaking at `49` simultaneous bullets) warrant replay review to confirm fair escape gaps exist for human players.
- **Profile Trade-Offs:** Experts thrive in dense patterns; Beginners take rapid hits once enemy spreads overlap.
- **Known Limitations:** Telemetry alone cannot prove a human eye could spot the exact safe gap on the frame of a hit.

### 2. Meaningful Player Decisions — `STRONG` *(Uncertainty: Medium)*
- **Indicators:** Red Zone (80–100% heat, 2× score) kill share `28.4%`; Overheat Special cadence `7.85 specials/min`; Shoulder weapon cadence `18.6 uses/min`.
- **Observed Evidence:** Nearly a third of all kills occur in the high-risk Red Zone, and players actively weave primary fire, shoulder bursts, and Overheat Specials.
- **Subjective Interpretation:** OVERHEAT's core risk-reward tension (holding 100% Red Zone for 2× score vs. triggering a bullet-clearing special at the cost of a lockout) produces genuine tactical choices rather than one-button play.
- **Known Limitations:** High usage counts do not prove every activation was deliberate rather than rhythmic cooldown tapping.

### 3. Game Feel & Sensory Satisfaction — `MIXED` *(Uncertainty: High)*
- **Indicators:** Overheat Ready → Special activation lag `0.7s`; Expert movement smoothness `98%–99%` in latest Chromium runs; 6 gameplay screenshots & 6 WebM videos archived.
- **Observed Evidence:** Source inspection confirms damped harmonic directional screen shake, scaled hitstop, brass shell casings, train-roof scorch craters, and strict top-layer enemy bullet rendering above explosions.
- **Subjective Interpretation:** Mechanically well-crafted arcade juice, but genuine tactile pleasure and audio clarity remain **unverified** until human playtesters evaluate OVERHEAT with sound enabled.
- **Known Limitations:** Automated runs cannot perceive audio punch, music pacing, or emotional satisfaction.

### 4. Pacing & Flow — `MIXED` *(Uncertainty: Medium)*
- **Indicators:** Combat lulls (`>3s` without a kill) `18` across `31` runs (`~0.6/run`); peak simultaneous enemy bullets `49`.
- **Observed Evidence:** Stage 1 progresses cleanly through 5 distinct beats (*The Drop* → *The Gauntlet* → *KILN-04 Mid-Boss* → *The Bridge Run* → *Ironclad Leviathan*).
- **Subjective Interpretation:** Minimal dead air with strong crescendo into Phase 3–4; however, the jump to 30–49 simultaneous bullets in *The Bridge Run* may feel exhilarating for experts yet overwhelming for intermediate players.

### 5. Replayability & Strategic Depth — `STRONG` *(Uncertainty: Medium)*
- **Indicators:** Aggressive vs. Cautious viability ratio `0.95`; Mastery gap `4.15×` (`Cohen's d = 3.33–3.62` large effect); 3 playable mechs (`MK-IV Vanguard`, `VX-09 Razorwing`, `HV-88 Juggernaut`).
- **Observed Evidence:** Both Aggressive forward play and Cautious back-lane play achieve competitive scores, while mastery unlocks dramatically higher chains and survivability.
- **Known Limitations:** Baseline automation primarily tested `MK-IV Vanguard`; `Razorwing` and `Juggernaut` depth/balance remain to be evaluated.

### 6. Accessibility & Learnability — `NEEDS ATTENTION` *(Uncertainty: High)*
- **Indicators:** Beginner cognitive overload `86%–93.7%` of active ticks; positive pattern familiarity gain (`+0.15` to `+0.30`) across repeated attempts.
- **Observed Evidence:** While the scripted 2-beat opening drone staircase teaches vertical movement and heat buildup, multi-bullet spreads quickly saturate a beginner's threat-tracking capacity.
- **Subjective Interpretation:** Patterns become learnable across attempts, but early-wave overload is the clearest opportunity to check with real first-time human players (especially whether they understand Red Zone & `Space`/`Shift` specials without reading docs).

### 7. Creativity & Emergence — `MIXED` *(Uncertainty: High)*
- **Indicators:** Exploratory vs. Cautious spatial coverage `21.6 vs 16.3` grid cells; coupled mechanics (graze → `-8%` heat + micro-speed; kills → `+6%` heat; special → bullet-cancel × chain; KILN-04 rear fuel tank weak point).
- **Observed Evidence:** Exploratory profiles actively utilize significantly more of the arena than Cautious profiles.
- **Subjective Interpretation:** Strong systemic couplings exist for emergent play, but scripted controllers rarely invent genuinely creative tactics — human observation is essential here.

### 8. Frustration & Unnecessary Repetition — `NEEDS ATTENTION` *(Uncertainty: Medium)*
- **Indicators:** Rapid damage clustering (`<=4s` between hits) `38.7%`; health recovery ratio `0.15` heals/hit; enemy encounter diversity tracked across Phases 1–4.
- **Observed Evidence:** Floating repair pods enable real comebacks (e.g., Expert recovering back to full `5/5 HP` before *KILN-04*), yet nearly 4 in 10 hits occur within 4 seconds of a prior hit.
- **Subjective Interpretation:** Consecutive-hit clusters suggest that once a player loses rhythm in a dense wave, damage can snowball quickly. Additionally, beginners dying repeatedly at 24–35s experience high repetition of Phase 1 before seeing *The Gauntlet* or *KILN-04*.

---

## Cross-Dimension & Cross-Profile Trade-Offs

1. **Challenge & Fairness ↔ Accessibility & Learnability:** Dense bullet arcs create crisp skill expression for Experts (`0` hits) while driving Beginner cognitive overload above `85%`.
2. **Meaningful Decisions ↔ Frustration & Repetition:** Overheat Special lockouts (`1.35s` on Vanguard) give tactical weight to special timing, but mistimed specials can leave newer players exposed to clustered follow-up hits.
3. **Pacing & Flow ↔ Replayability & Depth:** Intense Phase 4 Bridge Run spikes (`31–49` bullets) deliver an exciting arcade climax for veterans while gating intermediate players from reaching *Ironclad Leviathan*.

---

## Anti-Metric-Gaming & Holdout Safeguards

- **Reserved Holdout Seeds:** `[9001, 9137, 9277, 9419, 9551]` are reserved exclusively for independent verification of Phase 4 experimental builds and must never be used during iterative tuning.
- **No Trivialization:** Phase 4 experiments will be flagged automatically if score rises while Expert/Beginner skill separation collapses or if hits drop to `0` across all skill tiers.

---

## Recommended Human Checks Before Phase 4 Experimentation

1. Play a **5-minute session of OVERHEAT with audio enabled** and log human feedback in the dashboard (`Experiments` tab) covering hitstop, SFX punch, and Red Zone / Overheat Ready cue clarity.
2. Watch recorded Beginner death clips (Phase 1) and Expert death clips (Phase 4, 31+ bullets) in the dashboard to judge whether hits felt genuinely avoidable.
3. Test a first-time human player (or blind check) on whether the 80% Red Zone bonus, `Space`/`Shift` Overheat Special, and bullet grazing are self-evident in-game.
4. Run baseline evaluations on **VX-09 Razorwing** and **HV-88 Juggernaut** alongside **MK-IV Vanguard**.
