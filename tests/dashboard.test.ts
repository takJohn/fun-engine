import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  FileExperimentStore,
  startDashboardServer,
} from "../src/index.js";

test("Local dashboard serves UI and /api/experiments JSON", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "fun-engine-dash-"));
  const store = new FileExperimentStore(dataDir);
  const srv = await startDashboardServer({
    port: 0,
    dataDir,
    store,
  });

  try {
    const htmlRes = await fetch(srv.url);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes("FUN ENGINE"));

    // Verify rendered browser <script> parses cleanly with zero JS syntax errors
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, "Expected inline <script> block in dashboard HTML");
    assert.doesNotThrow(() => new Function(scriptMatch[1]!));

    const apiRes = await fetch(`${srv.url}api/experiments`);
    assert.equal(apiRes.status, 200);
    const list = (await apiRes.json()) as unknown[];
    assert.deepEqual(list, []);
  } finally {
    await srv.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
