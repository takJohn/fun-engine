import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { FunEngine } from "../core/engine.js";
import type { ExperimentStore, WorkspaceIsolator } from "../core/interfaces.js";
import type { IsolatedWorkspace } from "../core/types.js";
import { extractOverheatIndicators } from "../adapters/overheat/indicators.js";
import { createLLMProvider } from "../agents/llm.js";
import { DisagreementAnalyzer } from "../calibration/analyzer.js";
import { evaluateWalkForwardAccuracy } from "../calibration/evaluator.js";
import { CriticCalibrationStore } from "../calibration/store.js";
import { ResearchMemoryStore } from "../discovery/memory.js";
import { DiscoveryReportStore } from "../discovery/reporter.js";
import { exportExperimentCopy } from "../experiments/exporter.js";
import { HumanFeedbackStore } from "../human/store.js";
import type {
  AutomatedPredictionSnapshot,
  BlindSlotChoice,
  DimensionRatings,
  HumanModelEditInput,
  HumanPlaytestSession,
  MomentKind,
  OptionalHumanTelemetry,
} from "../human/types.js";
import { PanelStore, SpecialistDesignPanel } from "../panel/panel.js";
import { PopulationRunner } from "../players/runner.js";
import { verifyExperimentCandidate } from "../research/verify.js";

export interface DashboardOptions {
  port?: number;
  host?: string;
  dataDir: string;
  store: ExperimentStore;
  engine?: FunEngine;
  isolator?: WorkspaceIsolator;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function mimeForExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".webm") return "video/webm";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".json") return "application/json; charset=utf-8";
  return "application/octet-stream";
}

function buildDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fun Engine — Experiment Dashboard</title>
  <style>
    :root {
      --bg: #090a0e;
      --sidebar: #0e1017;
      --surface: #131620;
      --surface-2: #191d2a;
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.14);
      --text: #f0f2f8;
      --muted: #8a93a6;
      --accent: #f5b731;
      --accent-glow: rgba(245, 183, 49, 0.18);
      --cyan: #38bdf8;
      --green: #34d399;
      --red: #f87171;
      --orange: #fbbf24;
      --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background:
        radial-gradient(900px 420px at 65% -120px, rgba(56, 189, 248, 0.07), transparent 65%),
        radial-gradient(700px 360px at 15% -100px, rgba(245, 183, 49, 0.06), transparent 60%),
        var(--bg);
      color: var(--text);
      display: grid;
      grid-template-rows: 58px 1fr;
      grid-template-columns: 280px 1fr;
      grid-template-areas:
        "topbar topbar"
        "sidebar main";
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
    }
    .topbar {
      grid-area: topbar;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      padding: 0 22px;
      background: rgba(14, 16, 23, 0.92);
      border-bottom: 1px solid var(--border);
      backdrop-filter: blur(12px);
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .topbar-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 220px;
    }
    .topbar-nav {
      display: flex;
      align-items: center;
      gap: 6px;
      background: rgba(9, 10, 14, 0.72);
      padding: 4px;
      border-radius: 10px;
      border: 1px solid var(--border);
    }
    .nav-pill {
      margin-top: 0;
      padding: 6px 14px;
      font-size: 12.5px;
      font-weight: 600;
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      border-radius: 7px;
      display: flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
    }
    .nav-pill:hover { color: var(--text); background: rgba(255, 255, 255, 0.05); filter: none; }
    .nav-pill.active {
      background: linear-gradient(135deg, #f5b731, #f59e0b);
      color: #090a0e;
      box-shadow: 0 2px 12px rgba(245, 183, 49, 0.25);
    }
    .nav-pill .tab-count {
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.09);
    }
    .nav-pill.active .tab-count { background: rgba(9, 10, 14, 0.18); color: #090a0e; }
    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .topbar-refresh {
      margin-top: 0;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 600;
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .topbar-refresh:hover { border-color: var(--cyan); color: var(--cyan); filter: none; }
    aside {
      grid-area: sidebar;
      border-right: 1px solid var(--border);
      background: var(--sidebar);
      padding: 14px 14px 14px;
      display: flex;
      flex-direction: column;
      height: calc(100vh - 58px);
      position: sticky;
      top: 58px;
    }
    .sub-bar {
      display: flex;
      gap: 4px;
      margin-bottom: 12px;
      background: var(--bg);
      padding: 3px;
      border-radius: 8px;
      border: 1px solid var(--border);
    }
    .sub-btn {
      flex: 1;
      margin-top: 0;
      padding: 5px 8px;
      font-size: 11px;
      font-weight: 600;
      background: transparent;
      color: var(--muted);
      border: none;
      border-radius: 6px;
    }
    .sub-btn:hover { color: var(--text); background: rgba(255,255,255,0.04); filter: none; }
    .sub-btn.active {
      background: var(--surface-2);
      color: var(--text);
      box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.32);
    }
    .drawer {
      background: linear-gradient(155deg, rgba(19, 24, 38, 0.72), rgba(13, 16, 25, 0.85));
      border: 1px solid var(--border);
      border-radius: 12px;
      margin-bottom: 14px;
      overflow: hidden;
    }
    .drawer summary {
      list-style: none;
      cursor: pointer;
      padding: 13px 16px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      user-select: none;
    }
    .drawer summary::-webkit-details-marker { display: none; }
    .drawer summary:hover { color: var(--text); background: rgba(255, 255, 255, 0.02); }
    .drawer[open] summary { border-bottom: 1px solid var(--border); color: var(--text); }
    .drawer summary::after {
      content: "▸";
      font-size: 13px;
      color: var(--cyan);
      transition: transform 0.14s ease;
    }
    .drawer[open] summary::after { transform: rotate(90deg); }
    .drawer-body { padding: 14px 16px 16px; }
    .brand-logo {
      width: 34px;
      height: 34px;
      flex-shrink: 0;
      filter: drop-shadow(0 0 10px rgba(56, 189, 248, 0.35));
    }
    .brand-title {
      font-size: 14px;
      font-weight: 800;
      letter-spacing: 0.08em;
      color: var(--text);
      line-height: 1.1;
    }
    .brand-sub {
      font-size: 10.5px;
      color: var(--muted);
      margin-top: 2px;
    }
    main {
      grid-area: main;
      padding: 24px 32px 48px;
      overflow-y: auto;
      max-width: 1260px;
      width: 100%;
    }
    .sidebar-scroll {
      flex: 1;
      overflow-y: auto;
      padding-right: 2px;
    }
    .sidebar-footer {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .kbd {
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--surface-2);
      border: 1px solid var(--border-strong);
      color: var(--text);
    }
    .exp-item {
      position: relative;
      padding: 11px 13px;
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 11px;
      margin-bottom: 8px;
      cursor: pointer;
      background: rgba(19, 22, 32, 0.72);
      transition: background 0.14s, border-color 0.14s, box-shadow 0.14s;
    }
    .exp-item:hover {
      background: var(--surface-2);
      border-color: rgba(255, 255, 255, 0.18);
    }
    .exp-item.active {
      background: linear-gradient(135deg, rgba(245, 183, 49, 0.13), rgba(25, 29, 42, 0.96));
      border-color: rgba(245, 183, 49, 0.72);
      box-shadow: 0 0 18px rgba(245, 183, 49, 0.12), inset 0 0 0 1px rgba(245, 183, 49, 0.15);
    }
    .exp-active-icon {
      position: absolute;
      top: 10px;
      right: 11px;
      font-size: 14px;
      color: var(--accent);
      filter: drop-shadow(0 0 6px rgba(245, 183, 49, 0.55));
    }
    .exp-id {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--cyan);
      letter-spacing: -0.01em;
    }
    .exp-title {
      font-size: 13px;
      margin: 3px 0 6px;
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10px;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
    .badge.evaluated { background: rgba(56, 189, 248, 0.14); color: var(--cyan); border: 1px solid rgba(56, 189, 248, 0.25); }
    .badge.awaiting_human_review { background: rgba(251, 191, 36, 0.14); color: var(--orange); border: 1px solid rgba(251, 191, 36, 0.28); }
    .badge.promoted_candidate { background: rgba(52, 211, 153, 0.14); color: var(--green); border: 1px solid rgba(52, 211, 153, 0.28); }
    .badge.rejected, .badge.failed { background: rgba(248, 113, 113, 0.14); color: var(--red); border: 1px solid rgba(248, 113, 113, 0.28); }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      margin-bottom: 16px;
      box-shadow: 0 1px 0 rgba(255, 255, 255, 0.03) inset;
    }
    .card h2 {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin: 0 0 14px;
      color: var(--muted);
      font-weight: 700;
    }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
    .kv { font-size: 13px; margin: 5px 0; line-height: 1.5; }
    .kv span { color: var(--muted); }
    code {
      font-family: var(--mono);
      font-size: 12px;
      background: rgba(255, 255, 255, 0.05);
      padding: 1px 5px;
      border-radius: 4px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); }
    th {
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      font-weight: 600;
    }
    tbody tr { transition: background 0.12s; }
    tbody tr:hover { background: rgba(255, 255, 255, 0.025); }
    video { width: 100%; max-width: 640px; border-radius: 10px; border: 1px solid var(--border-strong); background: #000; }
    .shots { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 10px; }
    .shots img { width: 220px; border-radius: 8px; border: 1px solid var(--border-strong); }
    .pill-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .pill {
      font-family: var(--mono);
      font-size: 11px;
      background: var(--bg);
      border: 1px solid var(--border);
      padding: 3px 8px;
      border-radius: 6px;
      color: #c9d1e0;
    }
    .warn { color: var(--orange); font-size: 13px; margin: 4px 0; }
    label { display: block; font-size: 12px; color: var(--muted); margin: 8px 0 4px; }
    input, select, textarea {
      width: 100%;
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      padding: 7px 10px;
      font-size: 13px;
      outline: none;
    }
    input:focus, select:focus, textarea:focus { border-color: var(--cyan); }
    button {
      margin-top: 10px;
      background: linear-gradient(135deg, #f5b731, #f97316);
      color: #090a0e;
      border: none;
      border-radius: 7px;
      padding: 8px 14px;
      font-weight: 700;
      cursor: pointer;
      transition: filter 0.14s, transform 0.08s, border-color 0.14s, color 0.14s, background 0.14s;
    }
    button:hover { filter: brightness(1.06); }
    button:active { transform: translateY(1px); }
    .tab-bar {
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      gap: 3px;
      margin-bottom: 10px;
      background: var(--bg);
      padding: 4px;
      border-radius: 10px;
      border: 1px solid var(--border);
    }
    .tab-btn {
      margin-top: 0;
      padding: 7px 2px;
      font-size: 10.5px;
      font-weight: 600;
      background: transparent;
      color: var(--muted);
      border: 1px solid transparent;
      border-radius: 7px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
    }
    .tab-btn:hover { color: var(--text); background: rgba(255, 255, 255, 0.04); filter: none; }
    .tab-btn.active {
      background: linear-gradient(135deg, #f5b731, #f59e0b);
      color: #090a0e;
      box-shadow: 0 2px 10px rgba(245, 183, 49, 0.25);
    }
    .tab-count {
      font-family: var(--mono);
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
    }
    .tab-btn.active .tab-count {
      background: rgba(9, 10, 14, 0.18);
      color: #090a0e;
    }
    .refresh-btn {
      margin-top: 0;
      width: 100%;
      margin-bottom: 12px;
      padding: 7px 10px;
      font-size: 12px;
      font-weight: 600;
      background: var(--surface);
      color: var(--muted);
      border: 1px solid var(--border);
    }
    .refresh-btn:hover { border-color: var(--cyan); color: var(--cyan); filter: none; }
    .verdict {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 16px 20px;
      border-radius: 12px;
      margin-bottom: 16px;
      border: 1px solid var(--border);
      backdrop-filter: blur(8px);
    }
    .verdict.good { background: linear-gradient(135deg, rgba(52,211,153,0.12), rgba(19,22,32,0.9)); border-color: rgba(52,211,153,0.35); }
    .verdict.watch { background: linear-gradient(135deg, rgba(251,191,36,0.12), rgba(19,22,32,0.9)); border-color: rgba(251,191,36,0.35); }
    .verdict.bad { background: linear-gradient(135deg, rgba(248,113,113,0.13), rgba(19,22,32,0.9)); border-color: rgba(248,113,113,0.38); }
    .verdict-title { font-size: 17px; font-weight: 700; margin: 3px 0 3px; letter-spacing: -0.01em; }
    .verdict-sub { font-size: 12.5px; color: var(--muted); margin: 0; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .kpi {
      background: linear-gradient(155deg, #131826, #0d1019);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 12px;
      padding: 14px 16px;
      position: relative;
      overflow: hidden;
      display: flex;
      justify-content: space-between;
      align-items: stretch;
      gap: 10px;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.32);
    }
    .kpi::after {
      content: "";
      position: absolute;
      top: -28px; right: -28px;
      width: 96px; height: 96px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(56, 189, 248, 0.14), transparent 70%);
      pointer-events: none;
    }
    .kpi.lime::after { background: radial-gradient(circle, rgba(163, 230, 53, 0.15), transparent 70%); }
    .kpi.good::after { background: radial-gradient(circle, rgba(52, 211, 153, 0.15), transparent 70%); }
    .kpi.watch::after { background: radial-gradient(circle, rgba(251, 146, 60, 0.15), transparent 70%); }
    .kpi.bad::after { background: radial-gradient(circle, rgba(248, 113, 113, 0.15), transparent 70%); }
    .kpi::before {
      content: "";
      position: absolute;
      left: 0; top: 0; bottom: 0;
      width: 3px;
      background: var(--cyan);
      box-shadow: 0 0 12px var(--cyan);
    }
    .kpi.good::before { background: var(--green); box-shadow: 0 0 12px var(--green); }
    .kpi.lime::before { background: #a3e635; box-shadow: 0 0 12px #a3e635; }
    .kpi.watch::before { background: var(--orange); box-shadow: 0 0 12px var(--orange); }
    .kpi.bad::before { background: var(--red); box-shadow: 0 0 12px var(--red); }
    .kpi-label { font-size: 10.5px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; font-weight: 700; }
    .kpi-value { font-size: 26px; font-weight: 800; margin: 5px 0 3px; color: var(--cyan); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; line-height: 1.05; }
    .kpi.good .kpi-value { color: var(--green); }
    .kpi.lime .kpi-value { color: #bef264; }
    .kpi.watch .kpi-value { color: #fb923c; }
    .kpi.bad .kpi-value { color: var(--red); }
    .kpi-note { font-size: 11px; color: var(--muted); }
    .kpi-right {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      justify-content: space-between;
      flex-shrink: 0;
    }
    .kpi-icon {
      width: 28px;
      height: 28px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--cyan);
    }
    .kpi.lime .kpi-icon { color: #a3e635; }
    .kpi.good .kpi-icon { color: var(--green); }
    .kpi.watch .kpi-icon { color: #fb923c; }
    .kpi.bad .kpi-icon { color: var(--red); }
    .kpi-pill {
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.05em;
      padding: 2px 7px;
      border-radius: 5px;
      text-transform: uppercase;
      white-space: nowrap;
      border: 1px solid rgba(255,255,255,0.12);
      background: rgba(255,255,255,0.04);
      color: var(--muted);
    }
    .kpi-pill.gold { color: #fde047; border-color: rgba(253,224,71,0.35); background: rgba(253,224,71,0.1); }
    .kpi-pill.green { color: var(--green); border-color: rgba(52,211,153,0.35); background: rgba(52,211,153,0.1); }
    .kpi-pill.amber { color: #fb923c; border-color: rgba(251,146,60,0.35); background: rgba(251,146,60,0.1); }
    .highlights {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .hl-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 13px;
      padding: 16px 18px;
    }
    .hl-card.good {
      background: linear-gradient(155deg, rgba(16, 56, 46, 0.55), rgba(15, 22, 30, 0.92));
      border: 1px solid rgba(52, 211, 153, 0.32);
    }
    .hl-card.focus {
      background: linear-gradient(155deg, rgba(64, 42, 18, 0.52), rgba(20, 19, 28, 0.92));
      border: 1px solid rgba(251, 191, 36, 0.34);
    }
    .hl-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 11px;
    }
    .hl-card h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; margin: 0; font-weight: 800; display: flex; align-items: center; gap: 6px; }
    .hl-card.good h3 { color: var(--green); }
    .hl-card.focus h3 { color: var(--orange); }
    .hl-list { list-style: none; margin: 0; padding: 0; font-size: 13px; line-height: 1.5; color: #dde3f0; }
    .hl-list li { display: flex; gap: 9px; align-items: flex-start; margin-bottom: 8px; }
    .hl-bullet { flex-shrink: 0; width: 15px; height: 15px; margin-top: 2px; display: inline-flex; align-items: center; justify-content: center; }
    .hl-card.good .hl-bullet { color: var(--green); }
    .hl-card.focus .hl-bullet { color: var(--orange); }
    .bar-wrap {
      width: 78px;
      height: 6px;
      background: #1c2233;
      border-radius: 999px;
      overflow: hidden;
      display: inline-block;
      vertical-align: middle;
      margin-left: 8px;
      border: none;
    }
    .legend-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
      margin-right: 8px;
      margin-bottom: 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid var(--border-strong);
    }
    .mode-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: var(--text);
      margin-left: 6px;
      vertical-align: middle;
    }
    .bar-wrap {
      width: 84px;
      height: 6px;
      background: var(--bg);
      border-radius: 999px;
      overflow: hidden;
      display: inline-block;
      vertical-align: middle;
      margin-left: 6px;
      border: 1px solid var(--border);
    }
    .bar-fill { height: 100%; border-radius: 999px; }
    .dim-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .dim-card {
      background: linear-gradient(155deg, #131826, #0d1019);
      border: 1px solid var(--border);
      border-radius: 13px;
      padding: 16px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .dim-card.strong { border-top: 2px solid var(--green); }
    .dim-card.mixed { border-top: 2px solid var(--cyan); }
    .dim-card.needs_attention { border-top: 2px solid var(--orange); }
    .dim-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .dim-title { font-size: 15px; font-weight: 700; color: var(--text); }
    .dim-subhead { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 700; margin: 4px 0 3px; }
    .dim-list { margin: 0; padding-left: 16px; font-size: 12.5px; line-height: 1.5; color: #d7dce8; }
    .dim-list li { margin-bottom: 3px; }
    .empty { color: var(--muted); font-size: 14px; margin-top: 40px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-brand">
      <svg class="brand-logo" viewBox="0 0 42 42" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Fun Engine Logo">
        <defs>
          <linearGradient id="fe-pad" x1="4" y1="8" x2="38" y2="34" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="50%" stop-color="#818cf8"/>
            <stop offset="100%" stop-color="#f59e0b"/>
          </linearGradient>
        </defs>
        <rect x="1.5" y="1.5" width="39" height="39" rx="11" fill="#131622" stroke="url(#fe-pad)" stroke-width="1.5"/>
        <path d="M13 15.5C10.2 15.5 8.5 18 8 21.5L7.4 25.5C7 27.8 8.7 29.5 10.6 29.5C12 29.5 13.1 28.5 14 27L15.4 24.8H26.6L28 27C28.9 28.5 30 29.5 31.4 29.5C33.3 29.5 35 27.8 34.6 25.5L34 21.5C33.5 18 31.8 15.5 29 15.5H13Z" fill="url(#fe-pad)" fill-opacity="0.22" stroke="url(#fe-pad)" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M13.5 19.2V23.2M11.5 21.2H15.5" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round"/>
        <circle cx="27.2" cy="19.8" r="1.4" fill="#fde047"/>
        <circle cx="29.8" cy="22" r="1.4" fill="#34d399"/>
      </svg>
      <div>
        <div class="brand-title">FUN ENGINE</div>
        <div class="brand-sub">Powered by AI &middot; Optimised for humans</div>
      </div>
    </div>
    <nav class="topbar-nav" role="tablist">
      <button id="tab-research" class="nav-pill active" role="tab" onclick="setTab('research')">Lab <span id="cnt-lab" class="tab-count">0</span></button>
      <button id="tab-populations" class="nav-pill" role="tab" onclick="setTab('populations')">Players <span id="cnt-pop" class="tab-count">0</span></button>
      <button id="tab-evaluations" class="nav-pill" role="tab" onclick="setTab('evaluations')">Critics <span id="cnt-eval" class="tab-count">0</span></button>
      <button id="tab-play" class="nav-pill" role="tab" onclick="setTab('play')">Playtest <span id="cnt-play" class="tab-count">0</span></button>
    </nav>
    <div class="topbar-actions">
      <button id="topbar-refresh-btn" class="topbar-refresh" onclick="load(true)">↻ Refresh <span class="kbd" style="margin-left:4px;">R</span></button>
    </div>
  </header>
  <aside>
    <div id="sidebar-subbar"></div>
    <div class="sidebar-scroll">
      <div id="exp-list">Loading...</div>
    </div>
    <div class="sidebar-footer">
      <span>OVERHEAT Lab</span>
      <span><span class="kbd">1</span>–<span class="kbd">4</span> <span class="kbd">R</span></span>
    </div>
  </aside>
  <main id="detail">
    <p class="empty">Select an item on the left to inspect.</p>
  </main>

  <script>
    let experiments = [];
    let populations = [];
    let evaluations = [];
    let panels = [];
    let batches = [];
    let discoveryData = { reports: [], memory: null };
    let calibrationData = null;
    let humanData = { sessions: [], state: null, snapshots: [] };
    let activeBlindSession = null;
    let lastRevealResult = null;
    let preselectedPlaytestExpId = null;
    let activeTab = 'research';
    let labSubView = 'batches';
    let selectedId = null;

    function esc(s) {
      return String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    }

    function getActiveItems() {
      if (activeTab === 'populations') return populations;
      if (activeTab === 'evaluations') return [{ id: '__critic_calibration__' }, ...panels, ...evaluations];
      if (activeTab === 'research') {
        if (labSubView === 'builds') return experiments;
        if (labSubView === 'discovery') return [{ id: '__research_memory__' }, ...(discoveryData.reports || [])];
        return batches;
      }
      if (activeTab === 'play') return [{ id: '__blind_ab_studio__' }, { id: '__human_pref_model__' }, ...(humanData.sessions || [])];
      return experiments;
    }

    function updateTabButtons() {
      const btnLab = document.getElementById('tab-research');
      const btnPop = document.getElementById('tab-populations');
      const btnEval = document.getElementById('tab-evaluations');
      const btnPlay = document.getElementById('tab-play');
      const cntLab = document.getElementById('cnt-lab');
      const cntPop = document.getElementById('cnt-pop');
      const cntEval = document.getElementById('cnt-eval');
      const cntPlay = document.getElementById('cnt-play');
      if (btnLab) btnLab.classList.toggle('active', activeTab === 'research' || activeTab === 'experiments');
      if (btnPop) btnPop.classList.toggle('active', activeTab === 'populations');
      if (btnEval) btnEval.classList.toggle('active', activeTab === 'evaluations');
      if (btnPlay) btnPlay.classList.toggle('active', activeTab === 'play');
      if (cntLab) cntLab.textContent = String(batches.length + experiments.length);
      if (cntPop) cntPop.textContent = String(populations.length);
      if (cntEval) cntEval.textContent = String(evaluations.length + panels.length);
      if (cntPlay) cntPlay.textContent = String((humanData.sessions || []).filter((s) => s.status === 'completed').length);

      const subBar = document.getElementById('sidebar-subbar');
      if (subBar) {
        if (activeTab === 'research' || activeTab === 'experiments') {
          subBar.innerHTML = \`
            <div class="sub-bar">
              <button class="sub-btn \${labSubView === 'batches' ? 'active' : ''}" onclick="setLabSubView('batches')">Batches (\${batches.length})</button>
              <button class="sub-btn \${labSubView === 'discovery' ? 'active' : ''}" onclick="setLabSubView('discovery')">Discovery (\${(discoveryData.reports || []).length})</button>
              <button class="sub-btn \${labSubView === 'builds' ? 'active' : ''}" onclick="setLabSubView('builds')">Builds (\${experiments.length})</button>
            </div>
          \`;
        } else {
          subBar.innerHTML = '';
        }
      }
    }

    window.setLabSubView = function(view) {
      labSubView = view;
      activeTab = 'research';
      const items = getActiveItems();
      selectedId = items.length > 0 ? items[0].id : null;
      updateTabButtons();
      renderList();
      renderDetail();
    };

    window.openBlindPlaytestFor = function(expId) {
      preselectedPlaytestExpId = expId;
      activeBlindSession = null;
      lastRevealResult = null;
      activeTab = 'play';
      selectedId = '__blind_ab_studio__';
      updateTabButtons();
      renderList();
      renderDetail();
    };

    window.addEventListener('keydown', (e) => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === '1') setTab('research');
      else if (e.key === '2') setTab('populations');
      else if (e.key === '3') setTab('evaluations');
      else if (e.key === '4') setTab('play');
      else if (e.key.toLowerCase() === 'r') load(true);
    });

    window.setTab = function(tab) {
      activeTab = tab;
      const items = getActiveItems();
      selectedId = items.length > 0 ? items[0].id : null;
      updateTabButtons();
      renderList();
      renderDetail();
    };

    window.recordDisagreement = async function(expId) {
      const prefer = prompt('Your human verdict? Type "baseline", "experiment", or "tie":', 'baseline');
      if (!prefer || !['baseline', 'experiment', 'tie'].includes(prefer.trim())) return;
      const why = prompt('Why did you disagree with the AI recommendation? (e.g., "Felt too easy and lost arcade tension")');
      if (!why || !why.trim()) return;
      try {
        const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/disagree', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefer: prefer.trim(), why: why.trim(), reviewerId: 'human-designer' }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to record disagreement');
        await load();
        activeTab = 'evaluations';
        selectedId = '__critic_calibration__';
        updateTabButtons();
        renderList();
        renderDetail();
      } catch (err) {
        alert('Could not record disagreement: ' + (err.message || err));
      }
    };

    window.convenePanel = async function(expId, btnEl) {
      const orig = btnEl.textContent;
      btnEl.disabled = true;
      btnEl.textContent = 'Convening 4-Specialist Panel...';
      try {
        const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/panel', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Panel failed');
        await load();
        activeTab = 'evaluations';
        selectedId = data.panelId;
        updateTabButtons();
        renderList();
        renderDetail();
      } catch (err) {
        alert('Panel evaluation failed: ' + (err.message || err));
        btnEl.textContent = orig;
      } finally {
        btnEl.disabled = false;
      }
    };

    window.verifyCandidate = async function(expId, btnEl) {
      const orig = btnEl.textContent;
      btnEl.disabled = true;
      btnEl.textContent = 'Running live AI playtest (~60s)...';
      try {
        const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/verify', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Verification failed');
        await load();
        activeTab = 'evaluations';
        selectedId = data.evaluationId;
        updateTabButtons();
        renderList();
        renderDetail();
      } catch (err) {
        alert('Live AI verification failed: ' + (err.message || err));
        btnEl.textContent = orig;
      } finally {
        btnEl.disabled = false;
      }
    };

    window.launchPlayable = async function(expId, btnEl) {
      const orig = btnEl.textContent;
      btnEl.disabled = true;
      btnEl.textContent = 'Starting isolated build...';
      try {
        const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/launch', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Launch failed');
        window.open(data.url, '_blank', 'noopener');
        btnEl.textContent = '▶ Open Running Build (' + data.url.replace('http://', '') + ')';
      } catch (err) {
        alert('Could not launch isolated build: ' + (err.message || err));
        btnEl.textContent = orig;
      } finally {
        btnEl.disabled = false;
      }
    };

    let refreshResetTimer = null;
    async function load(showFeedback = false) {
      const btn = document.getElementById('topbar-refresh-btn');
      if (btn && showFeedback) {
        if (refreshResetTimer) clearTimeout(refreshResetTimer);
        btn.style.borderColor = 'var(--cyan)';
        btn.style.color = 'var(--cyan)';
        btn.innerHTML = '↻ Refreshing...';
      }
      const [expRes, popRes, evalRes, panelRes, labRes, calRes, humanRes, discRes] = await Promise.all([
        fetch('/api/experiments'),
        fetch('/api/populations'),
        fetch('/api/evaluations'),
        fetch('/api/panels'),
        fetch('/api/batches'),
        fetch('/api/critic-calibration'),
        fetch('/api/human-playtest'),
        fetch('/api/discovery'),
      ]);
      experiments = (await expRes.json()).reverse();
      populations = (await popRes.json()).reverse();
      evaluations = (await evalRes.json()).reverse();
      panels = (await panelRes.json()).reverse();
      batches = (await labRes.json()).reverse();
      calibrationData = await calRes.json();
      humanData = await humanRes.json();
      discoveryData = await discRes.json();
      if (discoveryData.reports) discoveryData.reports = [...discoveryData.reports].reverse();
      if (humanData.sessions) humanData.sessions = [...humanData.sessions].reverse();
      updateTabButtons();
      const items = getActiveItems();
      if (!selectedId || !items.some((x) => x.id === selectedId)) {
        selectedId = items.length > 0 ? items[0].id : null;
      }
      renderList();
      renderDetail();
      if (btn && showFeedback) {
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        btn.style.borderColor = 'var(--green)';
        btn.style.color = 'var(--green)';
        btn.innerHTML = '✓ Updated ' + now;
        refreshResetTimer = setTimeout(() => {
          btn.style.borderColor = '';
          btn.style.color = '';
          btn.innerHTML = '↻ Refresh <span class="kbd" style="margin-left:4px;">R</span>';
        }, 1800);
      }
    }

    function renderList() {
      const el = document.getElementById('exp-list');
      if (activeTab === 'play') {
        const st = humanData.state || {};
        const completed = (humanData.sessions || []).filter((s) => s.status === 'completed');
        const studioCard = \`
          <div class="exp-item \${selectedId === '__blind_ab_studio__' ? 'active' : ''}" onclick="selectExp('__blind_ab_studio__')">
            \${selectedId === '__blind_ab_studio__' ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">Phase 5 &middot; Blind A/B Studio</div>
            <div class="exp-title">Play &amp; Rate Build A vs Build B</div>
            <span class="badge promoted_candidate">Randomised Order</span>
          </div>
        \`;
        const modelCard = \`
          <div class="exp-item \${selectedId === '__human_pref_model__' ? 'active' : ''}" onclick="selectExp('__human_pref_model__')">
            \${selectedId === '__human_pref_model__' ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">Preference Model &middot; v\${st.version ?? 1}</div>
            <div class="exp-title">Beliefs, Discrepancies &amp; History</div>
            <span class="badge evaluated">\${Object.keys(st.testers || {}).length} Tester(s) &middot; \${completed.length} Session(s)</span>
          </div>
        \`;
        const sessionCards = completed.map((s) => {
          const isActive = s.id === selectedId;
          const timeLabel = s.completedAt ? new Date(s.completedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          const badgeCls = s.agreedWithAutomation === false ? 'failed' : (s.unblindedChoice === 'experiment' ? 'promoted_candidate' : 'evaluated');
          return \`
            <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(s.id)}')">
              \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
              <div class="exp-id">\${esc(s.testerName)} &middot; \${esc(timeLabel)} &middot; \${esc(s.split)}</div>
              <div class="exp-title">\${esc(s.experimentTitle)}</div>
              <span class="badge \${badgeCls}">Chose \${esc(s.unblindedChoice)} (\${s.ratings?.enjoyment ?? '-'}/5)</span>
            </div>
          \`;
        }).join('');
        el.innerHTML = studioCard + modelCard + sessionCards;
        return;
      }
      if (activeTab === 'research' && labSubView === 'discovery') {
        const mem = discoveryData.memory || {};
        const memCard = \`
          <div class="exp-item \${selectedId === '__research_memory__' ? 'active' : ''}" onclick="selectExp('__research_memory__')">
            \${selectedId === '__research_memory__' ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">Phase 6 &middot; Research Memory v\${mem.version ?? 1}</div>
            <div class="exp-title">Variant Portfolio &amp; Knowledge</div>
            <span class="badge promoted_candidate">\${(mem.variantPortfolio || []).length} Distinct Variant(s)</span>
          </div>
        \`;
        const repCards = (discoveryData.reports || []).map((r) => {
          const isActive = r.id === selectedId;
          const timeLabel = r.createdAt ? new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          return \`
            <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(r.id)}')">
              \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
              <div class="exp-id">\${esc(r.mode.toUpperCase())} Report &middot; \${esc(timeLabel)}</div>
              <div class="exp-title">\${(r.playableVariants || []).length} playable variant(s) &middot; \${esc(r.status)}</div>
              <span class="badge evaluated">\${(r.mechanicInteractions || []).length} Interaction(s)</span>
            </div>
          \`;
        }).join('');
        el.innerHTML = memCard + repCards;
        return;
      }
      if (activeTab === 'research' && labSubView === 'batches') {
        if (batches.length === 0) {
          el.innerHTML = '<p class="subtitle">No autonomous research batches yet. Run <code>npm run research</code>.</p>';
          return;
        }
        el.innerHTML = batches.map((b) => {
          const timeLabel = b.createdAt ? new Date(b.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          const isActive = b.id === selectedId;
          return \`
            <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(b.id)}')">
              \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
              <div class="exp-id">Research Batch &middot; \${esc(timeLabel)}</div>
              <div class="exp-title">\${b.usage.iterationsCompleted} experiments &middot; \${b.promisingCandidates.length} promising</div>
              <span class="badge \${b.promisingCandidates.length > 0 ? 'promoted_candidate' : 'evaluated'}">\${b.promisingCandidates.length} Candidate\${b.promisingCandidates.length === 1 ? '' : 's'}</span>
            </div>
          \`;
        }).join('');
        return;
      }
      if (activeTab === 'evaluations') {
        const calCard = \`
          <div class="exp-item \${selectedId === '__critic_calibration__' ? 'active' : ''}" onclick="selectExp('__critic_calibration__')">
            \${selectedId === '__critic_calibration__' ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">Critic Calibration &middot; v\${calibrationData?.preferenceModel?.version ?? 1}</div>
            <div class="exp-title">Disagreement Memory &amp; Preference Model</div>
            <span class="badge evaluated">\${calibrationData?.preferenceModel?.totalHumanJudgments ?? 0} Human Judgment(s)</span>
          </div>
        \`;
        const combined = [...panels.map((p) => ({ ...p, _kind: 'panel' })), ...evaluations.map((e) => ({ ...e, _kind: 'eval' }))];
        el.innerHTML = calCard + combined.map((item) => {
          const timeLabel = item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          const isActive = item.id === selectedId;
          if (item._kind === 'panel') {
            return \`
              <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(item.id)}')">
                \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
                <div class="exp-id">4-Specialist Panel &middot; \${esc(timeLabel)}</div>
                <div class="exp-title">\${esc(item.targetTitle)}</div>
                <span class="badge awaiting_human_review">Provisional AI Panel</span>
              </div>
            \`;
          }
          const attn = (item.dimensions || []).filter((d) => d.signal === 'needs_attention').length;
          return \`
            <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(item.id)}')">
              \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
              <div class="exp-id">\${esc(item.targetType.toUpperCase())} &middot; \${esc(timeLabel)}</div>
              <div class="exp-title">8-Dimension Critic &middot; \${esc((item.gameId || '').toUpperCase())}</div>
              <span class="badge \${attn === 0 ? 'promoted_candidate' : 'awaiting_human_review'}">\${attn === 0 ? '✓ All Strong/Mixed' : attn + ' Focus Area(s)'}</span>
            </div>
          \`;
        }).join('');
        return;
      }
      if (activeTab === 'populations') {
        if (populations.length === 0) {
          el.innerHTML = '<p class="subtitle">No population studies yet. Run <code>npm run cli -- population</code>.</p>';
          return;
        }
        el.innerHTML = populations.map((p) => {
          const modeLabel = p.mode === 'browser' ? 'Live Browser' : 'Simulated';
          const mechLabel = String(p.parameterOverrides?.mechId || 'vanguard').toUpperCase();
          const dateLabel = p.createdAt ? new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          const isActive = p.id === selectedId;
          return \`
          <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(p.id)}')">
            \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">\${esc(modeLabel)} &middot; \${esc(mechLabel)} &middot; \${esc(dateLabel)}</div>
            <div class="exp-title">\${p.profiles.length} profiles &times; \${p.attemptsPerProfile} run\${p.attemptsPerProfile === 1 ? '' : 's'}</div>
            <span class="badge \${p.allDifferentiationChecksPassed ? 'promoted_candidate' : 'awaiting_human_review'}">\${p.allDifferentiationChecksPassed ? '✓ Validated' : '⚠ Needs Review'}</span>
          </div>
        \`;
        }).join('');
        return;
      }
      if (experiments.length === 0) {
        el.innerHTML = '<p class="subtitle">No experiments yet. Run <code>npm run cli -- baseline</code>.</p>';
        return;
      }
      el.innerHTML = experiments.map((e) => {
        const title = e.isBaseline ? 'Baseline Snapshot' : (e.hypothesis?.title || 'Experiment');
        const kindLabel = e.isBaseline ? 'Baseline' : 'Experiment';
        const timeLabel = e.createdAt ? new Date(e.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const isActive = e.id === selectedId;
        const statusLabel = e.status.replace(/_/g, ' ');
        return \`
          <div class="exp-item \${isActive ? 'active' : ''}" onclick="selectExp('\${esc(e.id)}')">
            \${isActive ? \`<span class="exp-active-icon">\${SVG.gamepadGold}</span>\` : ''}
            <div class="exp-id">\${esc(kindLabel)} &middot; \${esc(timeLabel)}</div>
            <div class="exp-title">\${esc(title)}</div>
            <span class="badge \${esc(e.status)}">\${esc(statusLabel)}</span>
            <span style="font-size:11px;color:#8a93a6;margin-left:6px;">\${e.playtestRuns.length} run\${e.playtestRuns.length === 1 ? '' : 's'}</span>
          </div>
        \`;
      }).join('');
    }

    window.selectExp = function(id) {
      selectedId = id;
      renderList();
      renderDetail();
    };

    function countEvents(events) {
      const counts = {};
      for (const ev of (events || [])) {
        counts[ev.type] = (counts[ev.type] || 0) + 1;
      }
      return counts;
    }

    const SVG = {
      gamepadGold: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7.5 6C4.8 6 3 8.2 2.5 11.4L1.9 15.6C1.6 17.6 3.1 19 4.8 19C6 19 7 18.2 7.8 16.9L9.1 15H14.9L16.2 16.9C17 18.2 18 19 19.2 19C20.9 19 22.4 17.6 22.1 15.6L21.5 11.4C21 8.2 19.2 6 16.5 6H7.5ZM7.5 9.5H9V11H10.5V12.5H9V14H7.5V12.5H6V11H7.5V9.5ZM16 10.2A1.1 1.1 0 1 1 16 12.4A1.1 1.1 0 1 1 16 10.2ZM18.4 12A1.1 1.1 0 1 1 18.4 14.2A1.1 1.1 0 1 1 18.4 12Z"/></svg>',
      gamepadMini: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M7.5 7C5.2 7 3.7 8.9 3.2 11.6L2.7 15.2C2.4 16.9 3.7 18 5.1 18C6.1 18 6.9 17.3 7.6 16.2L8.7 14.5H15.3L16.4 16.2C17.1 17.3 17.9 18 18.9 18C20.3 18 21.6 16.9 21.3 15.2L20.8 11.6C20.3 8.9 18.8 7 16.5 7H7.5Z"/></svg>',
      bolt: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z" fill="currentColor" fill-opacity="0.9"/><text x="16.5" y="19.5" fill="currentColor" font-size="9" font-weight="800" font-family="sans-serif">x</text></svg>',
      shield: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M12 2.5L4.5 5.8V11.5C4.5 16.4 7.7 20.6 12 22C16.3 20.6 19.5 16.4 19.5 11.5V5.8L12 2.5Z" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 5.2L7 7.4V11.4C7 14.9 9.1 17.9 12 19C14.9 17.9 17 14.9 17 11.4V7.4L12 5.2Z" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.6"/></svg>',
      ribbon: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="9.5" r="6" fill="currentColor" fill-opacity="0.2" stroke="currentColor" stroke-width="1.8"/><path d="M9.5 9.6L11.2 11.3L14.8 7.7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 15L8 21.5L12 19.2L16 21.5L15 15" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      dice: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="12" height="12" rx="2.5" transform="rotate(-10 10 10)" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.7"/><circle cx="8" cy="8.5" r="1.1" fill="currentColor"/><circle cx="12" cy="11.5" r="1.1" fill="currentColor"/><circle cx="11.5" cy="7.8" r="1.1" fill="currentColor"/><path d="M13 15.5H19.5C20.6 15.5 21.5 16.4 21.5 17.5V19C21.5 20.1 20.6 21 19.5 21H13C11.9 21 11 20.1 11 19V17.5C11 16.4 11.9 15.5 13 15.5Z" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.5"/></svg>',
      checkCircle: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M8.5 12.2L10.9 14.6L15.8 9.6"/></svg>',
      warnTri: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5L21 19.5H3L12 3.5Z"/><path d="M12 9.5V13.8"/><circle cx="12" cy="16.8" r="0.7" fill="currentColor"/></svg>',
      sparklePad: '<svg width="34" height="16" viewBox="0 0 38 18" fill="none"><path d="M7 2L8.1 5.4L11.5 6.5L8.1 7.6L7 11L5.9 7.6L2.5 6.5L5.9 5.4L7 2Z" fill="#fde047"/><path d="M21 4.5C18.8 4.5 17.4 6.2 17 8.8L16.5 12C16.2 13.6 17.5 14.8 18.8 14.8C19.8 14.8 20.6 14.1 21.3 13L22.3 11.5H28.7L29.7 13C30.4 14.1 31.2 14.8 32.2 14.8C33.5 14.8 34.8 13.6 34.5 12L34 8.8C33.6 6.2 32.2 4.5 30 4.5H21Z" stroke="#34d399" stroke-width="1.5" stroke-linejoin="round"/></svg>',
      wave: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"><path d="M3 12H6M9 7V17M13 4V20M17 8V16M21 11V13"/></svg>',
    };

    function profileIcon(id) {
      if (id.includes('beginner')) return '🐣';
      if (id.includes('expert')) return '🏆';
      if (id.includes('intermediate')) return '⚡';
      if (id.includes('aggressive')) return '🔥';
      if (id.includes('cautious')) return '🛡️';
      if (id.includes('exploratory')) return '🧭';
      return '🎮';
    }

    function renderDimensionRadarSvg(dimensions) {
      if (!dimensions || dimensions.length < 3) return '';
      const W = 540, H = 260, cx = 270, cy = 132, R = 86;
      const n = dimensions.length;
      const valFor = (sig) => sig === 'strong' ? 0.92 : sig === 'mixed' ? 0.6 : sig === 'needs_attention' ? 0.3 : 0.2;
      const colFor = (sig) => sig === 'strong' ? '#34d399' : sig === 'mixed' ? '#38bdf8' : '#fbbf24';

      const rings = [0.33, 0.66, 1.0].map((f) => {
        const pts = dimensions.map((_, i) => {
          const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
          return \`\${(cx + Math.cos(ang) * R * f).toFixed(1)},\${(cy + Math.sin(ang) * R * f).toFixed(1)}\`;
        }).join(' ');
        return \`<polygon points="\${pts}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1" />\`;
      }).join('');

      const axes = dimensions.map((d, i) => {
        const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const x2 = cx + Math.cos(ang) * R;
        const y2 = cy + Math.sin(ang) * R;
        const lx = cx + Math.cos(ang) * (R + 18);
        const ly = cy + Math.sin(ang) * (R + 14);
        const anchor = Math.cos(ang) > 0.25 ? 'start' : Math.cos(ang) < -0.25 ? 'end' : 'middle';
        const shortName = d.name.split('&')[0].trim();
        return \`
          <line x1="\${cx}" y1="\${cy}" x2="\${x2.toFixed(1)}" y2="\${y2.toFixed(1)}" stroke="rgba(255,255,255,0.08)" />
          <text x="\${lx.toFixed(1)}" y="\${(ly + 3).toFixed(1)}" fill="#c9d1e0" font-size="11" font-weight="600" text-anchor="\${anchor}">\${esc(shortName)}</text>
        \`;
      }).join('');

      const dataPts = dimensions.map((d, i) => {
        const ang = -Math.PI / 2 + (i / n) * Math.PI * 2;
        const r = R * valFor(d.signal);
        return { x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, col: colFor(d.signal), name: d.name };
      });
      const polyPts = dataPts.map((p) => \`\${p.x.toFixed(1)},\${p.y.toFixed(1)}\`).join(' ');
      const dots = dataPts.map((p) => \`<circle cx="\${p.x.toFixed(1)}" cy="\${p.y.toFixed(1)}" r="4.5" fill="\${p.col}" stroke="#ffffff" stroke-width="1.4" filter="url(#radar-glow)" />\`).join('');

      return \`
        <div class="card">
          <h2 style="display:flex;align-items:center;gap:7px;">\${SVG.wave} 8-Dimension Quality Profile (No Single Aggregate Score)</h2>
          <div style="margin-bottom:8px;">
            <span class="legend-pill" style="border-color:#34d39955;color:#34d399;">● Strong</span>
            <span class="legend-pill" style="border-color:#38bdf855;color:#38bdf8;">● Mixed</span>
            <span class="legend-pill" style="border-color:#fbbf2455;color:#fbbf24;">● Needs Attention</span>
          </div>
          <svg viewBox="0 0 \${W} \${H}" style="width:100%;max-width:620px;height:auto;display:block;margin:0 auto;">
            <defs>
              <filter id="radar-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
              <radialGradient id="radar-fill" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34" />
                <stop offset="100%" stop-color="#34d399" stop-opacity="0.08" />
              </radialGradient>
            </defs>
            \${rings}
            \${axes}
            <polygon points="\${polyPts}" fill="url(#radar-fill)" stroke="#38bdf8" stroke-width="2.2" filter="url(#radar-glow)" />
            \${dots}
          </svg>
        </div>
      \`;
    }

    function renderBatchFunnelBar(batch) {
      const iters = batch.iterations || [];
      if (iters.length === 0) return '';
      const prom = iters.filter((i) => i.decision === 'further_investigate').length;
      const ref = iters.filter((i) => i.decision === 'refine').length;
      const rej = iters.filter((i) => i.decision === 'abandon' || i.decision === 'rejected_on_holdout').length;
      const total = iters.length;
      const pPct = Math.round((prom / total) * 100);
      const rPct = Math.round((ref / total) * 100);
      const jPct = Math.max(0, 100 - pPct - rPct);
      return \`
        <div class="card">
          <h2 style="display:flex;align-items:center;gap:7px;">\${SVG.wave} Research Funnel &amp; Experiment Impact (\${total} Experiments)</h2>
          <div style="display:flex;height:14px;border-radius:999px;overflow:hidden;background:#0d1019;border:1px solid var(--border);margin-bottom:10px;">
            \${prom > 0 ? \`<div style="width:\${pPct}%;background:linear-gradient(90deg,#10b981,#34d399);" title="Promising: \${prom}"></div>\` : ''}
            \${ref > 0 ? \`<div style="width:\${rPct}%;background:linear-gradient(90deg,#0284c7,#38bdf8);" title="Refine/Tie: \${ref}"></div>\` : ''}
            \${rej > 0 ? \`<div style="width:\${jPct}%;background:linear-gradient(90deg,#dc2626,#f87171);" title="Rejected/Abandoned: \${rej}"></div>\` : ''}
          </div>
          <div style="margin-bottom:14px;">
            <span class="legend-pill" style="border-color:#34d39955;color:#34d399;">✓ Promising &amp; Shortlisted (\${prom})</span>
            <span class="legend-pill" style="border-color:#38bdf855;color:#38bdf8;">↻ Refine / Tie (\${ref})</span>
            <span class="legend-pill" style="border-color:#f8717155;color:#f87171;">✗ Rejected / Holdout Failed (\${rej})</span>
          </div>
          \${renderBatchImpactChart(batch)}
        </div>
      \`;
    }

    function renderBatchImpactChart(batch) {
      const iters = batch.iterations || [];
      if (iters.length === 0) return '';
      const rows = iters.map((it) => {
        const deltas = it.statisticalDeltas || [];
        const expD = deltas.find((d) => d.metric === 'expert_score');
        const begD = deltas.find((d) => d.metric === 'beginner_score');
        const expPct = expD && expD.meanB > 0 ? ((expD.meanA - expD.meanB) / expD.meanB) * 100 : 0;
        const begPct = begD && begD.meanB > 0 ? ((begD.meanA - begD.meanB) / begD.meanB) * 100 : 0;
        const label = (it.hypothesis?.title || it.experimentId).replace(/\s*\([^)]*\)/g, '').slice(0, 30);
        const col = it.decision === 'further_investigate' ? '#34d399' : (it.decision === 'abandon' || it.decision === 'rejected_on_holdout' ? '#f87171' : '#38bdf8');
        return { label, expPct, begPct, col };
      });
      const maxAbs = Math.max(25, ...rows.map((r) => Math.max(Math.abs(r.expPct), Math.abs(r.begPct))));
      const rowH = 22;
      const W = 760, labelW = 225, padR = 54, H = rows.length * rowH + 26;
      const plotW = W - labelW - padR;
      const zeroX = labelW + plotW / 2;
      const scale = (pct) => (pct / maxAbs) * (plotW / 2);

      const bars = rows.map((r, idx) => {
        const y = 18 + idx * rowH;
        const wExp = scale(r.expPct);
        const xExp = wExp >= 0 ? zeroX : zeroX + wExp;
        const wBeg = scale(r.begPct);
        const xBeg = wBeg >= 0 ? zeroX : zeroX + wBeg;
        const sign = r.expPct >= 0 ? '+' : '';
        return \`
          <text x="\${labelW - 8}" y="\${y + 11}" fill="#cbd5e1" font-size="11" text-anchor="end">\${esc(r.label)}</text>
          <rect x="\${xBeg.toFixed(1)}" y="\${y + 1}" width="\${Math.max(1.5, Math.abs(wBeg)).toFixed(1)}" height="5" rx="2" fill="#fb923c" fill-opacity="0.7" />
          <rect x="\${xExp.toFixed(1)}" y="\${y + 8}" width="\${Math.max(1.5, Math.abs(wExp)).toFixed(1)}" height="7" rx="2" fill="\${r.col}" />
          <text x="\${W - 6}" y="\${y + 12}" fill="\${r.col}" font-size="10.5" font-family="ui-monospace,monospace" text-anchor="end">\${sign}\${Math.round(r.expPct)}%</text>
        \`;
      }).join('');

      return \`
        <div style="font-size:11px;color:var(--muted);margin-bottom:6px;display:flex;gap:14px;align-items:center;">
          <span><span style="display:inline-block;width:10px;height:6px;background:#34d399;border-radius:2px;margin-right:4px;"></span>Expert score &Delta;% vs Baseline</span>
          <span><span style="display:inline-block;width:10px;height:5px;background:#fb923c;border-radius:2px;margin-right:4px;"></span>Beginner score &Delta;% vs Baseline</span>
        </div>
        <svg viewBox="0 0 \${W} \${H}" style="width:100%;height:auto;display:block;">
          <line x1="\${zeroX.toFixed(1)}" y1="10" x2="\${zeroX.toFixed(1)}" y2="\${H - 6}" stroke="rgba(255,255,255,0.18)" stroke-dasharray="3 3" />
          <text x="\${zeroX.toFixed(1)}" y="10" fill="#8a93a6" font-size="10" font-family="ui-monospace,monospace" text-anchor="middle">0% (Baseline)</text>
          \${bars}
        </svg>
      \`;
    }

    function renderBellCurveSvg(profiles) {
      const series = profiles.slice(0, 6);
      if (series.length === 0) return '';

      const colors = {
        beginner: '#fb923c',
        intermediate: '#38bdf8',
        expert: '#34d399',
        aggressive: '#f87171',
        cautious: '#a78bfa',
        exploratory: '#facc15',
      };

      const W = 760, H = 225, padL = 32, padR = 24, padT = 26, padB = 34;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      let minX = Infinity, maxX = -Infinity;
      for (const p of series) {
        const sd = Math.max(p.score.stdDev || 0, p.score.mean * 0.14, 5000);
        minX = Math.min(minX, Math.max(0, p.score.mean - 2.6 * sd));
        maxX = Math.max(maxX, p.score.mean + 2.6 * sd);
      }
      if (maxX <= minX) maxX = minX + 10000;

      const xToPx = (x) => padL + ((x - minX) / (maxX - minX)) * plotW;

      const curves = series.map((p, idx) => {
        const mu = p.score.mean;
        const sd = Math.max(p.score.stdDev || 0, mu * 0.14, 5000);
        const pts = [];
        for (let i = 0; i <= 90; i++) {
          const x = minX + (i / 90) * (maxX - minX);
          const z = (x - mu) / sd;
          const yNorm = Math.exp(-0.5 * z * z);
          pts.push([xToPx(x), padT + plotH * (1 - yNorm * 0.88)]);
        }
        const strokePath = pts.map((pt, i) => (i === 0 ? 'M' : 'L') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1)).join(' ');
        const fillPath = strokePath + \` L\${pts[pts.length - 1][0].toFixed(1)},\${(padT + plotH).toFixed(1)} L\${pts[0][0].toFixed(1)},\${(padT + plotH).toFixed(1)} Z\`;
        const col = colors[p.profileId] || '#38bdf8';
        const peakX = xToPx(mu);
        const peakY = padT + plotH * 0.12;
        const gradId = 'grad-' + idx;
        return { p, col, gradId, strokePath, fillPath, peakX, peakY };
      });

      const gridLines = [0.25, 0.5, 0.75].map((f) => {
        const y = (padT + plotH * f).toFixed(1);
        return \`<line x1="\${padL}" y1="\${y}" x2="\${W - padR}" y2="\${y}" stroke="rgba(255,255,255,0.05)" stroke-dasharray="3 4" />\`;
      }).join('');

      const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
        const val = Math.round(minX + t * (maxX - minX));
        const px = xToPx(val);
        return \`<text x="\${px.toFixed(1)}" y="\${H - 10}" fill="#8a93a6" font-size="11" font-family="ui-monospace,monospace" text-anchor="middle">\${val >= 1000 ? Math.round(val / 1000) + 'k' : val}</text>\`;
      }).join('');

      const legend = curves.map((c) => \`<span class="legend-pill" style="border-color:\${c.col}55;color:\${c.col};">\${profileIcon(c.p.profileId)} \${esc(c.p.profileName)} (\${Math.round(c.p.score.mean).toLocaleString()})</span>\`).join('');

      return \`
        <div class="card">
          <h2 style="display:flex;align-items:center;gap:7px;">\${SVG.wave} Score Distribution Curves</h2>
          <div style="margin-bottom:10px;">\${legend}</div>
          <svg viewBox="0 0 \${W} \${H}" style="width:100%;height:auto;display:block;">
            <defs>
              <filter id="neon-glow" x="-15%" y="-15%" width="130%" height="130%">
                <feGaussianBlur stdDeviation="3.5" result="blur" />
                <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
              \${curves.map((c) => \`
                <linearGradient id="\${c.gradId}" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="\${c.col}" stop-opacity="0.42" />
                  <stop offset="100%" stop-color="\${c.col}" stop-opacity="0.02" />
                </linearGradient>
              \`).join('')}
            </defs>
            \${gridLines}
            <line x1="\${padL}" y1="\${padT + plotH}" x2="\${W - padR}" y2="\${padT + plotH}" stroke="rgba(255,255,255,0.12)" stroke-width="1" />
            \${curves.map((c) => \`
              <path d="\${c.fillPath}" fill="url(#\${c.gradId})" />
              <path d="\${c.strokePath}" fill="none" stroke="\${c.col}" stroke-width="2.6" filter="url(#neon-glow)" />
              <circle cx="\${c.peakX.toFixed(1)}" cy="\${c.peakY.toFixed(1)}" r="4.5" fill="\${c.col}" stroke="#ffffff" stroke-width="1.5" filter="url(#neon-glow)" />
            \`).join('')}
            \${ticks}
          </svg>
        </div>
      \`;
    }

    function barHtml(pct, color) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      return \`<span class="bar-wrap"><span class="bar-fill" style="width:\${clamped}%;background:\${color};"></span></span>\`;
    }

    function buildPopulationHighlights(pop) {
      const good = [];
      const focus = [];
      const byId = Object.fromEntries(pop.profiles.map((p) => [p.profileId, p]));
      const beg = byId.beginner;
      const mid = byId.intermediate;
      const exp = byId.expert;
      const agg = byId.aggressive;
      const cau = byId.cautious;

      if (exp && beg) {
        const ratio = (exp.score.mean / Math.max(1, beg.score.mean)).toFixed(2);
        if (exp.score.mean > beg.score.mean * 1.35) {
          good.push(\`Strong skill separation: Expert scored \${ratio}x higher than Beginner (\${Math.round(exp.score.mean).toLocaleString()} vs \${Math.round(beg.score.mean).toLocaleString()}).\`);
        } else {
          focus.push(\`Narrow skill gap (\${ratio}x): Expert and Beginner scores are too close — review dodging or wave difficulty.\`);
        }
        if (exp.hitsTaken.mean <= 1.5) {
          good.push(\`Expert survivability is crisp: averaged only \${exp.hitsTaken.mean.toFixed(1)} hits taken across \${exp.survivalSec.mean.toFixed(1)}s.\`);
        } else {
          focus.push(\`Expert took \${exp.hitsTaken.mean.toFixed(1)} hits on average — check bullet-pattern fairness or dodging clearances.\`);
        }
        if (beg.overloadRate.mean >= 0.75) {
          focus.push(\`Beginner cognitive overload is very high (\${Math.round(beg.overloadRate.mean * 100)}%) — early-wave bullet density may overwhelm new human players.\`);
        }
      }

      if (pop.stageProgressionAssessment) {
        const spa = pop.stageProgressionAssessment;
        for (const diag of (spa.diagnostics || [])) {
          if (spa.status === 'aligned') good.push(diag);
          else focus.push(diag);
        }
      }

      if (mid && beg && exp) {
        if (exp.score.mean > mid.score.mean && mid.score.mean > beg.score.mean) {
          good.push(\`Clean 3-tier skill ladder: Beginner (\${Math.round(beg.score.mean).toLocaleString()}) < Intermediate (\${Math.round(mid.score.mean).toLocaleString()}) < Expert (\${Math.round(exp.score.mean).toLocaleString()}).\`);
        } else {
          focus.push(\`Skill ladder is out of order between Beginner, Intermediate, and Expert.\`);
        }
      }

      if (agg && cau) {
        if (agg.avgPlayerX.mean > cau.avgPlayerX.mean + 35) {
          good.push(\`Clear personality contrast: Aggressive pushed forward (\${agg.avgPlayerX.mean.toFixed(0)}px) vs Cautious back-lane (\${cau.avgPlayerX.mean.toFixed(0)}px).\`);
        } else {
          focus.push(\`Aggressive and Cautious positioning are too similar (\${agg.avgPlayerX.mean.toFixed(0)}px vs \${cau.avgPlayerX.mean.toFixed(0)}px).\`);
        }
      }

      for (const c of (pop.differentiationChecks || [])) {
        if (!c.passed) {
          focus.push(\`Failed check — \${c.name}: \${c.details}\`);
        }
      }

      if (pop.attemptsPerProfile < 3) {
        focus.push(\`Small sample size (\${pop.attemptsPerProfile} run/profile) — run --attempts 5+ for tighter distributions and reliable effect sizes.\`);
      } else {
        good.push(\`Solid multi-seed sample (\${pop.attemptsPerProfile} identical seeds per profile).\`);
      }

      if (good.length === 0) good.push('Run completed cleanly with telemetry and behavioral metrics recorded.');
      if (focus.length === 0) focus.push('No automated red flags — next step is calibrating with real human playthroughs.');

      const failedChecks = (pop.differentiationChecks || []).filter((c) => !c.passed);
      const failedCount = failedChecks.length;
      const modeName = pop.mode === 'browser' ? 'live browser' : 'simulated';
      const gameLabel = (pop.gameId || 'game').toUpperCase();
      const verdictKind = failedCount > 0 ? 'bad' : (pop.attemptsPerProfile < 3 ? 'watch' : 'good');

      let verdictTitle;
      let verdictSub;

      if (failedCount > 0) {
        verdictTitle = \`Some player profiles overlapped more than expected (\${failedCount} check\${failedCount === 1 ? '' : 's'} failed)\`;
        verdictSub = \`In this \${modeName} study of \${gameLabel}, \${failedChecks[0].name.toLowerCase()} did not pass. Review "Focus Here" below before using this player population to test game changes.\`;
      } else if (exp && beg) {
        const ratio = (exp.score.mean / Math.max(1, beg.score.mean)).toFixed(1);
        const expScore = Math.round(exp.score.mean).toLocaleString();
        const begScore = Math.round(beg.score.mean).toLocaleString();
        if (pop.attemptsPerProfile < 3) {
          verdictTitle = \`Skill levels are separating well — run a few more attempts to confirm\`;
          verdictSub = \`In this \${modeName} test of \${gameLabel}, Expert players scored \${ratio}x higher than Beginners (\${expScore} vs \${begScore}) and averaged \${exp.hitsTaken.mean.toFixed(1)} hits. Because this only ran \${pop.attemptsPerProfile} attempt\${pop.attemptsPerProfile === 1 ? '' : 's'} per profile, run 5+ attempts to confirm the spread holds up.\`;
        } else {
          verdictTitle = \`Player profiles are clearly differentiated and ready for experiments\`;
          verdictSub = \`Across \${pop.attemptsPerProfile} identical seeds per profile in \${gameLabel} (\${modeName}), Expert players outscored Beginners by \${ratio}x (\${expScore} vs \${begScore}) while taking far fewer hits (\${exp.hitsTaken.mean.toFixed(1)} vs \${beg.hitsTaken.mean.toFixed(1)}). Simulated players remain approximate models, not replacements for human playtesters.\`;
        }
      } else {
        verdictTitle = \`Player population run completed (\${pop.profiles.length} profile\${pop.profiles.length === 1 ? '' : 's'})\`;
        verdictSub = \`Recorded \${pop.attemptsPerProfile} \${modeName} attempt\${pop.attemptsPerProfile === 1 ? '' : 's'} per profile on \${gameLabel}. Add both Beginner and Expert profiles to compare skill separation.\`;
      }

      return { good, focus, verdictKind, verdictTitle, verdictSub, beg, exp };
    }

    function buildExperimentHighlights(exp) {
      const good = [];
      const focus = [];
      const deltas = exp.evaluation?.deltas || [];
      const improved = deltas.filter((d) => d.direction === 'improved');
      const regressed = deltas.filter((d) => d.direction === 'regressed');

      if (exp.isBaseline) {
        good.push(\`Immutable baseline snapshot recorded on commit \${(exp.baselineVersion || 'n/a').slice(0, 7)}.\`);
      }
      if (improved.length > 0) {
        good.push(\`\${improved.length} proxy metric(s) moved in a positive direction: \${improved.map((d) => d.name).join(', ')}.\`);
      }
      if (regressed.length > 0) {
        focus.push(\`\${regressed.length} proxy metric(s) regressed: \${regressed.map((d) => d.name).join(', ')}.\`);
      }
      for (const w of (exp.evaluation?.warnings || [])) {
        focus.push(w);
      }
      if (exp.failureReason) {
        focus.push(\`Experiment failed: \${exp.failureReason}\`);
      }
      if (exp.humanFeedback.length === 0) {
        focus.push('No human playtest feedback recorded yet — playtest this build and log your rating below.');
      } else {
        const avg = exp.evaluation?.humanFeedbackSummary?.avgEnjoyment;
        if (avg >= 3.5) good.push(\`Human playtesters rated enjoyment \${avg}/5.\`);
        else focus.push(\`Human playtesters rated enjoyment low (\${avg}/5) — reconsider this design direction.\`);
      }

      if (good.length === 0) good.push('Session recorded cleanly with isolated workspace protecting production.');
      if (focus.length === 0) focus.push('Ready for human A/B comparison against baseline.');

      const verdictKind = exp.status === 'failed' || exp.status === 'rejected'
        ? 'bad'
        : (exp.status === 'promoted_candidate' ? 'good' : 'watch');
      const verdictTitle = exp.isBaseline
        ? 'Baseline Reference Ready'
        : exp.status === 'promoted_candidate'
          ? 'Human-Approved Candidate (Manual Merge Required)'
          : exp.status === 'rejected' || exp.status === 'failed'
            ? \`Do Not Promote (\${exp.status.toUpperCase()})\`
            : 'Awaiting Human Evaluation';
      const verdictSub = exp.conclusions || exp.evaluation?.rationale || 'Inspect telemetry, recordings, and log human feedback below.';

      return { good, focus, verdictKind, verdictTitle, verdictSub, improvedCount: improved.length, regressedCount: regressed.length };
    }

    function renderDetail() {
      const main = document.getElementById('detail');
      if (activeTab === 'play') {
        const st = humanData.state || {
          version: 1,
          ethicsGuardrail: '',
          representativenessWarning: '',
          collectiveWeights: {},
          areaAffinity: {},
          testers: {},
          beliefs: [],
          unreliableMetrics: [],
          discrepancies: [],
          validation: { trainCount: 0, validationCount: 0, hasEnoughDataForSplit: false, note: '' },
        };

        if (selectedId === '__human_pref_model__') {
          const testerEntries = Object.values(st.testers || {});
          const snapshots = [...(humanData.snapshots || [])].reverse();
          const weightRows = Object.entries(st.collectiveWeights || {}).map(([k, v]) => \`
            <div>
              <label>\${esc(k)} <span class="mono">(\${Number(v).toFixed(2)}x)</span></label>
              <input type="number" step="0.05" min="0.35" max="2.2" name="w_\${esc(k)}" value="\${Number(v).toFixed(2)}" />
            </div>
          \`).join('');
          const areaRows = Object.entries(st.areaAffinity || {}).map(([area, aff]) => \`
            <tr>
              <td><strong>\${esc(area.replace(/_/g, ' '))}</strong></td>
              <td class="mono" style="color:\${aff >= 0.2 ? 'var(--green)' : (aff <= -0.2 ? 'var(--red)' : 'var(--muted)')};">\${aff >= 0 ? '+' : ''}\${Number(aff).toFixed(2)}</td>
              <td>\${aff >= 0.2 ? 'Humans favoured experiments here' : (aff <= -0.2 ? 'Humans preferred baseline here' : 'Neutral / mixed')}</td>
            </tr>
          \`).join('');
          const testerRows = testerEntries.map((t) => \`
            <tr>
              <td><strong>\${esc(t.displayName)}</strong> <span class="badge evaluated">\${esc(t.role)}</span></td>
              <td class="mono">\${t.sessionsCompleted}</td>
              <td class="mono">\${t.dimensionAverages?.enjoyment ?? 0}/5</td>
              <td class="mono">\${t.dimensionAverages?.fairness ?? 0}/5</td>
              <td class="kv">\${esc(t.tasteSummary)}</td>
            </tr>
          \`).join('');
          const beliefCards = (st.beliefs || []).map((b) => \`
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:10px 12px;border:1px solid var(--border);border-radius:9px;margin-bottom:8px;background:rgba(19,22,32,0.6);">
              <div>
                <div style="margin-bottom:4px;">
                  <span class="badge \${b.scope === 'collective' ? 'promoted_candidate' : 'awaiting_human_review'}">\${esc(b.scope.toUpperCase())}</span>
                  \${b.editedByHuman ? '<span class="badge evaluated" style="margin-left:4px;">Human Edited</span>' : ''}
                </div>
                <div style="font-size:13px;line-height:1.45;">\${esc(b.statement)}</div>
              </div>
              <button style="margin-top:0;padding:4px 9px;font-size:11px;background:var(--surface-2);color:var(--red);border:1px solid rgba(248,113,113,0.35);" onclick="removeBelief('\${esc(b.id)}')">Remove</button>
            </div>
          \`).join('');
          const discCards = (st.discrepancies || []).map((d) => \`
            <div class="dim-card needs_attention" style="margin-bottom:10px;">
              <div class="dim-head">
                <div class="dim-title">Discrepancy: \${esc(d.subject.replace(/_/g, ' '))}</div>
                <span class="badge \${d.status === 'resolved' ? 'promoted_candidate' : 'failed'}">\${esc(d.status.toUpperCase())} &middot; \${d.automationDisagreementCount} mismatch(es)</span>
              </div>
              <ul class="dim-list">\${(d.hypotheses || []).map((h) => \`<li>\${esc(h)}</li>\`).join('')}</ul>
              <div class="kv"><strong>Recommended Action:</strong> \${esc(d.recommendedAction)}</div>
              \${d.status !== 'resolved' ? \`<button style="margin-top:4px;width:fit-content;background:var(--surface-2);color:var(--green);border:1px solid rgba(52,211,153,0.4);" onclick="resolveDiscrepancy('\${esc(d.id)}')">✓ Mark Investigated / Resolved</button>\` : ''}
            </div>
          \`).join('');
          const unreliableRows = (st.unreliableMetrics || []).map((m) => \`
            <tr>
              <td class="mono" style="color:var(--orange);">\${esc(m.metric)}</td>
              <td class="mono">\${m.contradictionCount}/\${m.totalObservations} (\${Math.round(m.contradictionRate * 100)}%)</td>
              <td>\${esc(m.directionNote)}</td>
              <td>\${esc(m.recommendation)}</td>
            </tr>
          \`).join('');
          const snapRows = snapshots.slice(0, 12).map((snap) => \`
            <tr>
              <td class="mono">v\${snap.version}</td>
              <td><span class="badge evaluated">\${esc(snap.actor)}</span></td>
              <td>\${esc(snap.reason)}</td>
              <td class="mono">\${esc(snap.timestamp ? new Date(snap.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')}</td>
              <td>\${snap.version !== st.version ? \`<button style="margin-top:0;padding:4px 9px;font-size:11px;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="revertHumanModel(\${snap.version})">↺ Revert</button>\` : '<span class="badge promoted_candidate">Current</span>'}</td>
            </tr>
          \`).join('');
          const v = st.validation || {};
          main.innerHTML = \`
            <div class="verdict \${(st.discrepancies || []).some((d) => d.status === 'open') ? 'watch' : 'good'}">
              <div>
                <div class="exp-id">Phase 5 &middot; Evolving Human Preference Model &middot; Version \${st.version}</div>
                <div class="verdict-title">Inspectable, Editable &amp; Reversible Understanding of Gameplay Quality</div>
                <p class="verdict-sub">\${esc(st.representativenessWarning)}</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <span class="badge evaluated">v\${st.version}</span>
                <button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="selectExp('__blind_ab_studio__')">← Back to Blind A/B Studio</button>
              </div>
            </div>
            <div class="card" style="border-color:rgba(52,211,153,0.3);">
              <h2>Ethics Guardrail</h2>
              <p class="kv" style="margin:0;">\${esc(st.ethicsGuardrail)}</p>
            </div>
            <div class="kpi-grid">
              <div class="kpi"><div><div class="kpi-label">Distinct Testers</div><div class="kpi-value">\${testerEntries.length}</div><div class="kpi-note">Equal weight per tester</div></div></div>
              <div class="kpi good"><div><div class="kpi-label">Train / Validation Split</div><div class="kpi-value">\${v.trainCount ?? 0} / \${v.validationCount ?? 0}</div><div class="kpi-note">\${v.hasEnoughDataForSplit ? 'Independent holdout active' : 'Activates at 5+ sessions'}</div></div></div>
              <div class="kpi lime"><div><div class="kpi-label">Validation Accuracy</div><div class="kpi-value">\${v.validationAgreementWithHuman != null ? Math.round(v.validationAgreementWithHuman * 100) + '%' : '—'}</div><div class="kpi-note">Unseen human sessions</div></div></div>
              <div class="kpi \${v.automationAgreementWithHuman != null && v.automationAgreementWithHuman < 0.55 ? 'bad' : 'watch'}"><div><div class="kpi-label">AI vs Human Match</div><div class="kpi-value">\${v.automationAgreementWithHuman != null ? Math.round(v.automationAgreementWithHuman * 100) + '%' : '—'}</div><div class="kpi-note">Blind A/B agreement</div></div></div>
            </div>
            <div class="card">
              <h2>Discrepancy Investigations &amp; Unreliable Metrics</h2>
              \${discCards || '<p class="kv">No recurring human-vs-AI contradictions detected yet. Any persistent mismatches will automatically open an investigation here rather than dismissing human feedback.</p>'}
              \${unreliableRows ? \`<table style="margin-top:10px;"><thead><tr><th>Flagged Proxy Metric</th><th>Contradictions</th><th>Observation</th><th>Recommendation</th></tr></thead><tbody>\${unreliableRows}</tbody></table>\` : ''}
            </div>
            <div class="card">
              <h2>Individual Testers vs. Broader Collective</h2>
              \${testerRows ? \`<table><thead><tr><th>Tester</th><th>Sessions</th><th>Avg Enjoy</th><th>Avg Fair</th><th>Individual Profile Summary</th></tr></thead><tbody>\${testerRows}</tbody></table>\` : '<p class="kv">No human testers recorded yet. Complete a Blind A/B session in the Studio tab.</p>'}
              \${areaRows ? \`<h3 style="margin-top:16px;font-size:13px;color:var(--cyan);">Learned Experiment Area Affinity (Guides Future Research)</h3><table><thead><tr><th>Area</th><th>Affinity</th><th>Signal</th></tr></thead><tbody>\${areaRows}</tbody></table>\` : ''}
            </div>
            <details class="drawer">
              <summary>Inspect &amp; Edit Beliefs &amp; Dimension Weights (\${(st.beliefs || []).length} beliefs)</summary>
              <div class="drawer-body">
                \${beliefCards}
                <form onsubmit="saveHumanModelEdit(event)" style="margin-top:12px;">
                  <div class="grid">\${weightRows}</div>
                  <label style="margin-top:10px;">Add New Design Belief (optional)</label>
                  <div class="grid">
                    <input name="newBelief" placeholder="e.g. Snappier post-special recovery makes OVERHEAT feel fair without making it easy." />
                    <select name="beliefScope">
                      <option value="individual">Individual Taste</option>
                      <option value="collective">Broader Design Principle</option>
                    </select>
                  </div>
                  <label>Reason for Edit (recorded in snapshot history)</label>
                  <input name="reason" placeholder="Why are you adjusting weights or beliefs?" value="Manual calibration edit" />
                  <button type="submit">Save Editable Model (Creates Reversible Snapshot)</button>
                </form>
              </div>
            </details>
            <details class="drawer">
              <summary>Version History &amp; Reversible Snapshots (\${snapshots.length})</summary>
              <div class="drawer-body">
                \${snapRows ? \`<table><thead><tr><th>Version</th><th>Actor</th><th>Reason</th><th>Time</th><th>Action</th></tr></thead><tbody>\${snapRows}</tbody></table>\` : '<p class="kv">No snapshots yet — complete a playtest or save an edit to create the first snapshot.</p>'}
              </div>
            </details>
          \`;
          return;
        }

        if (selectedId === '__blind_ab_studio__') {
          const nonBaselineExps = experiments.filter((e) => !e.isBaseline);
          const expOpts = nonBaselineExps.map((e) => \`<option value="\${esc(e.id)}" \${preselectedPlaytestExpId === e.id ? 'selected' : ''}>\${esc(e.hypothesis?.title || e.id)} (\${esc(e.id)})</option>\`).join('');
          let bodyHtml = '';
          if (lastRevealResult) {
            const s = lastRevealResult.session;
            const matchBadge = s.agreedWithAutomation === true
              ? '<span class="badge promoted_candidate">✓ Matched Automated Prediction</span>'
              : (s.agreedWithAutomation === false ? '<span class="badge failed">⚡ Contradicted Automation (Logged for Calibration)</span>' : '<span class="badge evaluated">No Prior Automated Prediction</span>');
            const applyPrompt = s.unblindedChoice === 'experiment'
              ? buildApplyPrompt(s.experimentTitle, s.parameterOverrides, s.experimentId)
              : '';
            bodyHtml += \`
              <div class="verdict \${s.agreedWithAutomation === false ? 'watch' : 'good'}">
                <div>
                  <div class="exp-id">Blind Reveal &middot; \${esc(s.id)} &middot; Split: \${esc(s.split.toUpperCase())}</div>
                  <div class="verdict-title">You chose \${esc(s.unblindedChoice.toUpperCase())} (Build \${esc(s.blindChoice)}) — \${esc(s.experimentTitle)}</div>
                  <p class="verdict-sub">Build A was <strong>\${esc(s.mapping.slotA.toUpperCase())}</strong> &middot; Build B was <strong>\${esc(s.mapping.slotB.toUpperCase())}</strong> &middot; Automated prediction: <strong>\${esc(s.automatedPrediction?.predictedPreference || 'unknown')}</strong></p>
                </div>
                \${matchBadge}
              </div>
              \${applyPrompt ? \`
                <div class="card" style="border-color:rgba(52,211,153,0.4);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px;">
                    <h2 style="margin:0;">Ready to Apply to OVERHEAT? (Manual Safe Handoff)</h2>
                    <button style="margin-top:0;background:linear-gradient(135deg,#10b981,#34d399);color:#090a0e;" onclick="copyApplyPrompt('\${esc(s.experimentTitle)}', '\${esc(JSON.stringify(s.parameterOverrides || {}))}', '\${esc(s.experimentId)}', this)">📋 Copy Apply Prompt</button>
                  </div>
                  <pre style="margin:0;padding:10px 12px;background:#0d1019;border:1px solid var(--border);border-radius:8px;font-size:11.5px;white-space:pre-wrap;color:#d7dce8;">\${esc(applyPrompt)}</pre>
                </div>
              \` : ''}
            \`;
          }

          if (activeBlindSession) {
            bodyHtml += \`
              <div class="card" style="border-color:rgba(245,183,49,0.5);">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
                  <h2 style="margin:0;">Step 1 — Play Both Builds Blindly (Order Randomised)</h2>
                  <button style="margin-top:0;padding:5px 10px;font-size:11.5px;background:var(--surface-2);color:var(--muted);border:1px solid var(--border-strong);" onclick="cancelBlindSession()">✕ Cancel / Pick Another</button>
                </div>
                <p class="kv" style="margin-top:8px;">Identities of Build A and Build B are hidden until you submit your verdict so expectations cannot bias your feel.</p>
                <div style="display:flex;gap:12px;flex-wrap:wrap;margin:12px 0;">
                  <button style="margin-top:0;" onclick="launchBlindSlot('\${esc(activeBlindSession.id)}', 'A', this)">▶ Play Build A</button>
                  <button style="margin-top:0;background:linear-gradient(135deg,#38bdf8,#6366f1);color:#fff;" onclick="launchBlindSlot('\${esc(activeBlindSession.id)}', 'B', this)">▶ Play Build B</button>
                </div>
              </div>
              <div class="card">
                <h2>Step 2 — Quick Blind Verdict (Lightweight, ~20 seconds)</h2>
                <form onsubmit="submitBlindFeedback(event, '\${esc(activeBlindSession.id)}')">
                  <label>Which build was more genuinely enjoyable to play?</label>
                  <select name="blindChoice" required>
                    <option value="A">Build A felt better</option>
                    <option value="B">Build B felt better</option>
                    <option value="tie">Tie / Couldn't tell them apart</option>
                  </select>
                  <div class="grid" style="margin-top:10px;">
                    <div><label>Overall Enjoyment (1-5)</label><select name="enjoyment"><option value="5">5 - Loved it</option><option value="4" selected>4 - Enjoyable</option><option value="3">3 - Okay</option><option value="2">2 - Weak</option><option value="1">1 - Not fun</option></select></div>
                    <div><label>Challenge (1-5)</label><select name="challenge"><option value="5">5</option><option value="4" selected>4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></div>
                    <div><label>Fairness (1-5)</label><select name="fairness"><option value="5">5</option><option value="4" selected>4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></div>
                    <div><label>Satisfaction / Feel (1-5)</label><select name="satisfaction"><option value="5">5</option><option value="4" selected>4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></div>
                    <div><label>Pacing (1-5)</label><select name="pacing"><option value="5">5</option><option value="4" selected>4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></div>
                    <div><label>Replayability (1-5)</label><select name="replayability"><option value="5">5</option><option value="4" selected>4</option><option value="3">3</option><option value="2">2</option><option value="1">1</option></select></div>
                  </div>
                  <div class="grid" style="margin-top:8px;">
                    <div><label>✨ What felt better? (optional)</label><input name="enjoyableMoment" placeholder="e.g. Stronger hitstop/impact made kills feel super punchy" /></div>
                    <div><label>⚠ Did anything make bullets harder to read or feel frustrating? (optional)</label><input name="frustratingMoment" placeholder="e.g. Heavy shake obscured red bullets during dense volleys" /></div>
                  </div>
                  <label>Free-Text Explanation (optional)</label>
                  <textarea name="freeText" rows="2" placeholder="Which build felt better overall, what felt better about it, and did you notice any readability trade-offs?"></textarea>
                  \${activeBlindSession.telemetryOptIn ? \`
                    <div class="grid" style="margin-top:8px;">
                      <div><label>Optional Build A Score / Hits</label><input name="telAScore" type="number" placeholder="Score (optional)" /></div>
                      <div><label>Optional Build B Score / Hits</label><input name="telBScore" type="number" placeholder="Score (optional)" /></div>
                    </div>
                  \` : ''}
                  <button type="submit">Submit Verdict &amp; Reveal Builds</button>
                </form>
              </div>
            \`;
          } else {
            bodyHtml += \`
              <div class="card">
                <h2>Start a New Blind A/B Playtest</h2>
                <p class="kv">Pick an experiment to compare blindly against baseline in randomised A/B order. You can test as yourself or invite another playtester so Fun Engine distinguishes individual taste from broader player preferences.</p>
                \${nonBaselineExps.length === 0
                  ? '<p class="kv">No experimental builds yet — run <code>npm run research</code> first to generate isolated candidate builds.</p>'
                  : \`
                    <form onsubmit="startBlindSession(event)">
                      <label>Experiment to Compare Blindly Against Baseline</label>
                      <select name="experimentId">\${expOpts}</select>
                      <div class="grid" style="margin-top:8px;">
                        <div><label>Tester Name</label><input name="testerName" value="Project Owner" placeholder="e.g. Alex" /></div>
                        <div><label>Tester Role</label><select name="testerRole"><option value="owner">Owner</option><option value="playtester">External Playtester</option><option value="designer">Game Designer</option></select></div>
                      </div>
                      <label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;">
                        <input type="checkbox" name="telemetryOptIn" style="width:auto;" />
                        <span>Opt in to optional human gameplay telemetry fields for this session</span>
                      </label>
                      <button type="submit">🎲 Start Randomised Blind A/B Session</button>
                    </form>
                  \`}
              </div>
            \`;
          }

          main.innerHTML = \`
            <div class="verdict good">
              <div>
                <div class="exp-id">Phase 5 &middot; Human Playtesting &amp; Preference Learning</div>
                <div class="verdict-title">Blind A/B Playtest Studio</div>
                <p class="verdict-sub">Lightweight blind comparisons that calibrate Fun Engine around voluntary enjoyment, fairness, satisfaction, and player agency.</p>
              </div>
              <button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="selectExp('__human_pref_model__')">🧠 Inspect Preference Model (v\${st.version})</button>
            </div>
            \${bodyHtml}
          \`;
          return;
        }

        const sess = (humanData.sessions || []).find((s) => s.id === selectedId);
        if (sess) {
          const momentsHtml = (sess.moments || []).map((m) => \`<li><strong>[\${esc(m.kind.toUpperCase())}]</strong> \${esc(m.note)}</li>\`).join('');
          main.innerHTML = \`
            <div class="verdict \${sess.agreedWithAutomation === false ? 'watch' : 'good'}">
              <div>
                <div class="exp-id">Completed Blind A/B Session &middot; \${esc(sess.testerName)} (\${esc(sess.testerRole)}) &middot; Split: \${esc(sess.split)}</div>
                <div class="verdict-title">Chose \${esc((sess.unblindedChoice || '').toUpperCase())} — \${esc(sess.experimentTitle)}</div>
                <p class="verdict-sub">Build A = \${esc(sess.mapping?.slotA)} &middot; Build B = \${esc(sess.mapping?.slotB)} &middot; Automated prediction = \${esc(sess.automatedPrediction?.predictedPreference || 'unknown')}</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <span class="badge \${sess.agreedWithAutomation === false ? 'failed' : 'promoted_candidate'}">\${sess.agreedWithAutomation === true ? 'Matched AI' : (sess.agreedWithAutomation === false ? 'Contradicted AI' : 'Unpredicted')}</span>
                <button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="selectExp('__blind_ab_studio__')">← Back to Blind A/B Studio</button>
              </div>
            </div>
            <div class="card">
              <h2>Structured Ratings</h2>
              <div class="kpi-grid">
                <div class="kpi good"><div><div class="kpi-label">Enjoyment</div><div class="kpi-value">\${sess.ratings?.enjoyment ?? '-'}/5</div></div></div>
                <div class="kpi"><div><div class="kpi-label">Challenge</div><div class="kpi-value">\${sess.ratings?.challenge ?? '-'}/5</div></div></div>
                <div class="kpi"><div><div class="kpi-label">Fairness</div><div class="kpi-value">\${sess.ratings?.fairness ?? '-'}/5</div></div></div>
                <div class="kpi"><div><div class="kpi-label">Satisfaction</div><div class="kpi-value">\${sess.ratings?.satisfaction ?? '-'}/5</div></div></div>
                <div class="kpi"><div><div class="kpi-label">Pacing</div><div class="kpi-value">\${sess.ratings?.pacing ?? '-'}/5</div></div></div>
                <div class="kpi"><div><div class="kpi-label">Replayability</div><div class="kpi-value">\${sess.ratings?.replayability ?? '-'}/5</div></div></div>
              </div>
              \${sess.freeText ? \`<p class="kv"><strong>Notes:</strong> \${esc(sess.freeText)}</p>\` : ''}
              \${momentsHtml ? \`<h3 style="font-size:13px;color:var(--cyan);">Reported Moments</h3><ul class="dim-list">\${momentsHtml}</ul>\` : ''}
            </div>
            \${sess.unblindedChoice === 'experiment' ? \`
              <div class="card" style="border-color:rgba(52,211,153,0.4);">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px;">
                  <h2 style="margin:0;">Apply This Winning Variant to OVERHEAT</h2>
                  <button style="margin-top:0;background:linear-gradient(135deg,#10b981,#34d399);color:#090a0e;" onclick="copyApplyPrompt('\${esc(sess.experimentTitle)}', '\${esc(JSON.stringify(sess.parameterOverrides || {}))}', '\${esc(sess.experimentId)}', this)">📋 Copy Apply Prompt</button>
                </div>
                <pre style="margin:0;padding:10px 12px;background:#0d1019;border:1px solid var(--border);border-radius:8px;font-size:11.5px;white-space:pre-wrap;color:#d7dce8;">\${esc(buildApplyPrompt(sess.experimentTitle, sess.parameterOverrides, sess.experimentId))}</pre>
              </div>
            \` : ''}
          \`;
          return;
        }
      }
      if (activeTab === 'research' && labSubView === 'discovery') {
        const mem = discoveryData.memory || {};
        if (selectedId === '__research_memory__') {
          const variants = (mem.variantPortfolio || []).map((v) => {
            const expRec = experiments.find((e) => e.id === v.experimentId);
            const isApplied = expRec?.status === 'promoted_candidate';
            return \`
            <div class="dim-card \${v.holdoutConfirmed ? 'strong' : 'mixed'}" style="\${isApplied ? 'opacity:0.72;border-color:rgba(52,211,153,0.45);' : ''}">
              <div class="dim-head">
                <div>
                  <div class="exp-id">\${esc(v.niche)} &middot; \${esc(v.category)}</div>
                  <div class="dim-title" style="margin-top:3px;">\${esc(v.title)}</div>
                </div>
                <span class="badge \${isApplied || v.holdoutConfirmed ? 'promoted_candidate' : 'awaiting_human_review'}">\${isApplied ? '✓ Applied to Game' : (v.holdoutConfirmed ? '✓ Holdout Confirmed' : 'Playtest Candidate')}</span>
              </div>
              <p class="kv" style="margin:0;">\${esc(v.whyDistinct)}</p>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
                <button style="margin-top:0;" onclick="launchPlayable('\${esc(v.experimentId)}', this)">▶ Play Variant</button>
                <button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="openBlindPlaytestFor('\${esc(v.experimentId)}')">🎲 Blind A/B Test</button>
                <button style="margin-top:0;background:var(--surface-2);color:var(--green);border:1px solid rgba(52,211,153,0.38);" onclick="copyApplyPrompt('\${esc(v.title)}', '\${esc(JSON.stringify(v.parameterOverrides || {}))}', '\${esc(v.experimentId)}', this)">📋 Copy Apply Prompt</button>
                <button style="margin-top:0;background:rgba(245,183,49,0.14);color:var(--accent);border:1px solid rgba(245,183,49,0.4);" onclick="exportExperimentBuild('\${esc(v.experimentId)}', this)">📦 Export Copy &amp; Patch</button>
                <button style="margin-top:0;background:\${isApplied ? 'var(--surface-2)' : 'rgba(52,211,153,0.16)'};color:\${isApplied ? 'var(--muted)' : 'var(--green)'};border:1px solid \${isApplied ? 'var(--border-strong)' : 'rgba(52,211,153,0.45)'};" onclick="toggleApplied('\${esc(v.experimentId)}', \${isApplied ? 'false' : 'true'})">\${isApplied ? '↺ Unmark Applied' : '✓ Mark as Applied'}</button>
              </div>
            </div>
          \`;
          }).join('');
          const interRows = (mem.mechanicInteractions || []).map((m) => \`
            <tr>
              <td><span class="badge \${m.outcome === 'synergistic' ? 'promoted_candidate' : (m.outcome === 'antagonistic' ? 'failed' : 'evaluated')}">\${esc(m.outcome.toUpperCase())}</span></td>
              <td><strong>\${esc(m.parentATitle)}</strong> + <strong>\${esc(m.parentBTitle)}</strong></td>
              <td>\${esc(m.explanation)}</td>
            </tr>
          \`).join('');
          main.innerHTML = \`
            <div class="verdict good">
              <div>
                <div class="exp-id">Phase 6 &middot; Persistent Cross-Game Research Memory &middot; v\${mem.version ?? 1}</div>
                <div class="verdict-title">Open-Ended Discovery Portfolio &amp; Collective Findings</div>
                <p class="verdict-sub">Run <code>npm run discover</code> (Exploration) or <code>npm run discover -- --mode refinement</code> to expand this portfolio.</p>
              </div>
              <span class="badge promoted_candidate">\${(mem.variantPortfolio || []).length} Distinct Variants</span>
            </div>
            <div class="kpi-grid">
              <div class="kpi good"><div><div class="kpi-label">Successful</div><div class="kpi-value">\${(mem.successfulExperiments || []).length}</div><div class="kpi-note">Promising discoveries</div></div></div>
              <div class="kpi watch"><div><div class="kpi-label">Failed / Revisitable</div><div class="kpi-value">\${(mem.failedExperiments || []).length}</div><div class="kpi-note">Retained for revisit</div></div></div>
              <div class="kpi"><div><div class="kpi-label">Interactions</div><div class="kpi-value">\${(mem.mechanicInteractions || []).length}</div><div class="kpi-note">Synergy vs Antagonism</div></div></div>
              <div class="kpi lime"><div><div class="kpi-label">Open Questions</div><div class="kpi-value">\${(mem.openResearchQuestions || []).length}</div><div class="kpi-note">Unexplored directions</div></div></div>
            </div>
            <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin:14px 0 10px;">Distinct Playable Variant Portfolio</h2>
            \${variants ? \`<div class="dim-grid">\${variants}</div>\` : '<div class="card"><p class="kv" style="margin:0;">No distinct discovery variants yet — run <code>npm run discover</code> to explore novel modes, enemy behaviors, and mechanic combinations.</p></div>'}
            <details class="drawer" style="margin-top:14px;">
              <summary>Mechanic Interactions (\${(mem.mechanicInteractions || []).length})</summary>
              <div class="drawer-body">\${interRows ? \`<table><thead><tr><th>Outcome</th><th>Combination</th><th>Evidence</th></tr></thead><tbody>\${interRows}</tbody></table>\` : '<p class="kv">No multi-mechanic combinations tested yet.</p>'}</div>
            </details>
            <details class="drawer">
              <summary>Evidence-Backed Principles &amp; Contradictions (\${(mem.evidenceBackedPrinciples || []).length} principles / \${(mem.contradictoryFindings || []).length} contradictions)</summary>
              <div class="drawer-body">
                <ul class="dim-list">\${(mem.evidenceBackedPrinciples || []).map((p) => \`<li>\${esc(p.statement)}</li>\`).join('')}</ul>
                \${(mem.contradictoryFindings || []).length > 0 ? \`<h3 style="font-size:12px;color:var(--orange);margin-top:12px;">Contradictory Findings</h3><ul class="dim-list">\${mem.contradictoryFindings.map((c) => \`<li><strong>\${esc(c.subject)}:</strong> \${esc(c.findingA)} vs. \${esc(c.findingB)}</li>\`).join('')}</ul>\` : ''}
              </div>
            </details>
          \`;
          return;
        }
        const rep = (discoveryData.reports || []).find((r) => r.id === selectedId);
        if (rep) {
          main.innerHTML = \`
            <div class="verdict good">
              <div>
                <div class="exp-id">Periodic Research Report &middot; \${esc(rep.mode.toUpperCase())} &middot; \${esc(rep.sessionId)}</div>
                <div class="verdict-title">What Fun Engine Discovered</div>
                <p class="verdict-sub">\${esc(rep.summary)}</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <span class="badge promoted_candidate">\${esc(rep.status.toUpperCase())}</span>
                <button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="selectExp('__research_memory__')">← Back to Variant Portfolio</button>
              </div>
            </div>
            <div class="card">
              <h2>Key Discoveries</h2>
              <ul class="dim-list">\${(rep.discoveries || []).map((d) => \`<li>\${esc(d)}</li>\`).join('')}</ul>
            </div>
            <div class="card">
              <h2>Uncertainties, Contradictions &amp; Next Steps</h2>
              <ul class="dim-list">\${(rep.uncertaintiesAndContradictions || []).map((u) => \`<li>\${esc(u)}</li>\`).join('')}</ul>
              \${(rep.nextExperimentsToInvestigate || []).length > 0 ? \`<h3 style="font-size:12px;color:var(--cyan);margin-top:12px;">Recommended Next Experiments</h3><ul class="dim-list">\${rep.nextExperimentsToInvestigate.map((n) => \`<li>\${esc(n)}</li>\`).join('')}</ul>\` : ''}
            </div>
          \`;
          return;
        }
      }
      if (activeTab === 'research' && labSubView === 'batches') {
        const batch = batches.find((x) => x.id === selectedId);
        if (!batch) {
          main.innerHTML = '<p class="empty">Select a research batch on the left (or run <code>npm run research</code>).</p>';
          return;
        }
        const candCards = (batch.promisingCandidates || []).map((c) => {
          const expRec = experiments.find((e) => e.id === c.experimentId);
          const isApplied = expRec?.status === 'promoted_candidate';
          return \`
          <div class="dim-card strong" style="\${isApplied ? 'opacity:0.72;border-color:rgba(52,211,153,0.45);' : ''}">
            <div class="dim-head">
              <div>
                <div class="exp-id">\${esc(c.area.replace(/_/g, ' '))} &middot; <code>\${esc(JSON.stringify(c.parameterOverrides))}</code></div>
                <div class="dim-title" style="margin-top:3px;">\${esc(c.title)}</div>
              </div>
              <span class="badge \${isApplied || c.holdoutVerified ? 'promoted_candidate' : 'awaiting_human_review'}">\${isApplied ? '✓ Applied to Game' : (c.holdoutVerified ? '✓ Holdout Confirmed' : (c.area === 'audiovisual_feedback' ? 'Human Feel Check' : 'Holdout Inconclusive (Playtest)'))}</span>
            </div>
            <p class="kv" style="margin:0;">\${esc(c.explanation)}</p>
            <div>
              <div class="dim-subhead" style="color:var(--orange);">Trade-Offs & Uncertainties</div>
              <ul class="dim-list">\${(c.tradeOffs || []).map((t) => \`<li>\${esc(t)}</li>\`).join('')}</ul>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
              <button style="margin-top:0;" onclick="launchPlayable('\${esc(c.experimentId)}', this)">▶ Play Isolated Experiment</button>
              <button style="margin-top:0;background:rgba(52,211,153,0.14);color:var(--green);border:1px solid rgba(52,211,153,0.38);" onclick="openBlindPlaytestFor('\${esc(c.experimentId)}')">🎲 Blind A/B Test</button>
              <button style="margin-top:0;background:var(--surface-2);color:var(--text);border:1px solid var(--border-strong);" onclick="launchPlayable('\${esc(batch.baselineExperimentId)}', this)">▶ Play Baseline (Compare)</button>
              <button style="margin-top:0;background:rgba(56,189,248,0.14);color:var(--cyan);border:1px solid rgba(56,189,248,0.35);" onclick="verifyCandidate('\${esc(c.experimentId)}', this)">🤖 Live AI Playtest &amp; Critique</button>
              <button style="margin-top:0;background:rgba(167,139,250,0.15);color:#c4b5fd;border:1px solid rgba(167,139,250,0.38);" onclick="convenePanel('\${esc(c.experimentId)}', this)">🎓 4-Specialist Panel</button>
              <button style="margin-top:0;background:rgba(248,113,113,0.14);color:#fca5a5;border:1px solid rgba(248,113,113,0.35);" onclick="recordDisagreement('\${esc(c.experimentId)}')">⚡ Disagree / Calibrate</button>
              <button style="margin-top:0;background:var(--surface-2);color:var(--green);border:1px solid rgba(52,211,153,0.38);" onclick="copyApplyPrompt('\${esc(c.title)}', '\${esc(JSON.stringify(c.parameterOverrides || {}))}', '\${esc(c.experimentId)}', this)">📋 Copy Apply Prompt</button>
              <button style="margin-top:0;background:rgba(245,183,49,0.14);color:var(--accent);border:1px solid rgba(245,183,49,0.4);" onclick="exportExperimentBuild('\${esc(c.experimentId)}', this)">📦 Export Copy &amp; Patch</button>
              <button style="margin-top:0;background:\${isApplied ? 'var(--surface-2)' : 'linear-gradient(135deg,#10b981,#34d399)'};color:\${isApplied ? 'var(--muted)' : '#090a0e'};border:1px solid \${isApplied ? 'var(--border-strong)' : 'transparent'};" onclick="toggleApplied('\${esc(c.experimentId)}', \${isApplied ? 'false' : 'true'})">\${isApplied ? '↺ Unmark Applied' : '✓ Mark as Applied'}</button>
            </div>
          </div>
        \`;
        }).join('') || '<p class="subtitle">No experiments passed blind + holdout screening in this batch.</p>';

        const iterRows = (batch.iterations || []).map((it) => {
          const decBadge = it.decision === 'further_investigate'
            ? 'promoted_candidate'
            : it.decision === 'refine'
              ? 'evaluated'
              : 'rejected';
          return \`
            <tr>
              <td>#\${it.iteration}</td>
              <td><strong>\${esc(it.hypothesis.title)}</strong><br/><span style="font-size:11px;color:#8a93a6;"><code>\${esc(JSON.stringify(it.parameterOverrides))}</code> &middot; \${esc(it.hypothesis.area.replace(/_/g, ' '))}</span></td>
              <td><span class="badge \${it.blindVerdict.unblindedPreference === 'experiment' ? 'promoted_candidate' : it.blindVerdict.unblindedPreference === 'baseline' ? 'rejected' : 'evaluated'}">\${esc(it.blindVerdict.unblindedPreference)}</span><br/><span style="font-size:10.5px;color:#8a93a6;">blind slot \${esc(it.blindVerdict.experimentWasLabel)}</span></td>
              <td>\${it.holdoutPassed === true ? '<span class="badge promoted_candidate">✓ Pass</span>' : it.holdoutPassed === false ? '<span class="badge rejected">✗ Rejected</span>' : '<span style="color:#8a93a6;">—</span>'}</td>
              <td><span class="badge \${decBadge}">\${esc(it.decision.replace(/_/g, ' '))}</span></td>
              <td style="font-size:12px;color:#c9d1e0;">\${esc(it.decisionReason)}</td>
            </tr>
          \`;
        }).join('');

        main.innerHTML = \`
          <div class="verdict \${batch.promisingCandidates.length > 0 ? 'good' : 'watch'}">
            <div>
              <div class="exp-id">Autonomous Research Batch &middot; \${esc((batch.gameId || '').toUpperCase())} &middot; <span style="opacity:0.65;">\${esc(batch.id)}</span></div>
              <div class="verdict-title">\${batch.promisingCandidates.length} Promising & Distinct Candidate\${batch.promisingCandidates.length === 1 ? '' : 's'} Ready for Human Playtesting</div>
              <p class="verdict-sub">\${esc(batch.safetyNotice)}</p>
            </div>
            <span class="badge promoted_candidate">PRODUCTION PROTECTED</span>
          </div>

          <div class="kpi-grid">
            <div class="kpi good">
              <div><div class="kpi-label">Promising Candidates</div><div class="kpi-value">\${batch.promisingCandidates.length}</div><div class="kpi-note">Distinct areas shortlisted</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.ribbon}</div><span class="kpi-pill green">PLAYABLE</span></div>
            </div>
            <div class="kpi watch">
              <div><div class="kpi-label">Rejected / Abandoned</div><div class="kpi-value">\${batch.rejectedCount}</div><div class="kpi-note">Including holdout rejections</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.shield}</div><span class="kpi-pill amber">HISTORY KEPT</span></div>
            </div>
            <div class="kpi">
              <div><div class="kpi-label">Simulated Runs</div><div class="kpi-value">\${batch.usage.totalRunsExecuted}</div><div class="kpi-note">\${batch.usage.iterationsCompleted} iterations in \${(batch.usage.elapsedMs / 1000).toFixed(1)}s</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.bolt}</div><span class="kpi-pill">FAST SCREEN</span></div>
            </div>
            <div class="kpi lime">
              <div><div class="kpi-label">API Spend</div><div class="kpi-value">$\${batch.usage.estimatedCostUsd.toFixed(3)}</div><div class="kpi-note">\${batch.usage.llmCallsMade} / \${batch.limits.maxLLMCalls} LLM calls</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.dice}</div><span class="kpi-pill green">\${esc(batch.usage.stoppedReason.replace(/_/g, ' '))}</span></div>
            </div>
          </div>

          \${renderBatchFunnelBar(batch)}

          <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin:14px 0 10px;">Promising Candidates for Human Playtesting</h2>
          <div class="dim-grid">\${candCards}</div>

          <details class="drawer">
            <summary>All \${batch.iterations.length} Single-Variable Research Iterations (Blind Evaluated)</summary>
            <div class="drawer-body">
              <table>
                <thead><tr><th>#</th><th>Hypothesis &amp; Variable</th><th>Blind Critic</th><th>Holdout</th><th>Decision</th><th>Reasoning</th></tr></thead>
                <tbody>\${iterRows}</tbody>
              </table>
            </div>
          </details>
        \`;
        return;
      }
      if (activeTab === 'evaluations') {
        if (selectedId === '__critic_calibration__' && calibrationData) {
          const pm = calibrationData.preferenceModel;
          const acc = calibrationData.accuracyReport;
          const lessons = calibrationData.lessons || [];
          const weightRows = Object.entries(pm.weights || {}).map(([k, v]) => \`
            <tr>
              <td><code>\${esc(k)}</code></td>
              <td><strong>\${Number(v).toFixed(2)}x</strong> \${barHtml((Number(v) / 2.2) * 100, '#38bdf8')}</td>
              <td style="font-size:12px;color:#8a93a6;">Bounded [0.35x – 2.20x] to prevent sycophancy</td>
            </tr>
          \`).join('');
          const rcRows = Object.entries(acc.rootCauseCounts || {}).map(([k, v]) => \`<span class="pill">\${esc(k.replace(/_/g, ' '))}: <strong>\${v}</strong></span>\`).join('');
          const lessonCards = lessons.slice().reverse().map((l) => \`
            <div class="dim-card mixed">
              <div class="dim-head">
                <div class="dim-title">\${esc(l.title)}</div>
                <span class="badge \${l.scope === 'personal_preference' ? 'awaiting_human_review' : 'evaluated'}">\${esc(l.scope.replace(/_/g, ' '))}</span>
              </div>
              <div class="pill-row" style="margin-top:0;">\${(l.rootCauses || []).map((rc) => \`<span class="pill">\${esc(rc.replace(/_/g, ' '))}</span>\`).join('')}</div>
              <p class="kv" style="margin:0;"><span>Revised Assumption:</span> \${esc(l.revisedAssumption)}</p>
              \${l.inconsistencyNote ? \`<p class="warn" style="margin:0;">▲ Independent Challenge: \${esc(l.inconsistencyNote)}</p>\` : ''}
            </div>
          \`).join('') || '<p class="subtitle">No human disagreements recorded yet. Click "⚡ Disagree / Calibrate" on any candidate in the Lab tab (or run <code>npm run cli -- disagree &lt;expId&gt; --prefer baseline --why "..."</code>) to start calibrating the critic with real human feedback.</p>';

          main.innerHTML = \`
            <div class="verdict \${pm.totalHumanJudgments > 0 ? 'good' : 'watch'}">
              <div>
                <div class="exp-id">Phase 4.5 &middot; Critic Calibration &middot; Preference Model v\${pm.version}</div>
                <div class="verdict-title">Human Disagreement Memory &amp; Predictive Calibration</div>
                <p class="verdict-sub">\${esc(pm.representativenessCaveat)}</p>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
                <span class="badge evaluated">\${pm.totalHumanJudgments} REAL JUDGMENT(S)</span>
                \${(panels[0] || evaluations[0]) ? \`<button style="margin-top:0;background:var(--surface-2);color:var(--cyan);border:1px solid rgba(56,189,248,0.4);" onclick="selectExp('\${esc((panels[0] || evaluations[0]).id)}')">← Latest Review</button>\` : ''}
              </div>
            </div>

            <div class="kpi-grid">
              <div class="kpi">
                <div><div class="kpi-label">Real Judgments</div><div class="kpi-value">\${pm.totalHumanJudgments}</div><div class="kpi-note">\${pm.totalDisagreements} disagreements logged</div></div>
                <div class="kpi-right"><div class="kpi-icon">\${SVG.ribbon}</div><span class="kpi-pill">ZERO FABRICATED</span></div>
              </div>
              <div class="kpi \${acc.calibratedAccuracy !== null && acc.calibratedAccuracy >= (acc.uncalibratedAccuracy ?? 0) ? 'good' : 'watch'}">
                <div><div class="kpi-label">Calibrated Accuracy</div><div class="kpi-value">\${acc.calibratedAccuracy !== null ? Math.round(acc.calibratedAccuracy * 100) + '%' : '—'}</div><div class="kpi-note">Unseen walk-forward cases (\${acc.evaluableUnseenCases})</div></div>
                <div class="kpi-right"><div class="kpi-icon">\${SVG.bolt}</div><span class="kpi-pill">vs \${acc.uncalibratedAccuracy !== null ? Math.round(acc.uncalibratedAccuracy * 100) + '%' : '—'} base</span></div>
              </div>
              <div class="kpi lime">
                <div><div class="kpi-label">Lessons Learned</div><div class="kpi-value">\${lessons.length}</div><div class="kpi-note">Retrieved before future critiques</div></div>
                <div class="kpi-right"><div class="kpi-icon">\${SVG.shield}</div><span class="kpi-pill green">PERSISTENT</span></div>
              </div>
              <div class="kpi watch">
                <div><div class="kpi-label">Reviewers</div><div class="kpi-value">\${(pm.distinctReviewers || []).length}</div><div class="kpi-note">\${esc((pm.distinctReviewers || []).join(', ') || 'none yet')}</div></div>
                <div class="kpi-right"><div class="kpi-icon">\${SVG.dice}</div><span class="kpi-pill amber">TASTE VS GENERAL</span></div>
              </div>
            </div>

            <div class="card">
              <h2>Evolving Preference Model Weights</h2>
              <table>
                <thead><tr><th>Evaluation Criterion</th><th>Current Weight</th><th>Guardrail</th></tr></thead>
                <tbody>\${weightRows}</tbody>
              </table>
            </div>

            <div class="card">
              <h2>Root-Cause Disagreement Breakdown (7 Categories)</h2>
              <div class="pill-row">\${rcRows}</div>
              <p class="kv" style="margin-top:10px;"><span>Walk-Forward Accuracy Note:</span> \${esc(acc.honestCaveat)}</p>
            </div>

            <h2 style="font-size:13px;text-transform:uppercase;letter-spacing:0.06em;color:var(--muted);margin:14px 0 10px;">Persistent Library of Lessons Learned</h2>
            <div class="dim-grid">\${lessonCards}</div>
          \`;
          return;
        }
        const panel = panels.find((x) => x.id === selectedId);
        if (panel) {
          const specCards = (panel.specialists || []).map((s) => {
            const vBadge = s.verdict === 'provisional_approve'
              ? 'promoted_candidate'
              : s.verdict === 'provisional_reject'
                ? 'rejected'
                : 'awaiting_human_review';
            const cites = (s.citedPrinciples || []).map((c) => \`<span class="pill" title="\${esc(c.citation)}">\${esc(c.title)}</span>\`).join('');
            return \`
              <div class="dim-card \${s.verdict === 'provisional_approve' ? 'strong' : 'mixed'}">
                <div class="dim-head">
                  <div class="dim-title">\${esc(s.roleName)}</div>
                  <div style="display:flex;gap:5px;">
                    <span class="badge \${vBadge}">\${esc(s.verdict.replace(/_/g, ' '))}</span>
                    <span class="badge evaluated">Unc: \${esc(s.uncertainty.level)}</span>
                  </div>
                </div>
                <p class="kv" style="margin:0;">\${esc(s.provisionalEnjoymentAssessment)}</p>
                <div>
                  <div class="dim-subhead" style="color:var(--cyan);">Observed Evidence</div>
                  <ul class="dim-list">\${(s.observedEvidence || []).map((x) => \`<li>\${esc(x)}</li>\`).join('')}</ul>
                </div>
                <div>
                  <div class="dim-subhead" style="color:var(--green);">Strengths &amp; Concerns</div>
                  <ul class="dim-list">
                    \${(s.strengths || []).map((x) => \`<li>✓ \${esc(x)}</li>\`).join('')}
                    \${(s.concerns || []).map((x) => \`<li>▲ \${esc(x)}</li>\`).join('')}
                  </ul>
                </div>
                <div>
                  <div class="dim-subhead" style="color:var(--accent);">RAG Design Principles Cited</div>
                  <div class="pill-row" style="margin-top:2px;">\${cites}</div>
                </div>
              </div>
            \`;
          }).join('');

          main.innerHTML = \`
            <div class="verdict watch">
              <div>
                <div class="exp-id">4-Specialist AI Game Design Panel (RAG) &middot; \${esc((panel.gameId || '').toUpperCase())} &middot; <span style="opacity:0.65;">\${esc(panel.id)}</span></div>
                <div class="verdict-title">\${esc(panel.targetTitle)} — Provisional Assessment</div>
                <p class="verdict-sub">\${esc(panel.provisionalNotice)}</p>
              </div>
              <span class="badge awaiting_human_review">PROVISIONAL</span>
            </div>

            <div class="dim-grid">\${specCards}</div>

            <div class="highlights">
              <div class="hl-card good">
                <div class="hl-head"><h3>✓ Panel Agreements</h3><span>\${SVG.sparklePad}</span></div>
                <ul class="hl-list">\${(panel.agreements || []).map((a) => \`<li><span class="hl-bullet">\${SVG.checkCircle}</span><span>\${esc(a)}</span></li>\`).join('') || '<li><span>No unanimous agreements recorded.</span></li>'}</ul>
              </div>
              <div class="hl-card focus">
                <div class="hl-head"><h3>▲ Tensions &amp; Questions for Human Playtesters</h3><span style="color:var(--orange);">\${SVG.warnTri}</span></div>
                <ul class="hl-list">
                  \${(panel.disagreements || []).map((d) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span><em>Tension:</em> \${esc(d)}</span></li>\`).join('')}
                  \${(panel.humanVerificationQuestions || []).map((q) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span><em>Ask Humans:</em> \${esc(q)}</span></li>\`).join('')}
                </ul>
              </div>
            </div>
          \`;
          return;
        }
        const ev = evaluations.find((x) => x.id === selectedId);
        if (!ev) {
          main.innerHTML = '<p class="empty">Select an evaluation on the left (or run <code>npm run cli -- evaluate</code>).</p>';
          return;
        }
        const strongCount = (ev.dimensions || []).filter((d) => d.signal === 'strong').length;
        const mixedCount = (ev.dimensions || []).filter((d) => d.signal === 'mixed').length;
        const attnCount = (ev.dimensions || []).filter((d) => d.signal === 'needs_attention').length;
        const highUncCount = (ev.dimensions || []).filter((d) => d.uncertainty?.level === 'high').length;

        const dimCards = (ev.dimensions || []).map((d) => {
          const sigBadge = d.signal === 'strong' ? 'promoted_candidate' : d.signal === 'needs_attention' ? 'awaiting_human_review' : 'evaluated';
          const uncBadge = d.uncertainty?.level === 'high' ? 'awaiting_human_review' : 'evaluated';
          const indPills = (d.indicators || []).map((m) => \`<span class="pill">\${esc(m.name)}: <strong>\${esc(m.value)}\${m.unit ? ' ' + esc(m.unit) : ''}</strong></span>\`).join('');
          return \`
            <div class="dim-card \${esc(d.signal)}">
              <div class="dim-head">
                <div class="dim-title">\${esc(d.name)}</div>
                <div style="display:flex;gap:5px;">
                  <span class="badge \${sigBadge}">\${esc(d.signal.replace(/_/g, ' '))}</span>
                  <span class="badge \${uncBadge}">Unc: \${esc(d.uncertainty?.level || 'med')}</span>
                </div>
              </div>
              <div class="pill-row" style="margin-top:0;">\${indPills}</div>
              <div>
                <div class="dim-subhead" style="color:var(--cyan);">Observed Evidence (Factual)</div>
                <ul class="dim-list">\${(d.observedEvidence || []).map((x) => \`<li>\${esc(x)}</li>\`).join('')}</ul>
              </div>
              <div>
                <div class="dim-subhead" style="color:var(--accent);">Subjective Interpretation</div>
                <ul class="dim-list">\${(d.subjectiveInterpretation || []).map((x) => \`<li>\${esc(x)}</li>\`).join('')}</ul>
              </div>
              <div>
                <div class="dim-subhead" style="color:var(--orange);">Uncertainty & Profile Trade-Offs</div>
                <ul class="dim-list">
                  \${(d.uncertainty?.reasons || []).map((x) => \`<li><em>Uncertainty:</em> \${esc(x)}</li>\`).join('')}
                  \${(d.profileTradeOffs || []).map((x) => \`<li><em>Trade-off:</em> \${esc(x)}</li>\`).join('')}
                </ul>
              </div>
            </div>
          \`;
        }).join('');

        const shots = (ev.inspectedArtifacts || [])
          .filter((a) => a.kind === 'screenshot')
          .map((a) => \`<img src="/api/artifact?path=\${encodeURIComponent(a.path)}" title="\${esc(a.description)}" />\`)
          .join('');

        main.innerHTML = \`
          <div class="verdict \${attnCount === 0 ? 'good' : 'watch'}">
            <div>
              <div class="exp-id">Multidimensional Evaluation &middot; \${esc((ev.gameId || '').toUpperCase())} &middot; \${esc(ev.criticProvider)}/\${esc(ev.criticModel)} &middot; <span style="opacity:0.65;">\${esc(ev.id)}</span></div>
              <div class="verdict-title">8 Independent Quality Dimensions (No Single Aggregate Fun Score)</div>
              <p class="verdict-sub">\${esc(ev.executiveSummary)}</p>
            </div>
            <span class="badge \${attnCount === 0 ? 'promoted_candidate' : 'awaiting_human_review'}">\${attnCount === 0 ? '✓ BALANCED' : attnCount + ' FOCUS AREAS'}</span>
          </div>

          <div class="kpi-grid">
            <div class="kpi good">
              <div><div class="kpi-label">Strong Dimensions</div><div class="kpi-value">\${strongCount} / 8</div><div class="kpi-note">Positive proxy & evidence signals</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.ribbon}</div><span class="kpi-pill green">SEPARATE AXES</span></div>
            </div>
            <div class="kpi \${attnCount === 0 ? 'lime' : 'watch'}">
              <div><div class="kpi-label">Focus Areas</div><div class="kpi-value">\${attnCount}</div><div class="kpi-note">Dimensions needing human review</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.shield}</div><span class="kpi-pill \${attnCount === 0 ? 'green' : 'amber'}">\${attnCount === 0 ? 'CLEAR' : 'INSPECT'}</span></div>
            </div>
            <div class="kpi">
              <div><div class="kpi-label">Mixed Signals</div><div class="kpi-value">\${mixedCount}</div><div class="kpi-note">Trade-offs across profiles</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.bolt}</div><span class="kpi-pill">CONTEXTUAL</span></div>
            </div>
            <div class="kpi watch">
              <div><div class="kpi-label">High Uncertainty</div><div class="kpi-value">\${highUncCount}</div><div class="kpi-note">Requires human playtesting</div></div>
              <div class="kpi-right"><div class="kpi-icon">\${SVG.dice}</div><span class="kpi-pill amber">HUMAN CHECK</span></div>
            </div>
          </div>

          \${renderDimensionRadarSvg(ev.dimensions)}

          <div class="dim-grid">\${dimCards}</div>

          <div class="highlights">
            <div class="hl-card good">
              <div class="hl-head"><h3>✓ Cross-Dimension Trade-Offs</h3><span>\${SVG.sparklePad}</span></div>
              <ul class="hl-list">\${(ev.tradeOffs || []).map((t) => \`<li><span class="hl-bullet">\${SVG.checkCircle}</span><span><strong>\${esc(t.dimensionA)} ↔ \${esc(t.dimensionB)}:</strong> \${esc(t.description)}</span></li>\`).join('')}</ul>
            </div>
            <div class="hl-card focus">
              <div class="hl-head"><h3>▲ Recommended Human Checks & Holdout Guard</h3><span style="color:var(--orange);">\${SVG.warnTri}</span></div>
              <ul class="hl-list">
                \${(ev.recommendedHumanChecks || []).map((c) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span>\${esc(c)}</span></li>\`).join('')}
                \${(ev.holdoutCheck?.metricGamingWarnings || []).map((w) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span><em>Holdout Guard:</em> \${esc(w)}</span></li>\`).join('')}
              </ul>
            </div>
          </div>

          \${shots ? \`<div class="card"><h2>Inspected Gameplay Screenshots</h2><div class="shots">\${shots}</div></div>\` : ''}
        \`;
        return;
      }
      if (activeTab === 'populations') {
        const pop = populations.find((p) => p.id === selectedId);
        if (!pop) {
          main.innerHTML = '<p class="empty">Select a population study to inspect behavioral distributions.</p>';
          return;
        }
        const hl = buildPopulationHighlights(pop);
        const curveCard = renderBellCurveSvg(pop.profiles);
        const maxScore = Math.max(1, ...pop.profiles.map((p) => p.score.mean));
        const checksTotal = (pop.differentiationChecks || []).length;
        const checksPassed = (pop.differentiationChecks || []).filter((c) => c.passed).length;
        const skillRatio = hl.exp && hl.beg ? (hl.exp.score.mean / Math.max(1, hl.beg.score.mean)).toFixed(2) + 'x' : 'n/a';
        const expHits = hl.exp ? hl.exp.hitsTaken.mean.toFixed(1) : 'n/a';

        const rows = pop.profiles.map((p) => {
          const ovPct = Math.round(p.overloadRate.mean * 100);
          const ovCol = ovPct >= 70 ? '#f85149' : ovPct >= 40 ? '#d29922' : '#3fb950';
          const rzPct = p.redZoneRatio ? Math.round(p.redZoneRatio.mean * 100) : 0;
          return \`
          <tr>
            <td><strong>\${profileIcon(p.profileId)} \${esc(p.profileName)}</strong><br/><span style="font-size:11px;color:#8a93a6;">\${esc(p.skillTier)} &middot; \${esc(p.personalityId || p.motivation)}</span></td>
            <td><strong>\${Math.round(p.score.mean).toLocaleString()}</strong> \${barHtml((p.score.mean / maxScore) * 100, '#38bdf8')}<br/><span style="font-size:11px;color:#8a93a6;">&plusmn;\${Math.round(p.score.stdDev).toLocaleString()} &middot; med \${Math.round(p.score.median).toLocaleString()}</span></td>
            <td>\${p.survivalSec.mean.toFixed(1)}s</td>
            <td><span style="color:\${p.hitsTaken && p.hitsTaken.mean <= 1.5 ? '#34d399' : p.hitsTaken && p.hitsTaken.mean >= 5 ? '#fb923c' : '#f0f2f8'};font-weight:700;">\${p.hitsTaken ? p.hitsTaken.mean.toFixed(1) : '-'}</span></td>
            <td>\${p.avgPlayerX.mean.toFixed(0)}px</td>
            <td>\${p.spatialCoverage.mean.toFixed(1)}</td>
            <td>\${rzPct}% \${barHtml(rzPct, '#f87171')}</td>
            <td><span style="color:\${ovCol};font-weight:700;">\${ovPct}%</span> \${barHtml(ovPct, ovCol)}</td>
            <td>+\${p.learningFamiliarityDelta.toFixed(3)}</td>
          </tr>
        \`;
        }).join('');
        const statsRows = (pop.statisticalComparisons || []).map((s) => {
          const magClass = s.effectMagnitude === 'large' ? 'promoted_candidate' : s.effectMagnitude === 'medium' ? 'awaiting_human_review' : 'evaluated';
          return \`
          <tr>
            <td>\${esc(s.groupA)} vs \${esc(s.groupB)}</td>
            <td>\${esc(s.metric)}</td>
            <td>\${esc(s.meanA)} vs \${esc(s.meanB)}</td>
            <td><strong>\${esc(s.cohensD)}</strong> <span class="badge \${magClass}">\${esc(s.effectMagnitude)}</span></td>
            <td>\${esc(s.welchT)}</td>
          </tr>
        \`;
        }).join('');
        const checks = (pop.differentiationChecks || []).map((c) => \`
          <div class="kv"><span class="badge \${c.passed ? 'promoted_candidate' : 'rejected'}">\${c.passed ? 'PASS' : 'FAIL'}</span> <strong>\${esc(c.name)}</strong> — \${esc(c.details)}</div>
        \`).join('');
        const popMech = String(pop.parameterOverrides?.mechId || 'vanguard').toUpperCase();
        main.innerHTML = \`
          <div class="verdict \${hl.verdictKind}">
            <div>
              <div class="exp-id">Player Population Study &middot; \${esc((pop.gameId || '').toUpperCase())} &middot; <strong>\${esc(popMech)}</strong> (\${pop.mode === 'browser' ? 'Live Browser' : 'Simulated'}) &middot; <span style="opacity:0.65;">\${esc(pop.id)}</span> <span class="mode-pill">\${SVG.gamepadMini} \${pop.mode === 'browser' ? 'LIVE TEST' : 'SIMULATED'}</span></div>
              <div class="verdict-title">\${esc(hl.verdictTitle)}</div>
              <p class="verdict-sub">\${esc(hl.verdictSub)}</p>
            </div>
            <span class="badge \${hl.verdictKind === 'good' ? 'promoted_candidate' : hl.verdictKind === 'bad' ? 'rejected' : 'awaiting_human_review'}">\${hl.verdictKind === 'good' ? '✓ READY' : hl.verdictKind === 'bad' ? '⚠ NEEDS WORK' : '▲ LOW SAMPLE'}</span>
          </div>

          <div class="kpi-grid">
            <div class="kpi">
              <div>
                <div class="kpi-label">Skill Gap (Exp / Beg)</div>
                <div class="kpi-value">\${esc(skillRatio)}</div>
                <div class="kpi-note">Score multiplier</div>
              </div>
              <div class="kpi-right">
                <div class="kpi-icon">\${SVG.bolt}</div>
                <svg width="52" height="18" viewBox="0 0 52 18" fill="none"><path d="M2 15L14 11L25 13L37 6L48 3" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="48" cy="3" r="2.5" fill="#38bdf8"/></svg>
              </div>
            </div>
            <div class="kpi \${hl.exp && hl.exp.hitsTaken.mean <= 1.5 ? 'lime' : 'watch'}">
              <div>
                <div class="kpi-label">Expert Hits Taken</div>
                <div class="kpi-value">\${esc(expHits)}</div>
                <div class="kpi-note">Lower = cleaner dodging</div>
              </div>
              <div class="kpi-right">
                <div class="kpi-icon">\${SVG.shield}</div>
                \${hl.exp && hl.exp.hitsTaken.mean === 0 ? '<span class="kpi-pill gold">★ FLAWLESS</span>' : '<span class="kpi-pill">SURVIVAL</span>'}
              </div>
            </div>
            <div class="kpi \${checksPassed === checksTotal ? 'good' : 'bad'}">
              <div>
                <div class="kpi-label">Checks Passed</div>
                <div class="kpi-value">\${checksPassed} / \${checksTotal}</div>
                <div class="kpi-note">Behavioral validation</div>
              </div>
              <div class="kpi-right">
                <div class="kpi-icon">\${SVG.ribbon}</div>
                <span class="kpi-pill \${checksPassed === checksTotal ? 'green' : 'amber'}">\${checksPassed === checksTotal ? '✓ 100% VERIFIED' : 'CHECK FAILED'}</span>
              </div>
            </div>
            <div class="kpi \${pop.attemptsPerProfile >= 5 ? 'good' : 'watch'}">
              <div>
                <div class="kpi-label">Sample Size</div>
                <div class="kpi-value">\${pop.attemptsPerProfile}x</div>
                <div class="kpi-note">\${pop.profiles.length} profiles (\${esc(pop.mode)})</div>
              </div>
              <div class="kpi-right">
                <div class="kpi-icon">\${SVG.dice}</div>
                <span class="kpi-pill \${pop.attemptsPerProfile >= 5 ? 'green' : 'amber'}">\${pop.attemptsPerProfile >= 5 ? '✓ SOLID N' : '▲ NEED 5+'}</span>
              </div>
            </div>
          </div>

          <div class="highlights">
            <div class="hl-card good">
              <div class="hl-head"><h3>✓ What's Working</h3><span>\${SVG.sparklePad}</span></div>
              <ul class="hl-list">\${hl.good.map((g) => \`<li><span class="hl-bullet">\${SVG.checkCircle}</span><span>\${esc(g)}</span></li>\`).join('')}</ul>
            </div>
            <div class="hl-card focus">
              <div class="hl-head"><h3>▲ Focus Here / Watch Outs</h3><span style="color:var(--orange);">\${SVG.warnTri}</span></div>
              <ul class="hl-list">\${hl.focus.map((f) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span>\${esc(f)}</span></li>\`).join('')}</ul>
            </div>
          </div>

          \${curveCard}
          <div class="card">
            <h2>Behavioral & Performance Distributions (\${pop.attemptsPerProfile} attempts/profile)</h2>
            <table>
              <thead><tr><th>Profile</th><th>Score</th><th>Survival</th><th>Hits</th><th>Avg X</th><th>Cells</th><th>Red Zone</th><th>Overload</th><th>&Delta;Fam</th></tr></thead>
              <tbody>\${rows}</tbody>
            </table>
          </div>
          \${statsRows ? \`
            <details class="drawer">
              <summary>Statistical Effect Sizes (Cohen's d / Welch's t)</summary>
              <div class="drawer-body">
                <table>
                  <thead><tr><th>Comparison</th><th>Metric</th><th>Means</th><th>Cohen's d</th><th>Welch t</th></tr></thead>
                  <tbody>\${statsRows}</tbody>
                </table>
              </div>
            </details>
          \` : ''}
          <details class="drawer">
            <summary>Profile Differentiation Validation (\${checksPassed}/\${checksTotal} passed)</summary>
            <div class="drawer-body">
              \${checks || '<p class="subtitle">No differentiation checks run.</p>'}
            </div>
          </details>
        \`;
        return;
      }
      const exp = experiments.find((e) => e.id === selectedId);
      if (!exp) {
        main.innerHTML = '<p class="empty">No experiment selected.</p>';
        return;
      }
      const expHl = buildExperimentHighlights(exp);

      const title = exp.isBaseline ? 'Baseline Snapshot' : (exp.hypothesis?.title || exp.id);
      const deltasHtml = (exp.evaluation?.deltas || []).map((d) => {
        const dirClass = d.direction === 'improved' ? 'promoted_candidate' : d.direction === 'regressed' ? 'rejected' : 'evaluated';
        return \`
        <tr>
          <td>\${esc(d.name)} <span style="color:#8a93a6;font-size:11px;">(proxy)</span></td>
          <td>\${esc(d.baselineValue)}</td>
          <td>\${esc(d.experimentValue)}</td>
          <td>\${d.delta >= 0 ? '+' : ''}\${esc(d.delta)}</td>
          <td><span class="badge \${dirClass}">\${esc(d.direction)}</span></td>
        </tr>
      \`;
      }).join('');

      const runsHtml = (exp.playtestRuns || []).map((r) => {
        const counts = countEvents(r.events);
        const pills = Object.entries(counts)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => \`<span class="pill">\${esc(k)}: \${v}</span>\`)
          .join('');
        const videoHtml = r.artifacts?.videoPath
          ? \`<div style="margin-top:10px;"><video controls src="/api/artifact?path=\${encodeURIComponent(r.artifacts.videoPath)}"></video></div>\`
          : '';
        const audioHtml = r.artifacts?.audioPath
          ? \`<div style="margin-top:8px;"><audio controls src="/api/artifact?path=\${encodeURIComponent(r.artifacts.audioPath)}" style="width:100%;max-width:640px;"></audio></div>\`
          : '';
        const shotsHtml = (r.artifacts?.screenshotPaths || []).length
          ? \`<div class="shots">\${r.artifacts.screenshotPaths.map((p) => \`<img src="/api/artifact?path=\${encodeURIComponent(p)}" />\`).join('')}</div>\`
          : '';
        return \`
          <div class="card">
            <div class="kv"><span>Run:</span> <code>\${esc(r.id)}</code> &middot; <span>Persona:</span> \${esc(r.personaId)} &middot; <span>Seed:</span> \${esc(r.seed)} &middot; <span>Outcome:</span> \${esc(r.outcome)} &middot; <span>Score:</span> \${esc(r.score ?? 0)} &middot; <span>Duration:</span> \${Math.round(r.durationMs / 1000)}s</div>
            <div class="pill-row">\${pills || '<span class="pill">No events</span>'}</div>
            \${videoHtml}
            \${audioHtml}
            \${shotsHtml}
          </div>
        \`;
      }).join('');

      const fbHtml = (exp.humanFeedback || []).map((f) => \`
        <div class="kv" style="padding:8px;border:1px solid var(--border);border-radius:6px;margin-bottom:6px;">
          <strong>\${esc(f.reviewerId)}</strong> — Enjoyment: \${f.enjoymentRating}/5, Fairness: \${f.fairnessRating}/5, Satisfaction: \${f.satisfactionRating}/5, Prefer: \${esc(f.preferredVariant || 'n/a')}<br/>
          <span>\${esc(f.notes)}</span>
        </div>
      \`).join('') || '<p class="subtitle">No human feedback recorded yet. Human enjoyment is the ultimate evaluation criterion.</p>';

      const expMode = exp.testConditions?.mode || 'simulated';
      const expModeLabel = expMode === 'browser' ? 'Live Browser' : 'Simulated';
      const warnCount = (exp.evaluation?.warnings || []).length;
      const avgEnjoy = exp.evaluation?.humanFeedbackSummary?.avgEnjoyment;

      main.innerHTML = \`
        <div class="verdict \${expHl.verdictKind}">
          <div>
            <div class="exp-id">\${exp.isBaseline ? 'Baseline Snapshot' : 'Game Experiment'} &middot; \${esc((exp.gameId || '').toUpperCase())} (\${expModeLabel}) &middot; <span style="opacity:0.65;">\${esc(exp.id)}</span> <span class="mode-pill">\${SVG.gamepadMini} \${expMode === 'browser' ? 'LIVE TEST' : 'SIMULATED'}</span></div>
            <div class="verdict-title">\${esc(expHl.verdictTitle)}</div>
            <p class="verdict-sub">\${esc(expHl.verdictSub)}</p>
          </div>
          <span class="badge \${esc(exp.status)}">\${esc(exp.status.replace(/_/g, ' '))}</span>
        </div>

        <div class="kpi-grid">
          <div class="kpi \${avgEnjoy >= 3.5 ? 'good' : avgEnjoy ? 'bad' : 'watch'}">
            <div>
              <div class="kpi-label">Human Enjoyment</div>
              <div class="kpi-value">\${avgEnjoy ?? '—'}<span style="font-size:14px;color:var(--muted);">/5</span></div>
              <div class="kpi-note">\${exp.humanFeedback.length} review\${exp.humanFeedback.length === 1 ? '' : 's'}</div>
            </div>
            <div class="kpi-right">
              <div class="kpi-icon">\${SVG.ribbon}</div>
              <span class="kpi-pill \${avgEnjoy >= 3.5 ? 'green' : 'amber'}">\${avgEnjoy ? 'GROUND TRUTH' : 'NEEDS REVIEW'}</span>
            </div>
          </div>
          <div class="kpi \${expHl.regressedCount === 0 ? 'good' : 'bad'}">
            <div>
              <div class="kpi-label">Proxy Signals</div>
              <div class="kpi-value">+\${expHl.improvedCount} / -\${expHl.regressedCount}</div>
              <div class="kpi-note">Improved vs Regressed</div>
            </div>
            <div class="kpi-right">
              <div class="kpi-icon">\${SVG.bolt}</div>
              <span class="kpi-pill">PROXIES ONLY</span>
            </div>
          </div>
          <div class="kpi">
            <div>
              <div class="kpi-label">Playtest Runs</div>
              <div class="kpi-value">\${exp.playtestRuns.length}</div>
              <div class="kpi-note">\${esc(expModeLabel)}</div>
            </div>
            <div class="kpi-right">
              <div class="kpi-icon">\${SVG.dice}</div>
              <span class="kpi-pill">COMMIT \${esc((exp.baselineVersion || 'n/a').slice(0, 7))}</span>
            </div>
          </div>
          <div class="kpi \${warnCount === 0 ? 'lime' : 'watch'}">
            <div>
              <div class="kpi-label">Safety Warnings</div>
              <div class="kpi-value">\${warnCount}</div>
              <div class="kpi-note">Trivialization & skill checks</div>
            </div>
            <div class="kpi-right">
              <div class="kpi-icon">\${SVG.shield}</div>
              <span class="kpi-pill \${warnCount === 0 ? 'green' : 'amber'}">\${warnCount === 0 ? '✓ CLEAR' : '⚠ REVIEW'}</span>
            </div>
          </div>
        </div>

        <div class="highlights">
          <div class="hl-card good">
            <div class="hl-head"><h3>✓ What's Working</h3><span>\${SVG.sparklePad}</span></div>
            <ul class="hl-list">\${expHl.good.map((g) => \`<li><span class="hl-bullet">\${SVG.checkCircle}</span><span>\${esc(g)}</span></li>\`).join('')}</ul>
          </div>
          <div class="hl-card focus">
            <div class="hl-head"><h3>▲ Focus Here / Watch Outs</h3><span style="color:var(--orange);">\${SVG.warnTri}</span></div>
            <ul class="hl-list">\${expHl.focus.map((f) => \`<li><span class="hl-bullet">\${SVG.warnTri}</span><span>\${esc(f)}</span></li>\`).join('')}</ul>
          </div>
        </div>

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <div>
              <h2 style="font-size:16px;margin:0;color:var(--text);">\${esc(title)} — Run Details</h2>
            </div>
          </div>
          <div class="grid-2" style="margin-top:14px;">
            <div>
              <div class="kv"><span>Baseline Version:</span> <code>\${esc(exp.baselineVersion || 'n/a')}</code></div>
              <div class="kv"><span>Baseline ID:</span> <code>\${esc(exp.baselineId || (exp.isBaseline ? 'self' : 'n/a'))}</code></div>
              <div class="kv"><span>Created:</span> \${esc(exp.createdAt)}</div>
            </div>
            <div>
              <div class="kv"><span>Test Mode:</span> \${esc(exp.testConditions?.mode || 'n/a')}</div>
              <div class="kv"><span>Deterministic Seeded:</span> \${exp.testConditions?.deterministicSeeded ? 'Yes' : 'No'}</div>
              <div class="kv"><span>Seeds:</span> <code>\${esc((exp.testConditions?.seeds || []).join(', '))}</code></div>
            </div>
          </div>
          \${exp.failureReason ? \`<p class="warn">Failure Reason: \${esc(exp.failureReason)}</p>\` : ''}
        </div>

        \${exp.hypothesis ? \`
          <div class="card">
            <h2>Hypothesis & Changes Made</h2>
            <div class="kv"><span>Observation:</span> \${esc(exp.hypothesis.observation)}</div>
            <div class="kv"><span>Proposed Change:</span> \${esc(exp.hypothesis.proposedChange)}</div>
            <div class="kv"><span>Expected Human Impact:</span> \${esc(exp.hypothesis.expectedHumanImpact)}</div>
            <div class="kv"><span>Parameter Overrides:</span> <code>\${esc(JSON.stringify(exp.parameterOverrides))}</code></div>
          </div>
        \` : ''}

        <div class="card">
          <h2>Evaluation & Proxy Metrics</h2>
          <div class="kv"><span>Conclusions:</span> \${esc(exp.conclusions || exp.evaluation?.rationale || 'n/a')}</div>
          \${(exp.evaluation?.warnings || []).map((w) => \`<div class="warn">⚠ \${esc(w)}</div>\`).join('')}
          \${deltasHtml ? \`
            <table style="margin-top:10px;">
              <thead><tr><th>Metric (Imperfect Proxy)</th><th>Baseline</th><th>Experiment</th><th>Delta</th><th>Signal</th></tr></thead>
              <tbody>\${deltasHtml}</tbody>
            </table>
          \` : ''}
        </div>

        <h2 style="font-size:15px;color:var(--accent);margin:16px 0 8px;">Recorded Playtest Runs (\${exp.playtestRuns.length})</h2>
        \${runsHtml || '<p class="subtitle">No playtest runs recorded.</p>'}

        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <h2 style="margin:0;">Human Playtest Feedback</h2>
              <p class="kv" style="margin:4px 0 0;">Run a randomised Blind A/B comparison in Playtest Studio to rate this build without bias.</p>
            </div>
            \${!exp.isBaseline ? \`
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button style="margin-top:0;" onclick="openBlindPlaytestFor('\${esc(exp.id)}')">🎮 Compare Blindly in Playtest Studio</button>
                <button style="margin-top:0;background:var(--surface-2);color:var(--green);border:1px solid rgba(52,211,153,0.38);" onclick="copyApplyPrompt('\${esc(title)}', '\${esc(JSON.stringify(exp.parameterOverrides || {}))}', '\${esc(exp.id)}', this)">📋 Copy Apply Prompt</button>
              </div>
            \` : ''}
          </div>
          \${fbHtml ? \`<div style="margin-top:12px;border-top:1px solid var(--border);padding-top:10px;">\${fbHtml}</div>\` : ''}
        </div>
      \`;
    }

    function buildApplyPrompt(title, overrides, expId) {
      const entries = Object.entries(overrides || {});
      const changeList = entries.map(([k, v]) => {
        if (k === 'hitstopMult') return 'Scale triggerHitstop(frames) and addShake(mag, dx, dy) in the game world by ' + v + 'x (preserving bullet readability).';
        if (k === 'lockoutDurationMult') return 'Multiply mech post-special lockoutDuration by ' + v + 'x.';
        if (k === 'enemyFireRateMult') return 'Scale enemy firing rate (fireCd progression) by ' + v + 'x.';
        if (k === 'heatGainMult') return 'Multiply reactor addHeat(amount) gain by ' + v + 'x.';
        if (k === 'bulletSpeedMult') return 'Multiply enemy bullet velocity (vx, vy) by ' + v + 'x.';
        if (k === 'shoulderCdMult') return 'Multiply mech shoulderMaxCd by ' + v + 'x.';
        if (k === 'speedMult') return 'Multiply mech speed and accel by ' + v + 'x.';
        if (k === 'rateMult') return 'Multiply mech primary rateMult by ' + v + 'x.';
        if (k === 'redZoneScoreMult') return 'Set Red Zone score multiplier to ' + v + 'x (instead of 2.0x).';
        return 'Apply parameter override ' + k + ' = ' + JSON.stringify(v) + '.';
      }).join('\\n- ');
      return [
        'Apply this human-approved Fun Engine experiment to OVERHEAT (experiment ' + expId + ': ' + title + '):',
        '',
        '- ' + changeList,
        '',
        'Keep production code clean, verify the game runs without errors, and prepare a local git commit so Fun Engine can use it as the new baseline.'
      ].join('\\n');
    }

    window.copyApplyPrompt = async function(title, overridesJson, expId, btnEl) {
      const overrides = JSON.parse(overridesJson || '{}');
      const promptText = buildApplyPrompt(title, overrides, expId);
      try {
        await navigator.clipboard.writeText(promptText);
        const orig = btnEl.textContent;
        btnEl.textContent = '✓ Copied Prompt to Clipboard!';
        setTimeout(() => { btnEl.textContent = orig; }, 2200);
      } catch {
        prompt('Copy this prompt to apply in your OVERHEAT repo:', promptText);
      }
    };

    window.exportExperimentBuild = async function(expId, btnEl) {
      const orig = btnEl.textContent;
      btnEl.disabled = true;
      btnEl.textContent = 'Baking standalone copy & patch...';
      try {
        const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/export', { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Export failed');
        const existing = document.getElementById('fe-export-modal');
        if (existing) existing.remove();
        const modal = document.createElement('div');
        modal.id = 'fe-export-modal';
        modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(5,7,12,0.78);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:24px;';
        modal.innerHTML = \`
          <div style="background:#131620;border:1px solid rgba(245,183,49,0.45);border-radius:14px;max-width:780px;width:100%;max-height:86vh;overflow:auto;padding:20px 22px;box-shadow:0 20px 60px rgba(0,0,0,0.6);">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px;">
              <div>
                <div class="exp-id">Standalone Copy &amp; Git Patch Ready (Production Untouched)</div>
                <h2 style="margin:3px 0 0;font-size:16px;color:var(--text);">\${esc(data.title)}</h2>
              </div>
              <button style="margin-top:0;padding:5px 10px;background:var(--surface-2);color:var(--muted);border:1px solid var(--border-strong);" onclick="document.getElementById('fe-export-modal').remove()">✕ Close</button>
            </div>
            <div class="kv"><span>Separate Copy:</span> <code>\${esc(data.exportDir)}</code></div>
            <div class="kv"><span>Patch File:</span> <code>\${esc(data.patchPath)}</code></div>
            \${(data.appliedChanges || []).length > 0 ? \`<ul class="dim-list" style="margin:10px 0;">\${data.appliedChanges.map((c) => \`<li>✓ \${esc(c)}</li>\`).join('')}</ul>\` : ''}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:12px 0 6px;">
              <strong style="font-size:12px;color:var(--cyan);">Apply to Production Repo (1 Command):</strong>
              <button style="margin-top:0;padding:5px 11px;font-size:11.5px;background:linear-gradient(135deg,#10b981,#34d399);color:#090a0e;" onclick="navigator.clipboard.writeText(this.dataset.cmd).then(()=>{this.textContent='✓ Copied!';})" data-cmd="\${esc(data.applyCommand)}">📋 Copy git apply Command</button>
            </div>
            <pre style="margin:0 0 12px;padding:10px;background:#090a0e;border:1px solid var(--border);border-radius:8px;font-size:11.5px;white-space:pre-wrap;color:#34d399;">\${esc(data.applyCommand)}</pre>
            <strong style="font-size:12px;color:var(--muted);">Generated git diff (.patch preview):</strong>
            <pre style="margin:6px 0 0;padding:10px;background:#090a0e;border:1px solid var(--border);border-radius:8px;font-size:11px;max-height:240px;overflow:auto;white-space:pre-wrap;color:#cbd5e1;">\${esc(data.patchContent || '(No source diff — override was not auto-baked)')}</pre>
          </div>
        \`;
        document.body.appendChild(modal);
        btnEl.textContent = '✓ Exported Copy & Patch';
      } catch (err) {
        alert('Export failed: ' + (err.message || err));
        btnEl.textContent = orig;
      } finally {
        btnEl.disabled = false;
      }
    };

    window.toggleApplied = async function(expId, applied) {
      const res = await fetch('/api/experiments/' + encodeURIComponent(expId) + '/mark-applied', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applied }),
      });
      if (!res.ok) { alert('Could not update experiment status'); return; }
      await load();
    };

    window.cancelBlindSession = function() {
      activeBlindSession = null;
      renderDetail();
    };

    window.startBlindSession = async function(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const res = await fetch('/api/human-playtest/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          experimentId: String(fd.get('experimentId')),
          testerName: String(fd.get('testerName') || 'Project Owner'),
          testerRole: String(fd.get('testerRole') || 'owner'),
          telemetryOptIn: fd.get('telemetryOptIn') === 'on',
        }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'Could not start blind session'); return; }
      activeBlindSession = data;
      lastRevealResult = null;
      renderDetail();
    };

    window.launchBlindSlot = async function(sessionId, slot, btnEl) {
      const orig = btnEl.textContent;
      btnEl.disabled = true;
      btnEl.textContent = 'Starting Build ' + slot + '...';
      try {
        const res = await fetch('/api/human-playtest/' + encodeURIComponent(sessionId) + '/launch/' + slot, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Launch failed');
        window.open(data.url, '_blank', 'noopener');
        btnEl.textContent = '▶ Open Build ' + slot + ' (' + data.url.replace('http://', '') + ')';
      } catch (err) {
        alert('Could not launch Build ' + slot + ': ' + (err.message || err));
        btnEl.textContent = orig;
      } finally {
        btnEl.disabled = false;
      }
    };

    window.submitBlindFeedback = async function(ev, sessionId) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const moments = [];
      const enjM = String(fd.get('enjoyableMoment') || '').trim();
      const fruM = String(fd.get('frustratingMoment') || '').trim();
      if (enjM) moments.push({ kind: 'enjoyable', note: enjM });
      if (fruM) moments.push({ kind: 'frustrating', note: fruM });
      const telemetry = [];
      if (fd.get('telAScore')) telemetry.push({ slot: 'A', score: Number(fd.get('telAScore')) });
      if (fd.get('telBScore')) telemetry.push({ slot: 'B', score: Number(fd.get('telBScore')) });
      const res = await fetch('/api/human-playtest/' + encodeURIComponent(sessionId) + '/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blindChoice: String(fd.get('blindChoice')),
          ratings: {
            enjoyment: Number(fd.get('enjoyment')),
            challenge: Number(fd.get('challenge')),
            fairness: Number(fd.get('fairness')),
            satisfaction: Number(fd.get('satisfaction')),
            pacing: Number(fd.get('pacing')),
            replayability: Number(fd.get('replayability')),
          },
          freeText: String(fd.get('freeText') || ''),
          moments,
          telemetry,
        }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'Submit failed'); return; }
      activeBlindSession = null;
      lastRevealResult = data;
      await load();
      activeTab = 'play';
      selectedId = '__blind_ab_studio__';
      updateTabButtons();
      renderList();
      renderDetail();
    };

    window.saveHumanModelEdit = async function(ev) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const collectiveWeights = {};
      for (const k of ['enjoyment', 'challenge', 'fairness', 'satisfaction', 'pacing', 'replayability']) {
        const val = fd.get('w_' + k);
        if (val !== null && val !== '') collectiveWeights[k] = Number(val);
      }
      const newBelief = String(fd.get('newBelief') || '').trim();
      const body = {
        reason: String(fd.get('reason') || 'Manual dashboard edit'),
        collectiveWeights,
        addBelief: newBelief ? { statement: newBelief, scope: String(fd.get('beliefScope') || 'individual') } : undefined,
      };
      const res = await fetch('/api/human-preferences/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) { alert('Edit failed'); return; }
      await load();
    };

    window.removeBelief = async function(beliefId) {
      await fetch('/api/human-preferences/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Removed belief ' + beliefId, removeBeliefId: beliefId }),
      });
      await load();
    };

    window.resolveDiscrepancy = async function(discId) {
      await fetch('/api/human-preferences/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Marked discrepancy ' + discId + ' resolved', resolveDiscrepancyId: discId }),
      });
      await load();
    };

    window.revertHumanModel = async function(version) {
      if (!confirm('Revert human preference model to v' + version + '? (A new reversible snapshot will be recorded.)')) return;
      await fetch('/api/human-preferences/revert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version, reason: 'Reverted via dashboard to v' + version }),
      });
      await load();
    };

    window.submitFeedback = async function(ev, expId) {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      await fetch('/api/experiments/' + encodeURIComponent(expId) + '/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enjoymentRating: Number(fd.get('enjoyment')),
          fairnessRating: Number(fd.get('fairness')),
          satisfactionRating: Number(fd.get('satisfaction')),
          wouldReplay: true,
          preferredVariant: String(fd.get('prefer')),
          notes: String(fd.get('notes') || ''),
          reviewerId: 'human-dashboard',
        }),
      });
      await load();
    };

    load();
  </script>
</body>
</html>`;
}

export function startDashboardServer(options: DashboardOptions): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4173;
  const artifactsRoot = path.resolve(options.dataDir, "artifacts");
  const html = buildDashboardHtml();

  const activePlayableServers = new Map<
    string,
    { url: string; cleanup: () => Promise<void> }
  >();

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${host}:${port}`);

      if (req.method === "GET" && reqUrl.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/experiments") {
        const list = await options.store.listExperiments();
        sendJson(res, 200, list);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/populations") {
        const popDir = path.resolve(options.dataDir, "populations");
        try {
          const files = await readdir(popDir);
          const reports = [];
          for (const f of files) {
            if (!f.endsWith(".json")) continue;
            const raw = await readFile(path.join(popDir, f), "utf8");
            reports.push(JSON.parse(raw));
          }
          reports.sort((a, b) =>
            String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")),
          );
          sendJson(res, 200, reports);
        } catch {
          sendJson(res, 200, []);
        }
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/evaluations") {
        const evalDir = path.resolve(options.dataDir, "evaluations");
        try {
          const files = await readdir(evalDir);
          const reports = [];
          for (const f of files) {
            if (!f.endsWith(".json")) continue;
            const raw = await readFile(path.join(evalDir, f), "utf8");
            reports.push(JSON.parse(raw));
          }
          reports.sort((a, b) =>
            String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")),
          );
          sendJson(res, 200, reports);
        } catch {
          sendJson(res, 200, []);
        }
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/artifact") {
        const requested = reqUrl.searchParams.get("path");
        if (!requested) {
          sendJson(res, 400, { error: "Missing path parameter" });
          return;
        }
        const resolved = path.resolve(requested);
        if (!resolved.startsWith(artifactsRoot + path.sep)) {
          sendJson(res, 403, { error: "Artifact path outside artifacts directory" });
          return;
        }
        await stat(resolved);
        res.writeHead(200, { "Content-Type": mimeForExt(resolved) });
        createReadStream(resolved).pipe(res);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/critic-calibration") {
        const calStore = new CriticCalibrationStore(options.dataDir);
        const [preferenceModel, disagreements, lessons] = await Promise.all([
          calStore.getPreferenceModel(),
          calStore.listDisagreements(),
          calStore.listLessons(),
        ]);
        const accuracyReport = evaluateWalkForwardAccuracy(
          disagreements,
          lessons,
        );
        sendJson(res, 200, { preferenceModel, lessons, accuracyReport });
        return;
      }

      const disagreeMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/disagree$/,
      );
      if (req.method === "POST" && disagreeMatch) {
        const expId = decodeURIComponent(disagreeMatch[1]!);
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const body = JSON.parse(await readBody(req)) as {
          prefer: "experiment" | "baseline" | "tie";
          why: string;
          reviewerId?: string;
        };
        const aiRec: "experiment" | "baseline" | "tie" =
          record.status === "awaiting_human_review" ||
          record.status === "promoted_candidate"
            ? "experiment"
            : record.status === "rejected"
              ? "baseline"
              : "tie";

        const calStore = new CriticCalibrationStore(options.dataDir);
        const prior = await calStore.listDisagreements(record.gameId);
        const disRecord = {
          id: `dis-${randomUUID().slice(0, 8)}`,
          gameId: record.gameId,
          experimentId: record.id,
          experimentTitle: record.hypothesis?.title ?? record.id,
          area: (record.hypothesis as { area?: "overheating" } | undefined)?.area,
          targetVariable: Object.keys(record.parameterOverrides)[0],
          parameterOverrides: record.parameterOverrides,
          reviewerId: body.reviewerId ?? "human-designer",
          aiRecommendation: aiRec,
          humanJudgment: body.prefer,
          isDisagreement: aiRec !== body.prefer,
          humanExplanation: body.why,
          createdAt: new Date().toISOString(),
        };
        const analyzer = new DisagreementAnalyzer(
          createLLMProvider({ provider: "auto" }),
        );
        const lesson = disRecord.isDisagreement
          ? await analyzer.analyze(disRecord, prior)
          : undefined;
        const model = await calStore.recordJudgment(disRecord, lesson);
        sendJson(res, 200, { record: disRecord, lesson, preferenceModel: model });
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/panels") {
        const panelStore = new PanelStore(options.dataDir);
        sendJson(res, 200, await panelStore.list());
        return;
      }

      const panelMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/panel$/,
      );
      if (req.method === "POST" && panelMatch && options.engine && options.isolator) {
        const expId = decodeURIComponent(panelMatch[1]!);
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const adapter = options.engine.getAdapter(record.gameId);
        const popRunner = new PopulationRunner(options.dataDir, options.isolator);
        const populations = (await popRunner.listReports()).filter(
          (p) => p.gameId === record.gameId,
        );
        const indicators = extractOverheatIndicators({
          runs: record.playtestRuns,
          populations,
        });
        const panel = new SpecialistDesignPanel({
          defaultProvider: createLLMProvider({ provider: "auto" }),
        });
        const report = await panel.convene({
          game: adapter.descriptor,
          genre: "shmup",
          targetType: record.isBaseline ? "baseline" : "experiment",
          targetId: record.id,
          targetTitle: record.hypothesis?.title ?? record.id,
          parameterOverrides: record.parameterOverrides,
          indicators,
          runs: record.playtestRuns,
          populations,
        });
        await new PanelStore(options.dataDir).save(report);
        sendJson(res, 200, { panelId: report.id });
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/batches") {
        const batchDir = path.resolve(options.dataDir, "batches");
        try {
          const files = await readdir(batchDir);
          const reports = [];
          for (const f of files) {
            if (!f.endsWith(".json")) continue;
            const raw = await readFile(path.join(batchDir, f), "utf8");
            reports.push(JSON.parse(raw));
          }
          reports.sort((a, b) =>
            String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")),
          );
          sendJson(res, 200, reports);
        } catch {
          sendJson(res, 200, []);
        }
        return;
      }

      const verifyMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/verify$/,
      );
      if (req.method === "POST" && verifyMatch && options.engine && options.isolator) {
        const expId = decodeURIComponent(verifyMatch[1]!);
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const adapter = options.engine.getAdapter(record.gameId);
        const result = await verifyExperimentCandidate({
          dataDir: options.dataDir,
          store: options.store,
          isolator: options.isolator,
          adapter,
          llm: createLLMProvider({ provider: "auto" }),
          experimentId: expId,
          profileIds: ["beginner", "expert"],
          attemptsPerProfile: 1,
          durationSec: 25,
          headless: true,
        });
        sendJson(res, 200, {
          experimentId: expId,
          populationId: result.populationReport.id,
          evaluationId: result.evaluationReport.id,
          videos: result.videoPaths.length,
        });
        return;
      }

      const launchMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/launch$/,
      );
      if (req.method === "POST" && launchMatch && options.engine) {
        const expId = decodeURIComponent(launchMatch[1]!);
        const existingSrv = activePlayableServers.get(expId);
        if (existingSrv) {
          sendJson(res, 200, { experimentId: expId, url: existingSrv.url });
          return;
        }
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const adapter = options.engine.getAdapter(record.gameId);
        let workspace = record.workspace;
        let createdTempWorkspace = false;
        if (!workspace && options.isolator) {
          workspace = await options.isolator.isolate(
            `play-${expId}`,
            adapter.descriptor,
          );
          createdTempWorkspace = true;
        }
        const target = await adapter.prepareSession(
          expId,
          workspace,
          record.parameterOverrides,
          { serve: true },
        );
        if (!target.launchUrl) {
          await target.cleanup();
          sendJson(res, 500, { error: "Adapter did not provide a launchUrl." });
          return;
        }
        activePlayableServers.set(expId, {
          url: target.launchUrl,
          cleanup: async () => {
            await target.cleanup();
            if (createdTempWorkspace && workspace && options.isolator) {
              await options.isolator.cleanup(workspace);
            }
          },
        });
        sendJson(res, 200, { experimentId: expId, url: target.launchUrl });
        return;
      }

      const exportMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/export$/,
      );
      if (req.method === "POST" && exportMatch && options.engine) {
        const expId = decodeURIComponent(exportMatch[1]!);
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const adapter = options.engine.getAdapter(record.gameId);
        const exported = await exportExperimentCopy({
          dataDir: options.dataDir,
          descriptor: adapter.descriptor,
          record,
        });
        sendJson(res, 200, exported);
        return;
      }

      const appliedMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/mark-applied$/,
      );
      if (req.method === "POST" && appliedMatch) {
        const expId = decodeURIComponent(appliedMatch[1]!);
        const record = await options.store.getExperiment(expId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${expId}` });
          return;
        }
        const body = JSON.parse(await readBody(req)) as { applied?: boolean };
        const applied = body.applied !== false;
        record.status = applied ? "promoted_candidate" : "awaiting_human_review";
        record.updatedAt = new Date().toISOString();
        await options.store.saveExperiment(record);
        sendJson(res, 200, { experimentId: expId, status: record.status });
        return;
      }

      const fbMatch = reqUrl.pathname.match(
        /^\/api\/experiments\/([^/]+)\/feedback$/,
      );
      if (req.method === "POST" && fbMatch && options.engine) {
        const expId = decodeURIComponent(fbMatch[1]!);
        const body = JSON.parse(await readBody(req)) as {
          reviewerId?: string;
          enjoymentRating: 1 | 2 | 3 | 4 | 5;
          fairnessRating: 1 | 2 | 3 | 4 | 5;
          satisfactionRating: 1 | 2 | 3 | 4 | 5;
          wouldReplay?: boolean;
          preferredVariant?: "experiment" | "baseline" | "tie";
          notes?: string;
        };
        const result = await options.engine.recordHumanFeedback({
          experimentId: expId,
          reviewerId: body.reviewerId ?? "human-dashboard",
          enjoymentRating: body.enjoymentRating,
          fairnessRating: body.fairnessRating,
          satisfactionRating: body.satisfactionRating,
          wouldReplay: body.wouldReplay ?? true,
          preferredVariant: body.preferredVariant,
          notes: body.notes ?? "",
        });
        sendJson(res, 200, result);
        return;
      }

      // Phase 5: Blind A/B Human Playtesting & Inspectable Preference Model APIs
      const humanStore = new HumanFeedbackStore(options.dataDir);

      if (req.method === "GET" && reqUrl.pathname === "/api/human-playtest") {
        const [sessions, state, snapshots] = await Promise.all([
          humanStore.listSessions(),
          humanStore.getState(),
          humanStore.listSnapshots(),
        ]);
        // Keep any in-progress blind session strictly anonymized
        const sanitized = sessions.map((s) =>
          s.status === "completed"
            ? s
            : {
                id: s.id,
                createdAt: s.createdAt,
                status: s.status,
                gameId: s.gameId,
                testerName: s.testerName,
                testerRole: s.testerRole,
                isBlind: s.isBlind,
                telemetryOptIn: s.telemetryOptIn,
                split: s.split,
              },
        );
        sendJson(res, 200, { sessions: sanitized, state, snapshots });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/human-playtest/start") {
        const body = JSON.parse(await readBody(req)) as {
          experimentId: string;
          testerName?: string;
          testerRole?: "owner" | "playtester" | "designer";
          telemetryOptIn?: boolean;
        };
        const record = await options.store.getExperiment(body.experimentId);
        if (!record) {
          sendJson(res, 404, { error: `Experiment not found: ${body.experimentId}` });
          return;
        }
        // Derive automated prediction from experiment evaluation if available
        let automatedPrediction: AutomatedPredictionSnapshot = {
          source: "none",
          predictedPreference: "unknown",
          summary: "No automated prediction recorded.",
        };
        if (record.evaluation) {
          const rec = record.evaluation.recommendation;
          automatedPrediction = {
            source: "experiment_evaluator",
            predictedPreference:
              rec === "present_to_human"
                ? "experiment"
                : rec === "reject"
                  ? "baseline"
                  : "tie",
            summary: record.evaluation.rationale,
            keyMetrics: Object.fromEntries(
              record.evaluation.deltas
                .slice(0, 5)
                .map((d) => [d.name, Number(d.delta.toFixed(3))]),
            ),
          };
        }
        const testerName = (body.testerName || "Project Owner").trim();
        const testerId = testerName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "owner";
        const session = await humanStore.createBlindSession({
          gameId: record.gameId,
          experimentId: record.id,
          experimentTitle: record.hypothesis?.title ?? record.id,
          baselineVersion: record.baselineVersion ?? "unknown",
          area: (record.hypothesis as { area?: string } | undefined)?.area,
          targetVariable: Object.keys(record.parameterOverrides)[0],
          parameterOverrides: record.parameterOverrides,
          testerId,
          testerName,
          testerRole: body.testerRole ?? "owner",
          telemetryOptIn: Boolean(body.telemetryOptIn),
          automatedPrediction,
        });
        // Return strictly blinded payload (no mapping/experimentTitle leak)
        sendJson(res, 200, {
          id: session.id,
          createdAt: session.createdAt,
          status: session.status,
          gameId: session.gameId,
          testerName: session.testerName,
          testerRole: session.testerRole,
          isBlind: true,
          telemetryOptIn: session.telemetryOptIn,
        });
        return;
      }

      const blindLaunchMatch = reqUrl.pathname.match(
        /^\/api\/human-playtest\/([^/]+)\/launch\/(A|B)$/,
      );
      if (req.method === "POST" && blindLaunchMatch && options.engine) {
        const sessionId = decodeURIComponent(blindLaunchMatch[1]!);
        const slot = blindLaunchMatch[2] as "A" | "B";
        const session = await humanStore.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: `Blind session not found: ${sessionId}` });
          return;
        }
        const isExperimentSlot =
          slot === "A" ? session.mapping.experimentIsA : !session.mapping.experimentIsA;
        const cacheKey = `blind:${sessionId}:${slot}`;
        const existingSrv = activePlayableServers.get(cacheKey);
        if (existingSrv) {
          sendJson(res, 200, { slot, url: existingSrv.url });
          return;
        }
        const adapter = options.engine.getAdapter(session.gameId);
        const overrides = isExperimentSlot ? session.parameterOverrides : {};
        let workspace: IsolatedWorkspace | undefined;
        let createdTempWorkspace = false;
        if (options.isolator) {
          const pinnedRef =
            session.baselineVersion &&
            session.baselineVersion !== "unversioned" &&
            session.baselineVersion !== "unknown"
              ? session.baselineVersion
              : undefined;
          workspace = await options.isolator.isolate(
            `blind-${sessionId}-${slot}`,
            adapter.descriptor,
            pinnedRef ? { commitRef: pinnedRef } : undefined,
          );
          createdTempWorkspace = true;
        }
        const target = await adapter.prepareSession(
          `${sessionId}-${slot}`,
          workspace,
          overrides,
          { serve: true },
        );
        if (!target.launchUrl) {
          await target.cleanup();
          sendJson(res, 500, { error: "Adapter did not provide a launchUrl." });
          return;
        }
        activePlayableServers.set(cacheKey, {
          url: target.launchUrl,
          cleanup: async () => {
            await target.cleanup();
            if (createdTempWorkspace && workspace && options.isolator) {
              await options.isolator.cleanup(workspace);
            }
          },
        });
        // Never reveal whether slot is baseline or experiment!
        sendJson(res, 200, { slot, url: target.launchUrl });
        return;
      }

      const blindSubmitMatch = reqUrl.pathname.match(
        /^\/api\/human-playtest\/([^/]+)\/submit$/,
      );
      if (req.method === "POST" && blindSubmitMatch) {
        const sessionId = decodeURIComponent(blindSubmitMatch[1]!);
        const body = JSON.parse(await readBody(req)) as {
          blindChoice: BlindSlotChoice;
          ratings: DimensionRatings;
          freeText?: string;
          moments?: Array<{
            kind: MomentKind;
            slot?: "A" | "B";
            timestampSec?: number;
            note: string;
          }>;
          telemetry?: OptionalHumanTelemetry[];
        };
        const result = await humanStore.submitFeedback({
          sessionId,
          blindChoice: body.blindChoice,
          ratings: body.ratings,
          freeText: body.freeText,
          moments: body.moments,
          telemetry: body.telemetry,
        });

        // If blind human verdict contradicted automated prediction, also sync into Phase 4.5 calibration store
        if (
          result.session.agreedWithAutomation === false &&
          result.session.unblindedChoice &&
          result.session.automatedPrediction.predictedPreference !== "unknown"
        ) {
          const calStore = new CriticCalibrationStore(options.dataDir);
          const prior = await calStore.listDisagreements(result.session.gameId);
          const disRecord = {
            id: `dis-${randomUUID().slice(0, 8)}`,
            gameId: result.session.gameId,
            experimentId: result.session.experimentId,
            experimentTitle: result.session.experimentTitle,
            area: result.session.area as
              | "overheating"
              | "bullet_density"
              | "enemy_attack_patterns"
              | "weapon_mechanics"
              | "risk_and_reward"
              | "difficulty_progression"
              | "scoring"
              | "spawn_timing"
              | "audiovisual_feedback"
              | undefined,
            targetVariable: result.session.targetVariable,
            parameterOverrides: result.session.parameterOverrides,
            reviewerId: result.session.testerId,
            aiRecommendation:
              result.session.automatedPrediction.predictedPreference,
            humanJudgment: result.session.unblindedChoice,
            isDisagreement: true,
            humanExplanation:
              result.session.freeText ||
              `Blind A/B playtest contradicted automation (enjoyment=${result.session.ratings?.enjoyment ?? 3}/5, fairness=${result.session.ratings?.fairness ?? 3}/5).`,
            createdAt: new Date().toISOString(),
          };
          const analyzer = new DisagreementAnalyzer(
            createLLMProvider({ provider: "auto" }),
          );
          const lesson = await analyzer.analyze(disRecord, prior);
          await calStore.recordJudgment(disRecord, lesson);
        }

        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/human-preferences/edit") {
        const body = JSON.parse(await readBody(req)) as HumanModelEditInput;
        const state = await humanStore.editState(body);
        sendJson(res, 200, { state });
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/discovery") {
        const [reports, memory] = await Promise.all([
          new DiscoveryReportStore(options.dataDir).list(),
          new ResearchMemoryStore(options.dataDir).load(),
        ]);
        sendJson(res, 200, { reports, memory });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/human-preferences/revert") {
        const body = JSON.parse(await readBody(req)) as {
          version: number;
          reason?: string;
        };
        const state = await humanStore.revertToVersion(body.version, body.reason);
        sendJson(res, 200, { state });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort =
        addr && typeof addr === "object" ? addr.port : port;
      resolve({
        url: `http://${host}:${boundPort}/`,
        close: async () => {
          for (const srv of activePlayableServers.values()) {
            await srv.cleanup().catch(() => {});
          }
          activePlayableServers.clear();
          if (!server.listening) return;
          server.closeAllConnections?.();
          await new Promise<void>((resClose, rejClose) =>
            server.close((e) => {
              if (e && (e as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
                rejClose(e);
              } else {
                resClose();
              }
            }),
          );
        },
      });
    });
  });
}
