import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PLUGIN_SHELL_SUMMARY_VERSION,
  pluginListResponseSchema,
  pluginShellSummaryResponseSchema,
  sidebarBootstrapResponseSchema,
  systemAppUpdateStatusSchema,
  threadTimelineResponseSchema,
  toPluginShellSummary,
} from "@bb/server-contract";
import { afterAll, beforeAll, expect, it } from "vitest";

let worker: ChildProcess;
let origin: string;
let stateDirectory: string;
let output = "";

beforeAll(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), "bb-demo-worker-"));
  worker = spawn(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      "0",
      "--persist-to",
      stateDirectory,
    ],
    { env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  worker.stdout?.on("data", (chunk) => {
    output += chunk.toString();
  });
  worker.stderr?.on("data", (chunk) => {
    output += chunk.toString();
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && worker.exitCode === null) {
    const ready = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
    if (ready) {
      origin = ready[1];
      try {
        if ((await fetch(`${origin}/health`)).ok) return;
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Demo worker did not start: ${output}`);
}, 40_000);

afterAll(async () => {
  if (worker && worker.exitCode === null) {
    const closed = new Promise<void>((resolve) =>
      worker.once("close", () => resolve()),
    );
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(worker.pid), "/t", "/f"]);
    } else {
      worker.kill("SIGTERM");
    }
    await closed;
  }
  if (stateDirectory)
    await rm(stateDirectory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  expect(output).not.toContain("Uncaught");
});

it("serves the sample conversation in current contract shape", async () => {
  const bootstrap = sidebarBootstrapResponseSchema.parse(
    await (await fetch(`${origin}/api/v1/sidebar-bootstrap`)).json(),
  );
  expect(bootstrap.projects[0].threads).toHaveLength(3);
  const thread = bootstrap.projects[0].threads[0];
  const timeline = threadTimelineResponseSchema.parse(
    await (
      await fetch(`${origin}/api/v1/threads/${thread.id}/timeline`)
    ).json(),
  );
  expect(
    timeline.rows.some(
      (row) => row.kind === "conversation" && row.role === "assistant",
    ),
  ).toBe(true);
  const rpc = await fetch(
    `${origin}/api/v1/plugins/thread-list/rpc/listPreferences`,
    {
      method: "POST",
      body: "null",
      headers: { "content-type": "application/json" },
    },
  );
  expect(await rpc.json()).toEqual({ ok: true, result: { preferences: {} } });
  systemAppUpdateStatusSchema.parse(
    await (await fetch(`${origin}/api/v1/system/app-update`)).json(),
  );
}, 15_000);

it("serves the plugin shell summary as the projection of its plugin list", async () => {
  const listed = pluginListResponseSchema.parse(
    await (await fetch(`${origin}/api/v1/plugins`)).json(),
  );
  const summary = pluginShellSummaryResponseSchema.parse(
    await (await fetch(`${origin}/api/v1/plugins/shell-summary`)).json(),
  );
  expect(listed.plugins.length).toBeGreaterThan(0);
  expect(summary).toEqual({
    version: PLUGIN_SHELL_SUMMARY_VERSION,
    plugins: listed.plugins.map(toPluginShellSummary),
  });
});

it("keeps unsupported API and mutation requests out of the SPA fallback", async () => {
  for (const [path, method] of [
    ["/api/v1/not-a-route", "GET"],
    ["/api/v1/threads", "POST"],
    ["/", "POST"],
  ]) {
    const response = await fetch(new URL(path, origin), {
      method,
      headers: { "sec-fetch-mode": "navigate" },
    });
    expect(response.status).toBe(501);
    expect(await response.json()).toMatchObject({
      error: { code: "not_implemented" },
    });
  }
  expect((await fetch(`${origin}/ws`)).status).toBe(426);
});

it("isolates automatic sidebar preference writes by client and validates revisions and values", async () => {
  const key = "sidebar.hiddenFooterItems";
  const firstClient = {
    "cf-connecting-ip": "192.0.2.1",
    "content-type": "application/json",
  };
  const secondClient = { "cf-connecting-ip": "192.0.2.2" };
  const preferencesUrl = `${origin}/api/v1/preferences/ui`;
  const initial = await (
    await fetch(preferencesUrl, { headers: firstClient })
  ).json();
  expect(initial).toMatchObject({
    preferences: { [key]: { revision: 0, value: [] } },
  });
  const write = (expectedRevision: number, value: unknown) =>
    fetch(`${preferencesUrl}/${key}`, {
      method: "PUT",
      headers: firstClient,
      body: JSON.stringify({ expectedRevision, value }),
    });
  const changed = await write(0, ["thr_demo00000001"]);
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual({
    key,
    revision: 1,
    value: ["thr_demo00000001"],
  });
  const own = await (
    await fetch(preferencesUrl, { headers: firstClient })
  ).json();
  expect(own).toMatchObject({
    preferences: { [key]: { revision: 1, value: ["thr_demo00000001"] } },
  });
  const other = await (
    await fetch(preferencesUrl, { headers: secondClient })
  ).json();
  expect(other).toMatchObject({
    preferences: { [key]: { revision: 0, value: [] } },
  });
  expect((await write(0, [])).status).toBe(409);
  expect((await write(1, "invalid")).status).toBe(400);
});
