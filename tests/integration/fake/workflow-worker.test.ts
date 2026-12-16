import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removePathWithRetry } from "../helpers/remove-path.js";
import { buildWorkflowFixture } from "../helpers/workflow-fixture.js";
import {
  appCatalogSchema,
  appReadRepliesSchema,
  appUpdateSchema,
} from "@bb/domain/plugin-app-services";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { buildRetry } from "@bb/plugin-pilots/retry";
import fault from "../fixtures/retry-fault.js";
import { appServices } from "@bb/plugin-pilots/workflow-runs";
import { describeServices } from "@get-bb/plugin";
import worker from "../fixtures/workflow-worker.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness, type IntegrationHarness } from "../helpers/harness.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const pluginId = "workflow-worker-pilot";
const timeout = scaleTimeoutMs(15000);
const source = (body: string) =>
  `export const meta={name:"worker",description:"Installed test"};${body}`;

async function installedWorker(h: IntegrationHarness, withApp = false) {
  const request = createIntegrationFetch(h.server.localAuthorization);
  const { plugins, threads } = createNodeBbSdk({
    baseUrl: h.serverUrl,
    fetch: request,
  });
  const project = await createProjectFixture(h, { name: "Workflows" });
  const { thread, environment } = await createReadyHostThread(h, {
    projectId: project.id,
    workspace: { type: "unmanaged", path: h.repoDir },
  });
  const command = async (id: string, ...argv: string[]) => {
    const response = await request(
      h.serverUrl + "/api/v1/plugins/" + id + "/cli",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          argv: [...argv, "--json"],
          projectId: project.id,
          threadId: thread.id,
          cwd: h.repoDir,
        }),
      },
    );
    expect(response.status).toBe(200);
    const data = z
      .object({
        exitCode: z.number(),
        stdout: z.string(),
        stderr: z.string(),
      })
      .parse(await response.json());
    expect(data.exitCode, data.stderr + data.stdout).toBe(0);
    return data.stdout.trim();
  };
  const cli = (...args: string[]) => command(pluginId, ...args);
  const read = async (...args: string[]): Promise<unknown> =>
    JSON.parse(await cli(...args));
  const run = async (...args: string[]) =>
    z.object({ runId: z.string() }).parse(await read("run", ...args)).runId;
  const history = async (id: string) =>
    (await cli("history", id))
      .split("\n")
      .map((line): unknown => JSON.parse(line));
  const check = async (id: string, status: string, details: object = {}) =>
    vi.waitFor(
      async () => {
        const result = await read("status", id);
        expect(result).toMatchObject({
          status,
          notification: { outcome: "delivered", attemptCount: 1 },
          ...details,
        });
      },
      { timeout },
    );
  const running = async (id: string) => {
    const entry = await vi.waitFor(
      async () => {
        const rows = await history(id);
        const { childThreadId } = z
          .object({
            status: z.literal("running"),
            childThreadId: z.string(),
          })
          .parse(rows[1]);
        expect((await threads.get({ threadId: childThreadId })).status).toBe(
          "active",
        );
        return childThreadId;
      },
      { timeout },
    );
    return entry;
  };
  const root = h.server.config.dataDir;
  const dir = join(root, "worker");
  const old = join(root, "old-worker");
  const next = join(root, "next-worker");
  await buildWorkflowFixture(
    dir,
    pluginId,
    "workflow-worker-preview",
    undefined,
    withApp ? "preview" : undefined,
  );
  await buildWorkflowFixture(
    next,
    pluginId,
    "workflow-worker",
    worker.services,
    withApp ? describeServices(appServices) : undefined,
  );
  const enabled = (row: Awaited<ReturnType<typeof plugins.install>>) => {
    expect(row.status, row.statusDetail ?? "worker").toBe("running");
    expect(row.services).toEqual([
      { name: "workflow-worker", state: "running" },
    ]);
  };
  const copy = async (from: string, to: string) => {
    const app = join(from, "dist", "app.js");
    await cp(from, to, {
      recursive: true,
      errorOnExist: true,
      force: false,
      filter: (file) => file !== app,
    });
    if (withApp)
      await writeFile(join(to, "dist", "app.js"), await readFile(app), {
        flag: "wx",
      });
  };
  const swap = async (from: string) => {
    await plugins.disable({ pluginId });
    await removePathWithRetry(dir);
    await copy(from, dir);
    enabled(await plugins.enable({ pluginId }));
  };

  const install = async () => {
    enabled(await plugins.install({ source: "path:" + dir }));
    await copy(dir, old);
  };
  return {
    root,
    project,
    thread,
    request,
    environment,
    plugins,
    threads,
    command,
    read,
    run,
    history,
    check,
    running,
    enabled,
    install,
    upgrade: () => swap(next),
    rollback: () => swap(old),
  };
}

