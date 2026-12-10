import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  DiscoveryCheckpoint,
  PeriodicResearchReport,
  ResearchMemoryState,
} from "./types.js";

/**
 * Generates and persists periodic Phase 6 research reports (both JSON and
 * human-readable Markdown) under `<dataDir>/discovery/reports/`.
 */
export class DiscoveryReportStore {
  private readonly reportsDir: string;

  constructor(dataDir: string) {
    this.reportsDir = path.join(dataDir, "discovery", "reports");
  }

  async generateAndSave(
    checkpoint: DiscoveryCheckpoint,
    memory: ResearchMemoryState,
  ): Promise<PeriodicResearchReport> {
    await mkdir(this.reportsDir, { recursive: true });
    const id = `report-${checkpoint.gameId}-${randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();

    const confirmed = checkpoint.iterations.filter(
      (it) => it.decision === "further_investigate" && it.holdoutPassed === true,
    );
    const inconclusive = checkpoint.iterations.filter(
      (it) => it.decision === "inconclusive_on_holdout",
    );
    const rejected = checkpoint.iterations.filter(
      (it) =>
        it.decision === "abandon" || it.decision === "rejected_on_holdout",
    );
    const revisited = checkpoint.iterations.filter(
      (it) => it.hypothesis.category === "revisit_failed_idea",
    );
    const sessionInteractions = memory.mechanicInteractions.filter((m) =>
      checkpoint.iterations.some((it) => it.experimentId === m.experimentId),
    );

    const discoveries: string[] = [];
    for (const it of confirmed) {
      discoveries.push(
        `[${it.hypothesis.category}] ${it.hypothesis.title} (${it.hypothesis.nicheTag}) — ${it.decisionReason}`,
      );
    }
    for (const it of checkpoint.iterations.filter(
      (x) =>
        x.decision === "further_investigate" &&
        x.holdoutPassed !== true,
    )) {
      discoveries.push(
        `[${it.hypothesis.category}] ${it.hypothesis.title} — surfaced for direct human feel testing (${it.decisionReason})`,
      );
    }
    if (discoveries.length === 0) {
      discoveries.push(
        `Explored ${checkpoint.iterations.length} diverse directions in ${checkpoint.mode} mode; none beat baseline cleanly on holdout yet — see inconclusive variants and open questions below.`,
      );
    }

    const revisitedIdeas = revisited.map(
      (it) =>
        `${it.hypothesis.title} (trigger: ${it.hypothesis.revisitTrigger ?? "new evidence"}) → ${it.decision}`,
    );

    const uncertaintiesAndContradictions: string[] = [
      ...inconclusive.map(
        (it) =>
          `Holdout tie (inconclusive): "${it.hypothesis.title}" showed screening signal that did not reproduce on independent holdout seeds.`,
      ),
      ...memory.contradictoryFindings
        .filter((c) => c.gameId === checkpoint.gameId && c.status === "open")
        .slice(-5)
        .map((c) => `Contradiction (${c.subject}): ${c.findingA} vs. ${c.findingB}`),
    ];
    if (uncertaintiesAndContradictions.length === 0) {
      uncertaintiesAndContradictions.push(
        "Automated proxies cannot measure subjective game feel, audio punch, or bullet readability — blind human A/B playtesting is required.",
      );
    }

    const nextExperimentsToInvestigate: string[] = [
      ...memory.unexploredHypotheses
        .filter((h) => h.gameId === checkpoint.gameId)
        .slice(0, 4)
        .map(
          (h) => `[${h.mode}/${h.category}] ${h.title}: ${h.expectedHumanExperience}`,
        ),
      ...memory.openResearchQuestions
        .filter((q) => q.gameId === checkpoint.gameId && q.status === "open")
        .slice(0, 3)
        .map((q) => `Open Question: ${q.question}`),
    ];

    const playableVariants = checkpoint.curatedVariants.slice(0, 5);

    const summary = `Phase 6 ${checkpoint.mode.toUpperCase()} session ${checkpoint.sessionId} completed ${checkpoint.iterations.length} iteration(s) (${checkpoint.usage.totalRunsExecuted} runs, ${(checkpoint.usage.elapsedMs / 1000).toFixed(1)}s, status=${checkpoint.status}). Holdout-confirmed: ${confirmed.length} | Holdout-inconclusive: ${inconclusive.length} | Rejected: ${rejected.length} | Distinct playable variants curated: ${playableVariants.length}.`;

    const mdPath = path.join(this.reportsDir, `${id}.md`);
    const report: PeriodicResearchReport = {
      id,
      sessionId: checkpoint.sessionId,
      gameId: checkpoint.gameId,
      mode: checkpoint.mode,
      createdAt,
      status: checkpoint.status === "cancelled" ? "cancelled" : "completed",
      summary,
      discoveries,
      mechanicInteractions: sessionInteractions,
      revisitedIdeas,
      uncertaintiesAndContradictions,
      nextExperimentsToInvestigate,
      playableVariants,
      markdownPath: mdPath,
    };

    await writeFile(
      path.join(this.reportsDir, `${id}.json`),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
    await writeFile(mdPath, formatReportMarkdown(report), "utf8");
    return report;
  }

  async list(): Promise<PeriodicResearchReport[]> {
    try {
      const files = await readdir(this.reportsDir);
      const out: PeriodicResearchReport[] = [];
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const raw = await readFile(path.join(this.reportsDir, f), "utf8");
        out.push(JSON.parse(raw) as PeriodicResearchReport);
      }
      out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return out;
    } catch {
      return [];
    }
  }
}

function formatReportMarkdown(r: PeriodicResearchReport): string {
  const lines: string[] = [
    `# Fun Engine — Periodic Research Report (${r.mode.toUpperCase()})`,
    "",
    `- **Report ID:** \`${r.id}\``,
    `- **Session ID:** \`${r.sessionId}\``,
    `- **Game:** \`${r.gameId}\``,
    `- **Status:** ${r.status}`,
    `- **Generated:** ${r.createdAt}`,
    "",
    `> ${r.summary}`,
    "",
    "## What Fun Engine Discovered",
    ...r.discoveries.map((d) => `- ${d}`),
    "",
    "## Mechanic Interactions (Synergies & Antagonisms)",
    ...(r.mechanicInteractions.length > 0
      ? r.mechanicInteractions.map(
          (m) =>
            `- **${m.outcome.toUpperCase()}**: ${m.parentATitle} + ${m.parentBTitle} — ${m.explanation}`,
        )
      : ["- No multi-mechanic combinations tested in this session yet."]),
    "",
    "## Revisited Ideas",
    ...(r.revisitedIdeas.length > 0
      ? r.revisitedIdeas.map((x) => `- ${x}`)
      : ["- None triggered in this session."]),
    "",
    "## Uncertainties & Contradictory Findings",
    ...r.uncertaintiesAndContradictions.map((u) => `- ${u}`),
    "",
    "## Playable Distinct Variants for Human Evaluation",
    ...(r.playableVariants.length > 0
      ? r.playableVariants.map(
          (v) =>
            `- **${v.title}** (\`${v.experimentId}\`, niche: *${v.niche}*, ${v.holdoutConfirmed ? "Holdout Confirmed" : "Human Feel / Inconclusive"}): \`${JSON.stringify(v.parameterOverrides)}\` — ${v.whyDistinct}`,
        )
      : ["- No new distinct variants curated in this session."]),
    "",
    "## Recommended Next Experiments",
    ...(r.nextExperimentsToInvestigate.length > 0
      ? r.nextExperimentsToInvestigate.map((n) => `- ${n}`)
      : ["- Collect blind human A/B playtest feedback before running the next batch."]),
    "",
    "---",
    "*Production game files remain untouched. Human enjoyment is the ultimate evaluation criterion.*",
    "",
  ];
  return lines.join("\n");
}
