import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createOverheatDescriptor,
  extractOverheatIndicators,
  GAME_DESIGN_KNOWLEDGE_BASE,
  KnowledgeBaseRetriever,
  MockLLMProvider,
  PanelStore,
  SpecialistDesignPanel,
} from "../src/index.js";

test("KnowledgeBaseRetriever covers all core frameworks and retrieves domain-relevant principles", () => {
  const frameworks = new Set(
    GAME_DESIGN_KNOWLEDGE_BASE.map((p) => p.framework),
  );
  assert.ok(frameworks.size >= 8);

  const retriever = new KnowledgeBaseRetriever();
  const feelHits = retriever.retrieve({
    query: "hitstop screen shake audio feedback responsiveness",
    domain: "game_feel",
    topK: 3,
  });
  assert.equal(feelHits.length, 3);
  assert.ok(
    feelHits.some((h) => h.principle.framework.includes("Steve Swink")),
  );

  const genreHits = retriever.retrieve({
    query: "bullet readability graze bullet cancel overheat mech",
    domain: "genre",
    genre: "shmup",
    topK: 3,
  });
  assert.ok(
    genreHits.some((h) => h.principle.framework.includes("Arcade Shmup")),
  );
});

test("SpecialistDesignPanel convenes 4 independent RAG-grounded specialists and preserves disagreements", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-panel-"));
  try {
    const indicators = extractOverheatIndicators({ runs: [], populations: [] });
    const panel = new SpecialistDesignPanel({
      defaultProvider: new MockLLMProvider(),
    });

    const report = await panel.convene({
      game: createOverheatDescriptor({
        type: "url",
        url: "https://takjohn.github.io/overheat/",
      }),
      genre: "shmup",
      targetType: "experiment",
      targetId: "exp-test-1",
      targetTitle: "Snappier Post-Special Recovery (-25% Lockout)",
      parameterOverrides: { lockoutDurationMult: 0.75 },
      indicators,
      runs: [],
      populations: [],
    });

    assert.equal(report.specialists.length, 4);
    assert.ok(report.provisionalNotice.includes("PROVISIONAL"));
    assert.deepEqual(
      report.specialists.map((s) => s.roleId),
      [
        "game_design_critic",
        "game_feel_specialist",
        "player_experience_critic",
        "genre_specialist",
      ],
    );

    for (const spec of report.specialists) {
      assert.ok(spec.citedPrinciples.length >= 2);
      assert.ok(spec.observedEvidence.length > 0);
      assert.ok(spec.provisionalEnjoymentAssessment.length > 20);
      assert.ok(spec.uncertainty.reasons.length > 0);
    }

    const store = new PanelStore(dataDir);
    await store.save(report);
    const listed = await store.list();
    assert.equal(listed.length, 1);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