it(
  "runs stock workflow scripts, reuses completed results and recovers an interrupted installed worker",
  () =>
    withHarness(async (h) => {
      const {
        root,
        plugins,
        threads,
        command,
        read,
        run,
        history,
        check,
        running,
        enabled,
        install,
        upgrade,
        rollback,
      } = await installedWorker(h);
      const folder = join(h.repoDir, ".bb", "workflows");
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "named.js"),
        source('return await agent("review");'),
      );
      const script = source(
        'const result=await workflow("named");return result.includes("review");',
      );
      await install();
      await plugins.updateSettings({ pluginId, values: { maxActiveRuns: 1 } });
      expect(await read("validate", "--name", "named")).toMatchObject({
        valid: true,
      });
      const first = await run("--script", script);
      await check(first, "succeeded", {
        result: true,
        settings: { maxActiveRuns: 1 },
      });
      expect(await history(first)).toMatchObject([
        { id: first },
        { type: "call", source: "live", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      await upgrade();
      await check(first, "succeeded", { result: true });
      const second = await run("--script", script, "--resume", first);
      await check(second, "succeeded", {
        result: true,
        resumedFromRunId: first,
        settings: { maxActiveRuns: 1 },
      });
      expect(await history(second)).toMatchObject([
        { id: second },
        { type: "call", source: "cached", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      await plugins.updateSettings({ pluginId, values: { maxActiveRuns: 2 } });
      const fresh = await run("--script", script);
      await check(fresh, "succeeded", {
        result: true,
        settings: { maxActiveRuns: 2 },
      });
      expect(await history(fresh)).toMatchObject([
        { id: fresh },
        { type: "call", source: "live", status: "succeeded" },
        { totalCalls: 1 },
      ]);
      const retryDir = join(root, "retry");
      await buildRetry(retryDir, INTEGRATION_APP_VERSION);
      const retry = await plugins.install({ source: "path:" + retryDir });
      expect(retry.status, retry.statusDetail ?? "retry").toBe("running");
      const choose = (pluginId: string) =>
        plugins.experimental_useServiceProvider({
          contractId: RetryDecisions.id,
          pluginId,
        });
      await choose(retry.id);
      const faultDir = await buildWorkflowFixture(
        join(root, "refusal"),
        "retry-fault",
        "retry-fault",
        fault.services,
      );
      const refused = vi.fn();
      vi.stubGlobal("__bbTestWorkflowRefusal", refused);
      let failed: string;
      try {
        const broken = await plugins.install({ source: "path:" + faultDir });
        await choose(broken.id);
        failed = await run(
          "--script",
          source('return await agent("fail_turn:simulated");'),
        );
        await vi.waitFor(() => expect(refused).toHaveBeenCalled(), { timeout });
        const { childThreadId } = z
          .object({ childThreadId: z.string() })
          .parse((await history(failed))[1]);
        expect(await read("status", failed)).toMatchObject({
          status: "running",
          notification: { attemptCount: 0 },
        });
        const explain = async (): Promise<unknown> =>
          JSON.parse(await command(retry.id, "explain", childThreadId));
        await vi.waitFor(
          async () =>
            expect(await explain()).toMatchObject({
              diagnostic: {
                decision: { kind: "decline", reason: "not-retryable" },
              },
            }),
          { timeout },
        );
        await choose(retry.id);
        await check(failed, "failed");
        expect(await history(failed)).toMatchObject([
          { id: failed },
          { childThreadId, providerRetryAttempts: 0, status: "failed" },
          { totalCalls: 1 },
        ]);
        expect(await threads.queue.list({ threadId: childThreadId })).toEqual(
          [],
        );
        await plugins.disable({ pluginId: broken.id });
        await plugins.disable({ pluginId: retry.id });
      } finally {
        vi.unstubAllGlobals();
      }
      const held = await run(
        "--script",
        source('return await agent("hold_turn");'),
      );
      const original = await running(held);
      await plugins.disable({ pluginId });
      await vi.waitFor(
        async () =>
          expect((await threads.get({ threadId: original })).status).toBe(
            "idle",
          ),
        { timeout },
      );
      enabled(await plugins.enable({ pluginId }));
      const replacement = await running(held);
      expect(await read("status", held)).toMatchObject({
        notification: { attemptCount: 0 },
      });
      expect(replacement).not.toBe(original);
      expect(await read("stop", held)).toEqual({ runId: held, stopped: true });
      await check(held, "cancelled");
      expect(await read("stop", held)).toEqual({ runId: held, stopped: false });
      await rollback();
      await check(held, "cancelled");
      await check(fresh, "succeeded", { result: true });
      expect(await read("list")).toMatchObject([
        { id: held },
        { id: failed },
        { id: fresh },
        { id: second },
        { id: first },
      ]);
      await plugins.disable({ pluginId });
    }),
  scaleTimeoutMs(60000),
);

it(
  "keeps per-thread tools, skill selection and structured results across an installed worker upgrade",
  () =>
    withHarness(async (h) => {
      const {
        thread,
        environment,
        project,
        threads,
        running,
        history,
        read,
        check,
        install,
        upgrade,
        rollback,
      } = await installedWorker(h);
      const service = h.server.pluginTools;
      async function selection(threadId: string) {
        const current = await threads.get({ threadId });
        const result = await service.resolveAgentConfiguration({
          context: {
            thread: {
              id: threadId,
              title: current.title,
              parentThreadId: current.parentThreadId,
              sourceThreadId: current.sourceThreadId,
            },
            project: {
              id: project.id,
              name: "Workflows",
              kind: "standard",
              gitRemoteUrl: null,
            },
            host: { id: h.hostId, name: "Test host" },
            environment: {
              id: environment.id,
              name: null,
              path: h.repoDir,
              branchName: null,
              workspaceProvisionType: null,
            },
            provider: {
              id: current.providerId,
              model: "fake-model",
              capabilities: { supportsNativeUserQuestion: false },
            },
            origin: {
              kind: current.originKind,
              pluginId: current.originPluginId,
            },
          },
          skillIdsByPlugin: await h.server.pluginSkillIds(),
        });
        return {
          tools: result.tools
            .filter((item) => item.pluginId === pluginId)
            .map((item) => item.tool),
          skills: result.selectedSkillIdsByPlugin.get(pluginId),
          instructions: result.dynamicInstructions.find(
            (item) => item.pluginId === pluginId,
          )?.text,
        };
      }
      function bind(name: string, threadId: string) {
        const found = service.findAgentTool(name, threadId);
        if (!found || found.pluginId !== pluginId)
          throw Error("Missing tool: " + name);
        return async (input: unknown, success = true) => {
          const response = await service.invokeAgentTool({
            ...found,
            input,
            ctx: {
              threadId,
              projectId: project.id,
              callId: crypto.randomUUID(),
              signal: new AbortController().signal,
            },
          });
          const [{ text }] = z
            .array(z.object({ type: z.literal("inputText"), text: z.string() }))
            .length(1)
            .parse(response.contentItems);
          expect(response.success, text).toBe(success);
          return text;
        };
      }
      const schema = {
        type: "object",
        properties: { answer: { type: "number" } },
        required: ["answer"],
      };
      const script = source(
        'return await agent("hold_turn",{outputSchema:' +
          JSON.stringify(schema) +
          "});",
      );
      async function exercise() {
        const origin = await selection(thread.id);
        expect(origin).toMatchObject({
          tools: [{ name: "bb_workflow_run" }],
          skills: new Set(["workflows"]),
          instructions: expect.stringContaining("previewDirective"),
        });
        const run = bind("bb_workflow_run", thread.id);
        await run({ script, extra: 1 }, false);
        const started = z
          .object({ runId: z.string(), previewDirective: z.string() })
          .parse(JSON.parse(await run({ script })));
        const { runId } = started;
        expect(started.previewDirective).toBe(
          '::workflow-preview{run="' + runId + '"}',
        );
        const child = await running(runId);
        const active = await selection(child);
        expect(active).toMatchObject({
          tools: [
            {
              name: "bb_workflow_result",
              presentation: { suppress: true },
              inputSchema: {
                type: "object",
                properties: { value: schema },
                required: ["value"],
                additionalProperties: false,
              },
            },
          ],
          skills: new Set(),
          instructions: expect.stringContaining("Required schema:"),
        });
        const submit = bind("bb_workflow_result", child);
        expect(await submit({ value: { answer: "wrong" } }, false)).toContain(
          "Correct it and retry",
        );
        expect(await selection(child)).toEqual(active);
        const value = { answer: 42 };
        expect(JSON.parse(await submit({ value }))).toEqual({ accepted: true });
        await check(runId, "succeeded", { result: value });
        expect(await history(runId)).toMatchObject([
          { id: runId },
          { childThreadId: child, status: "succeeded" },
          { totalCalls: 1 },
        ]);
        expect(await selection(child)).toMatchObject({
          tools: [],
          skills: new Set(),
          instructions: expect.stringContaining("already terminal"),
        });
        expect(await selection(thread.id)).toEqual(origin);
        return { origin, active, run, runId };
      }
      await install();
      const before = await exercise();
      await upgrade();
      expect(await before.run({ script }, false)).toContain(
        "reloaded or disabled",
      );
      const after = await exercise();
      expect(after.origin).toEqual(before.origin);
      expect(after.active).toEqual(before.active);
      await rollback();
      expect(await after.run({ script }, false)).toContain(
        "reloaded or disabled",
      );
      expect(await selection(thread.id)).toEqual(before.origin);
      expect(await read("list")).toMatchObject([
        { id: after.runId },
        { id: before.runId },
      ]);
    }),
  scaleTimeoutMs(60000),
);

it(
  "projects installed run progress by origin thread and rejects stale or cross-thread stops",
  () =>
    withHarness(async (h) => {
      const {
        thread,
        plugins,
        request,
        install,
        upgrade,
        rollback,
        run,
        running,
        check,
      } = await installedWorker(h, true);
      const id = thread.id;
      const oldView = (runId: string | null) =>
        plugins.callRpc({
          pluginId,
          method: "workflowRunView",
          input: { threadId: id, runId },
          outputSchema: z.unknown(),
        });
      await install();
      async function appBundle() {
        const row = (await plugins.list()).plugins.find(
          (item) => item.id === pluginId,
        );
        const bundle = row?.app.bundle;
        if (!bundle?.compatible)
          throw Error("Expected the installed Workflow UI");
        const response = await request(h.serverUrl + bundle.jsUrl);
        expect(response.status).toBe(200);
        const source = await response.text();
        for (const id of [
          "workflow-status",
          "workflow-run",
          "workflow-preview",
        ])
          expect(source).toContain(id);
        return bundle;
      }
      const preview = await appBundle();
      expect(preview.jsUrl).not.toContain("bb_services=1");
      const previous = await run("--script", source('return "cached";'));
      await check(previous, "succeeded");
      const expected = await oldView(previous);
      expect(expected).toMatchObject({
        run: { id: previous, resultAvailable: true },
      });
      await upgrade();
      const current = await appBundle();
      expect(current.jsUrl).toContain("bb_services=1");
      expect(current.hash).not.toBe(preview.hash);
      const post = (body: object, signal?: AbortSignal) =>
        request(h.serverUrl + "/api/v1/plugins/services/apps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal,
        });
      const catalog = appCatalogSchema.parse(
        await (await post({ kind: "describe" })).json(),
      );
      const app = catalog.find((item) => item.pluginId === pluginId);
      expect(app?.declaration.serviceManifest).toEqual(
        describeServices(appServices),
      );
      expect(app?.servers).toMatchObject([
        { providerId: pluginId, contract: { id: "workflows/runs" } },
      ]);
      const { binding } = app!.servers[0];
      const reads = async (runId: string, threadId = id) => {
        const response = await post({
          kind: "state",
          reads: [
            { binding, key: "active", member: "active", args: [threadId] },
            {
              binding,
              key: "latest",
              member: "view",
              args: [threadId, { runId: null }],
            },
            {
              binding,
              key: "detail",
              member: "view",
              args: [threadId, { runId }],
            },
          ],
        });
        expect(response.status).toBe(200);
        return appReadRepliesSchema.parse(await response.json());
      };
      expect(await reads(previous)).toEqual([
        { key: "active", data: { runs: [] } },
        { key: "latest", data: expected },
        { key: "detail", data: expected },
      ]);
      const stop = (...args: unknown[]) =>
        post({ kind: "method", binding, member: "stop", args });
      const started = await run(
        "--script",
        source('return await agent("hold_turn");'),
      );
      const child = await running(started);
      const activeRun = {
        id: started,
        status: "running",
        unphasedCalls: [{ childThreadId: child }],
      };
      expect(await reads(started)).toMatchObject([
        { data: { runs: [activeRun] } },
        { data: { run: activeRun } },
        { data: { run: activeRun } },
      ]);
      expect((await reads(previous))[2]).toEqual({
        key: "detail",
        data: expected,
      });
      expect(await reads(started, child)).toMatchObject([
        { data: { runs: [] } },
        { data: { run: null } },
        { error: expect.stringContaining("not available in this thread") },
      ]);
      await expect(
        plugins.experimental_callService({
          contractId: "workflows/runs",
          providerId: pluginId,
          member: "stop",
          id,
          input: { runId: started },
        }),
      ).rejects.toThrow();
      for (const args of [
        [child, { runId: started }],
        [id, { runId: null }],
        [id, { runId: started, threadId: child }],
        [id, { runId: "missing" }],
      ])
        expect((await stop(...args)).status).toBe(422);
      expect((await reads(started))[0]).toMatchObject({
        data: { runs: [activeRun] },
      });
      const targets = ["active", "view"].map((member) => ({ binding, member }));
      const response = await post(
        { kind: "watch", targets },
        AbortSignal.timeout(timeout),
      );
      expect(response.status).toBe(200);
      const reader = response
        .body!.pipeThrough(new TextDecoderStream())
        .getReader();
      let buffer = "";
      async function next() {
        while (!buffer.includes("\n")) {
          const item = await reader.read();
          if (item.done) throw Error("Unexpected end of run updates");
          buffer += item.value;
        }
        const end = buffer.indexOf("\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return appUpdateSchema.parse(JSON.parse(line));
      }
      try {
        expect(await next()).toEqual({ kind: "ready" });
        const stopped = await stop(id, { runId: started });
        expect(stopped.status).toBe(200);
        expect(await stopped.json()).toMatchObject({
          result: { stopped: true, run: { id: started, status: "cancelled" } },
        });
        for (const target of targets)
          expect(await next()).toEqual({
            kind: "update",
            ...target,
            value: id,
          });
      } finally {
        await reader.cancel();
      }
      await check(started, "cancelled");
      const again = await stop(id, { runId: started });
      expect(await again.json()).toMatchObject({ result: { stopped: false } });
      const terminal = await reads(started);
      expect(terminal).toMatchObject([
        { data: { runs: [] } },
        { data: { run: { id: started, status: "cancelled" } } },
        { data: { run: { id: started, status: "cancelled" } } },
      ]);
      await rollback();
      expect((await appBundle()).hash).toBe(preview.hash);
      expect((await stop(id, { runId: started })).status).toBe(422);
      expect(terminal[2]).toEqual({
        key: "detail",
        data: await oldView(started),
      });
      expect(await oldView(previous)).toEqual(expected);
    }),
  scaleTimeoutMs(60000),
);
