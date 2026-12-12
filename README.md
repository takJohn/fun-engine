# Fun Engine

**Powered by AI. Optimised for humans.**

> *Can you distill fun?*

Fun Engine is a reusable, game-agnostic AI game design and experimentation framework built to discover what makes video games genuinely more enjoyable, satisfying, engaging, fair, and rewarding for humans.

The first supported game is **[OVERHEAT // Scrapyard Express](https://takjohn.github.io/overheat/)** (Vite + Vanilla JS + HTML5 Canvas 2D).

![Fun Engine Dashboard](docs/dashboard.jpg)

## Core Principles

- **Human enjoyment is the ultimate evaluation criterion.** Automated telemetry and metrics are explicitly labeled as imperfect proxies (`isProxy: true`) with documented caveats.
- **No single aggregate "fun score".** Quality is evaluated across 8 independent dimensions, separating observed evidence from subjective interpretation and reporting uncertainty explicitly.
- **Original games are always protected.** Every baseline and experiment runs in an isolated detached `git worktree` (or directory copy) under `.fun-engine/workspaces/` and is never automatically merged into production.
- **Persistent memory, including failures.** Every baseline, experiment, population study, evaluation, human review, and failure is persisted under `.fun-engine/`.
- **Game-agnostic core.** All OVERHEAT-specific logic lives in `src/adapters/overheat/`.

## Dependencies & Requirements

- **Node.js** `>= 20` (tested on Node 22)
- **Git** (for detached worktree isolation)
- **TypeScript** (`devDependency`, installed via `npm install`)
- **Playwright + Chromium** (for live browser playtesting, telemetry capture, WebM video recording, screenshots, and deterministic replay)

## Installation

```bash
git clone <your-repo-url>
cd fun-engine
npm install
npx playwright install chromium
npm run build
```

Configure your local OVERHEAT repository once in `.fun-engine.json` (git-ignored):

```json
{
  "dataDir": ".fun-engine",
  "games": {
    "overheat": {
      "localPath": "/path/to/Overheat"
    }
  }
}
```

### Environment Variables (Optional)

| Variable | Purpose |
| --- | --- |
| `OVERHEAT_REPO_PATH` | Overrides local path to the OVERHEAT repository |
| `OVERHEAT_GIT_URL` | Overrides Git URL to clone OVERHEAT |
| `GEMINI_API_KEY` | Enables live multimodal `GeminiLLMProvider` for the AI Game Critic (`--llm auto` or `--llm gemini`) |
| `FUN_ENGINE_GEMINI_MODEL` | Overrides Gemini model (default: `gemini-2.5-flash`) |

---

## Quick Shortcuts (Everyday Use)

| Command | What It Does |
| --- | --- |
| `npm run dashboard` | Opens the local web dashboard at `http://127.0.0.1:4173/`. |
| `npm run research` | Runs a 12-iteration autonomous research batch and shortlists promising candidates. |
| `npm run watch` | Auto-picks the top candidate, lets Beginner & Expert play it **live on screen** in Chromium, and runs both the 8-dim Critic and 4-Specialist Panel. |
| `npm run verify` | Same as `npm run watch`, but runs silently in the background (headless). |
| `npm run population` | Runs a fast 6-profile player population study. |
| `npm run evaluate` | Runs the 8-dimension AI Game Critic on OVERHEAT. |
| `npm run panel` | Convenes the 4-Specialist AI Game Design Panel. |
| `npm run calibration` | Shows the Critic Calibration report (evolving preference model, lessons learned, and walk-forward predictive accuracy). |
| `npm run playtest` | Starts or guides a **Phase 5 Blind A/B Human Playtest** (randomised order, lightweight ratings, moment notes, optional telemetry). |
| `npm run preferences` | Inspects, edits, or reverts the **Phase 5 Multi-Tester Human Preference Model**, discrepancy investigations, and train/validation accuracy. |
| `npm run discover` | Runs a **Phase 6 Open-Ended Discovery Session** (`--mode exploration` or `--mode refinement`) with checkpoints, combinations, revisits, and a periodic Markdown report. |
| `npm run memory` | Inspects the **Phase 6 Cross-Game Research Memory** (distinct variant portfolio, mechanic interactions, principles, contradictions, and open questions). |
| `npm run export -- <expId>` | **Level A Baker:** Exports a standalone copy of the game with the experiment's changes baked cleanly into source files + a ready-to-apply `.patch` file (never touches production). |
| `npm run benchmark` | Runs the controlled **Effectiveness Benchmark & Ablation Study** (Direct AI Coding Agent vs. Full Fun Engine) and writes `docs/EFFECTIVENESS_BENCHMARK.md`. |
| `npm test` | Builds and runs all 20 automated tests. |

## Typical Experimentation Cycle

1. **Discover & Screen Ideas (`~5–15s`)** — `npm run research` *(Refinement)* or `npm run discover` *(Exploration)*  
   Screens hypotheses across all 6 player profiles, runs blind A/B critic comparisons + exact reserved holdout checks (`9001..9551`), explores mechanic combinations and revisitable ideas, and updates persistent Research Memory.
2. **Watch the Agents Play & Critique the Top Winner (`~60s`)** — `npm run watch` *(or `npm run verify` for headless)*  
   Runs matched live Chromium verification (pinning **both** Baseline and Candidate to the recorded commit with identical profiles and seeds, recording WebM videos, screenshots & Web Audio telemetry), followed by the **8-Dimension Critic** and **4-Specialist RAG Panel**.
3. **Inspect & Playtest It Yourself** — `npm run dashboard` (`http://127.0.0.1:4173/`)  
   - **`Lab` (`1`)**: Browse **Batches**, **Discovery** (Distinct Variant Portfolio & Periodic Reports), and **Builds**; launch isolated builds in one click.
   - **`Players` (`2`)**: Inspect Skill × Personality Bell Curves, effect sizes, and profile validation checks.
   - **`Critics` (`3`)**: Review the 8-Dimension Quality Radar, 4-Specialist STG Panel, and Critic Calibration history.
   - **`Playtest` (`4`)**: Run **Blind A/B Playtests** (Build A vs. Build B in randomised order), log quick ratings and standout enjoyable/frustrating moments, and inspect, edit, or revert the evolving **Human Preference Model**.
4. **Decide (Manual Only)**  
   If a candidate genuinely feels more enjoyable, manually apply and commit that change in your production game repo — Fun Engine never auto-merges or publishes experimental changes. Then run `npm run research` or `npm run discover` to start the next cycle.

## Complete `npm` Command Reference

### Build & Test Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Compiles TypeScript (`src/` and `tests/`) into `dist/`. |
| `npm run typecheck` | Runs strict TypeScript type-checking (`tsc --noEmit`) without emitting files. |
| `npm test` | Builds the project and runs the full automated test suite (20 tests). |

### Fun Engine CLI (`npm run cli -- <command> [flags]`)

> Note: Always include `--` before flags so `npm` passes them through to Fun Engine.

#### 1. Local Dashboard
```bash
# Start the local dashboard on http://127.0.0.1:4173/
npm run cli -- dashboard

# Start on a custom port
npm run cli -- dashboard --port 4200
```
*Dashboard keyboard shortcuts:* `1` = Lab (Batches & Builds), `2` = Players, `3` = Critics, `4` = Playtest (Blind A/B & Preferences), `R` = Refresh data.

#### 2. Inspect Games & Player Profiles
```bash
# Inspect registered game descriptor, controls, mechs, and tunable parameters
npm run cli -- games
npm run cli -- games --game overheat

# List all built-in + custom JSON player profiles (.fun-engine/profiles/*.json)
npm run cli -- profiles
```
*Built-in profiles:* `beginner`, `intermediate`, `expert`, `aggressive`, `cautious`, `exploratory`.  
*Composable profiles (Skill × Personality):* Any `<beginner|intermediate|expert>-<balanced|aggressive|cautious|exploratory>` works on the fly (e.g., `beginner-aggressive`, `expert-cautious`).

#### 3. Player Population Studies (Phase 2)
```bash
# Fast high-volume simulated study (all 6 profiles x 6 attempts)
npm run cli -- population

# Controlled 15-seed study including orthogonal Skill x Personality profiles
npm run cli -- population --profiles beginner,intermediate,expert,aggressive,cautious,exploratory,beginner-aggressive,expert-aggressive --attempts 15

# Compare all 3 OVERHEAT stages (Stage 1: Scrapyard Express, Stage 2: Sky Foundry, Stage 3: Reactor Citadel)
npm run population -- --stage all --attempts 10
npm run population -- --mode browser --stage all --profiles beginner,expert --attempts 1 --duration 45 --headed

# Compare all 3 OVERHEAT mechs (Vanguard, Razorwing, Juggernaut)
npm run cli -- population --mech all --profiles beginner,intermediate,expert --attempts 8

# Live Chromium headless run across all 6 profiles (45s cap each, with live progress)
npm run cli -- population --mode browser --attempts 1 --duration 45

# Watch live in a visible Chromium window (--headed)
npm run cli -- population --mode browser --profiles beginner,expert --attempts 1 --duration 45 --headed

# Play until death or Stage Clear (--duration 0, 5-min safety cap)
npm run cli -- population --mode browser --mech razorwing --profiles expert --attempts 1 --duration 0 --headed
```
*Flags:*
- `--game <id>` — Target game (default: `overheat`)
- `--stage <1|2|3|all>` — OVERHEAT stage selection: `1` = Scrapyard Express, `2` = Sky Foundry, `3` = Reactor Citadel, `all` = all 3 stages (default: `1`)
- `--mech <vanguard|razorwing|juggernaut|all>` — OVERHEAT mech selection (default: `vanguard`)
- `--profiles <csv>` — Comma-separated profile IDs (default: all 6 built-in profiles)
- `--attempts <n>` — Reproducible seeded attempts per profile (default: `6`)
- `--mode <simulated|browser>` — Offline fast simulator or live Playwright Chromium (default: `simulated`)
- `--duration <seconds>` — Max duration per browser run; `0` plays until death/Stage Clear (default: `45`)
- `--headed` — Show the Chromium window while playing

#### 4. Baseline Snapshots & Deterministic Replay (Phase 1)
```bash
# Run an offline simulated baseline across default personas
npm run cli -- baseline

# Run a live browser baseline recording WebM video, screenshots, telemetry.json, and replay.json
npm run cli -- baseline --mode browser --persona intermediate-balanced --duration 20

# Watch the baseline run live
npm run cli -- baseline --mode browser --persona intermediate-balanced --duration 20 --headed

# Deterministically replay any recorded browser session from its replay.json
npm run cli -- replay .fun-engine/artifacts/<experimentId>/<runId>/replay.json
npm run cli -- replay .fun-engine/artifacts/<experimentId>/<runId>/replay.json --headed
```
*Flags:* `--game`, `--mode simulated|browser`, `--persona <id>`, `--seeds <n>`, `--duration <sec>`, `--headed`.

#### 5. Multidimensional Gameplay Quality Evaluation (Phase 3)
```bash
# Run the 8-dimension AI Game Critic evaluation on OVERHEAT (auto-uses Gemini if GEMINI_API_KEY is set, otherwise offline evidence-grounded critic)
npm run cli -- evaluate --game overheat

# Force offline deterministic critic or live Gemini multimodal vision critic
npm run cli -- evaluate --game overheat --llm mock
npm run cli -- evaluate --game overheat --llm gemini --model gemini-2.5-flash
```

#### 5b. Autonomous Game Design Research Batches (Phase 4)
```bash
# Run a 12-iteration single-variable autonomous research batch with blind critic & holdout verification
npm run cli -- research --iterations 12 --attempts 6

# Configure custom time/compute/API budgets and independent role LLM providers
npm run cli -- research --iterations 15 --attempts 8 --max-seconds 180 --max-runs 2000 --max-llm-calls 20 --max-cost-usd 1.0 --designer-llm auto --critic-llm mock

# Run live Chromium AI playtesting + 8-dimension AI Critic feedback on any shortlisted experiment
npm run cli -- verify-candidate <experimentId> --profiles beginner,expert --duration 30 --headed

# Convene the 4-Specialist AI Game Design Panel (RAG over Schell, Swink, Koster, Salen & Zimmerman, Fullerton, MDA, Flow & Shmup craft)
npm run cli -- panel [experimentId] --game overheat --llm auto
```
*Flags:* `--iterations <10-20>`, `--attempts <n>`, `--max-seconds <n>`, `--max-runs <n>`, `--max-llm-calls <n>`, `--max-cost-usd <n>`, `--designer-llm`, `--critic-llm`. Open the dashboard **Lab** tab (`1`) to inspect promising candidates, play isolated builds, or export a `.patch`!

#### 6. Human Blind A/B Playtesting, Preference Learning & Open-Ended Discovery (Phases 5–6)
```bash
# Start a randomised Blind A/B human playtest session (or use the dashboard Playtest tab `4`)
npm run playtest
npm run playtest -- <experimentId> --tester "Your Name" --role owner

# Inspect, edit, or revert the multi-tester Human Preference Model
npm run preferences
npm run preferences -- --add-belief "Snappier recovery improves feel without lowering difficulty" --scope collective
npm run preferences -- --revert 2

# Run an open-ended Phase 6 discovery session (Exploration or Refinement) with checkpoints & Markdown reports
npm run discover
npm run discover -- --mode refinement --iterations 8
npm run discover -- --resume <sessionId>
npm run discover -- --cancel <sessionId>

# Inspect cross-game Research Memory & Distinct Variant Portfolio
npm run memory

# Log a human–AI disagreement & inspect Critic Calibration (Phase 4.5)
npm run cli -- disagree <experimentId> --prefer baseline --why "Felt too easy and lost bullet-hell tension"
npm run calibration

# Bake & export a standalone copy + ready-to-apply git .patch (Level A)
npm run export -- <experimentId>

# Run the controlled Effectiveness Benchmark & Ablation Study (Direct AI Agent vs. Full Fun Engine)
npm run benchmark -- --iterations 12 --attempts 5

# Record a real human playthrough to calibrate simulated profiles
npm run cli -- calibrate --label "Player" --skill expert --score 145000 --survival 45 --hits 1 --phase 2 --seed 2026 --notes "Felt great with audio"

# View persistent baseline & experiment history (including failures)
npm run cli -- history --game overheat
```

#### 7. Global Flags & Help
- `--data-dir <path>` — Override persistent data directory (default: `.fun-engine`)
- `npm run cli -- help` — Print built-in CLI usage summary

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture, interfaces, and safety invariants
- [docs/PHASE2_VALIDATION_REPORT.md](docs/PHASE2_VALIDATION_REPORT.md) — Phase 2 player profile differentiation & statistical validation
- [docs/OVERHEAT_BASELINE_EVALUATION.md](docs/OVERHEAT_BASELINE_EVALUATION.md) — Phase 3 8-dimension baseline evaluation of OVERHEAT
- [docs/EFFECTIVENESS_BENCHMARK.md](docs/EFFECTIVENESS_BENCHMARK.md) — Controlled benchmark & ablation study evaluating Fun Engine vs. a direct AI coding agent
