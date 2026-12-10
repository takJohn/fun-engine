# Fun Engine Architecture (Phase 1)

## Design Philosophy

Fun Engine keeps its core **100% game-agnostic**. All game-specific knowledge — how to serve the game, inject telemetry hooks, apply parameter overrides, and map controls — resides inside a `GameAdapter` (starting with `src/adapters/overheat/`).

```mermaid
flowchart LR
    CLI["CLI / Dashboard"] --> Engine["FunEngine\nOrchestrator"]
    Engine --> Isolator["SafeWorkspaceIsolator\n(git worktree --detach)"]
    Engine --> Adapter["GameAdapter\n(OverheatAdapter)"]
    Adapter -->|isolated Vite server| Playtester["PlaywrightPlaytester\n(seeded RNG + video + replay)"]
    Playtester -->|TelemetryEvents + Artifacts| Evaluator["ExperimentEvaluator\n& Proxy Analyzer"]
    Human["Human Playtester\n(Dashboard / CLI)"] -->|HumanFeedback| Evaluator
    Engine -->|JSON + ledger.jsonl| Store["FileExperimentStore"]
```

## Module Layout

- `src/core/`:
  - `types.ts` — Canonical domain models (`GameDescriptor`, `ExperimentRecord`, `PlaytestRun`, `TelemetryEvent`, `SessionReplayData`, `TestConditions`, `ProxyMetricResult`, `HumanFeedback`).
  - `interfaces.ts` — Narrow contracts (`GameAdapter`, `WorkspaceIsolator`, `Playtester`, `TelemetryAnalyzer`, `ExperimentEvaluator`, `ExperimentStore`).
  - `config.ts` — Loads `.fun-engine.json` local configuration.
  - `engine.ts` — `FunEngine` orchestrator.
- `src/experiments/`:
  - `isolator.ts` — `SafeWorkspaceIsolator` creates detached `git worktree` (or clean directory copy) workspaces under `.fun-engine/workspaces/<id>`, recording the exact `sourceCommit` SHA while keeping the original repository untouched.
  - `store.ts` — `FileExperimentStore` persists every experiment (including failures) under `.fun-engine/experiments/` plus an append-only audit trail in `.fun-engine/ledger.jsonl`.
- `src/adapters/overheat/`:
  - `config.ts` — OVERHEAT descriptor, controls, and tunable parameters grounded in `MECH_ROSTER` (`src/entities.js`).
  - `bridge.ts` — Non-invasive telemetry & override bridge injected **only** into isolated workspaces (`src/fun-engine-bridge.js`).
  - `adapter.ts` — Instruments the isolated workspace, symlinks `node_modules` read-only, starts an ephemeral Vite dev server for browser runs, and cleans it up cleanly afterward.
- `src/playtesters/`:
  - `personas.ts` — 5 player personas (`novice-cautious`, `intermediate-balanced`, `intermediate-aggressive`, `expert-perfectionist`, `curious-explorer`).
  - `playwright.ts` — Injects a seeded Mulberry32 `Math.random()` PRNG, runs persona-paced gameplay, records WebM video, keyframe screenshots, `telemetry.json`, and `replay.json`, and supports deterministic replay via `replaySession()`.
  - `simulated.ts` — Fast deterministic offline runner for unit tests.
- `src/evaluation/`:
  - `metrics.ts`, `comparator.ts`, `feedback.ts` — Proxy telemetry analysis (explicitly tagged `isProxy: true` with caveats), anti-pattern warnings, and human-feedback precedence.
- `src/dashboard/`:
  - `server.ts` — Local HTTP dashboard (`http://127.0.0.1:4173`) to inspect experiments, baseline commits, test conditions, telemetry event breakdowns, recorded WebM videos, screenshots, and submit human feedback.

## OVERHEAT Telemetry Collected

The isolated bridge captures:
- **Player movement**: `movement_sample` (`x`, `y`, `vx`, `vy`, `heat`, `hp`, `score`, `stageTime`)
- **Inputs**: `input_keydown`, `input_keyup` (`code`)
- **Deaths & damage**: `damage_taken`, `health_recovered`, `player_death`
- **Scoring**: `enemy_killed` (`pointsAwarded`, `score`, `chain`, `isRedZone`)
- **Enemy encounters**: `enemy_spawned` (`enemyType`, `x`, `y`, `hp`), `boss_encounter`
- **Weapon usage**: `weapon_primary`, `weapon_shoulder`, `weapon_upgrade`
- **Overheating events**: `red_zone_entered`, `overheat_ready`, `overheat_special_triggered`, `graze`
- **Progression**: `phase_changed` (`phase` 1–5, `sectionName`), `stage_clear`, `game_over`

## Experiment Record Format

Every `ExperimentRecord` persisted in `.fun-engine/experiments/<id>.json` contains:
1. **Hypothesis** (`hypothesis`: title, observation, proposed change, expected human impact, risks)
2. **Baseline version** (`baselineId`, `baselineVersion` Git commit SHA)
3. **Changes made** (`changesMade`, `parameterOverrides`)
4. **Test conditions** (`testConditions`: mode, personas, seeds, maxDurationMs, `deterministicSeeded`, `baselineCommit`)
5. **Results** (`playtestRuns` with telemetry + video/screenshot/replay artifacts, `evaluation` with proxy deltas & warnings)
6. **Conclusions & Human Feedback** (`conclusions`, `humanFeedback`)
