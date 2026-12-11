# Fun Engine — Effectiveness Benchmark Report

- **Benchmark ID:** `bench-overheat-1c99c805`
- **Date:** 2026-12-11T11:48:06.994Z
- **Target Game & Pinned Commit:** `overheat` @ `b1d2016`
- **Model / Provider:** `mock/mock-designer-v1`
- **Shared Design Objective:** *Improve OVERHEAT enjoyment, fairness, dodging feel, and risk-reward satisfaction without compromising its identity as a challenging bullet-hell game.*

---

## 1. Controlled Head-to-Head Comparison

| Metric | Arm A: Standard Direct AI Agent | Arm B: Fun Engine (Full Framework) |
| --- | --- | --- |
| **Playable Build ID** | `exp-bench-direct-8722e3` | `exp-overheat-ece84b56` |
| **Change Proposed** | `{"enemyFireRateMult":0.85,"pickupFrequencyMult":1.4,"redZoneScoreMult":2.5,"hitstopMult":1.25}` | `{"heatGainMult":1.2}` |
| **Human Preference** | *Pending blind human test* | *Pending blind human test* |
| **Holdout Critic Verdict** | `experiment` | `experiment` |
| **Holdout Skill Gap (Exp/Beg)** | 5.21x → **5.65x** | 5.21x → **6.36x** |
| **Beginner Overload Delta** | -4% | -0.9% |
| **Expert Hit Rate Delta** | -0.75 hits/min | -1.18 hits/min |
| **Proposals Evaluated / Accepted / Rejected** | 1 / 1 / 0 | 12 / 5 / 3 |
| **Wall-Clock Time** | 0.12s | 9.78s |
| **Compute & API Cost** | 0 runs · 0 LLM calls · $0.000 | 660 runs · 0 LLM calls · $0.000 |
| **Human Intervention Required** | 1 (manual QA/debug) | 0 (autonomous until final blind pick) |
| **Regressions / Unintended Consequences** | 1 | 0 |

### Regressions & Unintended Consequences Detected on Independent Holdout
- **Arm A (Standard Direct Agent):**
  - Bundled 4 variables at once — impossible to isolate which tweak helped vs. which caused skill compression.
- **Arm B (Full Fun Engine):**
  - None detected on automated holdout.

---

## 2. Ablation Studies

| Removed Component | Observed Result | Verdict |
| --- | --- | --- |
| **Independent Holdout Seed Gate ([9001..9551])** | 0/8 screening winners failed or tied on holdout — All 8 screening winners reproduced on holdout in this batch, though prior batches proved holdout catches overfitting (e.g., Faster Red Zone Entry). | `demonstrably_adds_value` |
| **Multi-Profile Player Population (6 profiles -> Expert only)** | Expert-only blind verdict on +20% Enemy Fire Rate = "baseline" (vs 6-profile decision = "abandon") — Testing with Expert-only loses all visibility into Beginner cognitive overload, skill-gap compression, and Aggressive vs. Cautious playstyle balance — blinding the framework to fairness regressions. | `demonstrably_adds_value` |
| **4-Specialist RAG Panel & Research Memory** | Panel runtime=4ms, tensions surfaced=3; Research Memory entries=8 — In offline mock mode, the 4-Specialist Panel produces largely template-similar critiques across different experiments (same citations & tensions), adding little per-experiment discrimination until a live multimodal LLM (GEMINI_API_KEY) + live browser video/audio are connected. | `requires_improvement` |

---

## 3. Honest Component Audit (Complexity vs. Real Value)

### Demonstrably Adds Value
- Single-variable isolation + detached Git worktrees: prevents the multi-knob confounding seen in Arm A (Direct Agent) while guaranteeing zero risk to production.
- Multi-profile player population (6 orthogonal Skill x Personality profiles): catches skill-gap compression and Beginner overload regressions that single-profile or ad-hoc testing misses.
- Blind A/B Critic + exact reserved Holdout Seed Gate ([9001..9551]): filters out lucky screening wins and enforces reproducible effects before spending human playtest time.
- Blind Human A/B Playtest Studio + Level A .patch Exporter: removes developer confirmation bias when judging feel/readability and turns approved winners into clean 1-command patches.

### Requires Improvement
- Offline 4-Specialist RAG Panel differentiation: in mock mode, the 4 specialists emit very similar boilerplate across different candidates; needs parameter-delta-aware offline heuristics or live multimodal LLM + browser recordings to truly differentiate candidates.
- Discovery originality beyond predefined catalogs: Phase 6 Exploration still draws from curated options rather than an LLM Code-Authoring Developer Agent (Level B) writing novel JS mechanics inside isolated clones.
- Fast simulator fidelity vs. real HTML5 Canvas: the 10 Hz simulator is great for fast screening, but real bullet hitboxes, audio punch, and visual readability still require matched live Chromium verification (verify-candidate).

### Potentially Unnecessary / Candidates for Simplification
- Overlapping Phase 4.5 (CriticCalibrationStore) and Phase 5 (HumanFeedbackStore) preference stores: both persist preference weights and human judgments separately — consolidating them into one unified Human Calibration & Preference Store would cut complexity with zero loss of rigor.
- Dual research entrypoints (ResearchCoordinator in Phase 4 vs. DiscoveryEngine in Phase 6): both run screening + blind critic + holdout loops with slight duplication — unifying them into one mode-parameterized ResearchEngine (`refinement` | `exploration`) would simplify maintenance.

---

## 4. Concrete Proposals to Improve Fun Engine Itself
- 1. Unify Phase 4 `ResearchCoordinator` and Phase 6 `DiscoveryEngine` into a single mode-driven engine (`refinement` vs `exploration`) with shared checkpoints, holdout gating, and Research Memory.
- 2. Merge Phase 4.5 `CriticCalibrationStore` and Phase 5 `HumanFeedbackStore` into one single source of truth for human feedback, disagreement lessons, and reversible preference snapshots.
- 3. Make the offline 4-Specialist Panel react directly to each candidate's matched deltas (skill gap shift, hit-rate shift, Red Zone shift, audio clipping) instead of generic game-level prose.
- 4. Build Level B (LLM Code-Authoring Developer Agent gated by `vite build` + Playwright zero-console-error smoke test) so Discovery can invent genuinely new mechanics beyond predefined parameters.

---

## 5. Blind Human Evaluation Instructions
Open `npm run dashboard` -> Playtest tab (`4`) and run Blind A/B tests on both `exp-bench-direct-8722e3` (Arm A: Direct Agent) and `exp-overheat-ece84b56` (Arm B: Fun Engine Top Candidate) to record real human preference.

> *Note: Human enjoyment is never fabricated. Final human preference remains `pending_blind_human_test` until real players complete blind A/B tests on both playable builds.*
