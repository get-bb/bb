import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { buildRetry } from "@bb/plugin-pilots/retry";
import type { WorkflowHandoff } from "@bb/plugin-pilots/workflow-handoff";
import { archiveThread } from "@bb/db";
import { createNodeBbSdk } from "@bb/sdk";
import { expect, it, vi } from "vitest";
import type { WorkflowStore } from "../fixtures/workflow-store.js";
import worker from "../fixtures/workflow-handoff.js";
import fault from "../fixtures/retry-fault.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { withHarness } from "../helpers/harness.js";
import { rateLimitFixture } from "../helpers/retry.js";
import { scaleTimeoutMs } from "../helpers/time.js";

async function build(
  root: string,
  entry: "workflow-handoff" | "retry-fault" | "workflow-store-preview",
) {
  const preview = entry === "workflow-store-preview";
  const id = preview ? "workflow-handoff" : entry;
  const dir = join(root, entry);
  const pkg = {
    name: "bb-plugin-" + id,
    version: "1.0.0",
    type: "module",
    bb: {
      name: id,
      branding: { icon: "Workflow" },
      description: "Handoff fixture",
      server: "./dist/server.js",
    },
  };
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected a workspace toolchain");
    },
  });
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    validatedConfig: {
      serverEntry: join(import.meta.dirname, "../fixtures", entry + ".ts"),
      packageName: pkg.name,
      pluginVersion: pkg.version,
    },
    ...(preview
      ? {}
      : {
          serviceManifest: (id === "workflow-handoff" ? worker : fault)
            .services,
        }),
    hostProvidedZod: false,
  });
  return dir;
}

it("recovers and cancels the same workflow in the installed preview store and service store", () =>
  withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const { plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const stores: WorkflowStore[] = [];
    vi.stubGlobal("__bbTestWorkflowStore", (store: WorkflowStore) =>
      stores.push(store),
    );
    vi.stubGlobal("__bbTestWorkflowHandoff", () => {});
    try {
      const dir = await build(root, "workflow-store-preview");
      const next = await build(root, "workflow-handoff");
      const previous = join(root, "previous");
      const row = await plugins.install({ source: "path:" + dir });
      expect(row.status, row.statusDetail ?? "preview").toBe("running");
      const pluginId = row.id;
      const replace = async (saved: string, source: string) => {
        await plugins.disable({ pluginId });
        await rename(dir, saved);
        await rename(source, dir);
        const result = await plugins.enable({ pluginId });
        expect(result.status, result.statusDetail ?? source).toBe("running");
      };
      const original = stores[0]!;
      const first = original.create();
      expect(original.claim()?.id).toBe(first.id);
      const second = original.create();
      expect(original.claim()).toBeNull();
      await replace(previous, next);
      expect(() => original.read(first.id)).toThrow();
      const current = stores[1]!;
      expect(current.read(first.id).status).toBe("running");
      expect(current.claim()).toBeNull();
      expect(current.recover()).toEqual([]);
      expect(current.read(first.id).status).toBe("queued");
      expect(current.cancel(first.id)).toBe(true);
      expect(current.cancel(first.id)).toBe(false);
      expect(current.claim()?.id).toBe(second.id);
      await replace(next, previous);
      expect(() => current.read(first.id)).toThrow();
      expect(() => current.cancel(second.id)).toThrow();
      const restored = stores[2]!;
      expect(restored.read(first.id).status).toBe("cancelled");
      expect(restored.read(second.id)).toMatchObject({
        status: "running",
        settingsJson: second.settingsJson,
      });
      expect(restored.recover()).toEqual([]);
      expect(restored.claim()?.id).toBe(second.id);
      expect(restored.cancel(second.id)).toBe(true);
      expect(stores).toHaveLength(3);
    } finally {
      vi.unstubAllGlobals();
    }
  }));

it("keeps the installed Workflows handoff active across retry refusal, withdrawal and replacement", () =>
  withHarness(async (h) => {
    const root = h.server.config.dataDir;
    const { plugins, threads } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const fail = await rateLimitFixture(h);
    const installed = async (path: string) => {
      const row = await plugins.install({ source: "path:" + path });
      expect(row.status, row.statusDetail ?? row.id).toBe("running");
      return row.id;
    };
    const stops = vi.fn();
    const starts = vi.fn(
      (_handoff: WorkflowHandoff, _settings: () => Record<string, number>) =>
        stops,
    );
    const refused = vi.fn();
    vi.stubGlobal("__bbTestWorkflowRefusal", refused);
    vi.stubGlobal("__bbTestWorkflowHandoff", starts);
    try {
      const workflow = await installed(await build(root, "workflow-handoff"));
      const activation = starts.mock.calls[0];
      if (!activation) throw Error("Expected installed Workflows reader");
      const [handoff, settings] = activation;
      const defaults = settings();
      expect(defaults).toEqual({
        maxActiveRuns: 4,
        maxConcurrentAgents: 8,
        maxAgentCalls: 100,
        totalRunTimeoutMs: 86400000,
        retentionDays: 7,
        maxNotificationBytes: 16384,
      });
      const update = (values: Record<string, number | null>) =>
        plugins.updateSettings({ pluginId: workflow, values });
      expect(
        (await plugins.getSettings({ pluginId: workflow })).values,
      ).toEqual(defaults);
      await expect(update({ maxActiveRuns: 3.5 })).rejects.toThrow(
        "whole number",
      );
      await expect(
        update({ maxActiveRuns: 5, maxConcurrentAgents: 65 }),
      ).rejects.toThrow("1 through 64");
      expect(settings()).toEqual(defaults);
      await update({ maxActiveRuns: 32, retentionDays: 1 });
      expect(settings()).toEqual({
        ...defaults,
        maxActiveRuns: 32,
        retentionDays: 1,
      });
      await update({ maxActiveRuns: null, retentionDays: null });
      expect(settings()).toEqual(defaults);
      const check = (threadId: string, now = 1) =>
        handoff.read({ threadId, now, failedAt: 0 });
      const waiting = fail(8).threadId;
      expect(await check(waiting)).toEqual({ kind: "re-run" });
      expect(await check("no-such-thread")).toEqual({ kind: "re-run" });
      const dir = join(root, "retry");
      await buildRetry(dir, INTEGRATION_APP_VERSION);
      const pluginId = await installed(dir);
      expect(await check(waiting)).toEqual({ kind: "wait" });
      expect(await check(waiting, 60000)).toEqual({ kind: "re-run" });
      const abort = new AbortController();
      const cancelled = expect(
        handoff.wait(waiting, abort.signal),
      ).rejects.toThrow("Workflow cancelled");
      abort.abort();
      await cancelled;
      archiveThread(h.db, h.hub, waiting);
      expect(await check(waiting)).toEqual({ kind: "re-run" });
      const declined = fail(8).threadId;
      const queued = fail(1).threadId;
      const deadline = () => AbortSignal.timeout(scaleTimeoutMs(15000));
      expect(await handoff.wait(declined, deadline())).toEqual({
        kind: "give-up",
        reason: "beyond-maximum-wait",
      });
      const keep = {
        kind: "stand-down",
        reason: "a retry (Rate limited) is queued in thread " + queued,
      };
      expect(await handoff.wait(queued, deadline())).toEqual(keep);
      const rows = await threads.queue.list({ threadId: queued });
      expect(rows).toHaveLength(1);
      await plugins.disable({ pluginId });
      expect(await check(declined)).toEqual({ kind: "re-run" });
      expect(await check(queued)).toEqual(keep);
      const choice = (pluginId: string) =>
        plugins.experimental_useServiceProvider({
          contractId: RetryDecisions.id,
          pluginId,
        });
      const broken = await plugins.install({
        source: "path:" + (await build(root, "retry-fault")),
      });
      expect(broken.status).toBe("degraded");
      expect(broken.statusDetail).toContain("Missing selected provider");
      expect(await check(declined)).toEqual({ kind: "re-run" });
      await choice(broken.id);
      await expect(check(declined)).rejects.toThrow(
        "Decision reader unavailable",
      );
      expect(refused).toHaveBeenCalledOnce();
      const resumed = handoff.wait(declined, deadline());
      await vi.waitFor(
        () => expect(refused.mock.calls.length).toBeGreaterThan(1),
        { timeout: scaleTimeoutMs(5000) },
      );
      await plugins.disable({ pluginId: broken.id });
      expect(await resumed).toEqual({ kind: "re-run" });
      await plugins.enable({ pluginId });
      await choice(pluginId);
      expect(await check(declined)).toEqual({
        kind: "give-up",
        reason: "beyond-maximum-wait",
      });
      expect(await check(queued)).toEqual(keep);
      expect(await threads.queue.list({ threadId: queued })).toEqual(rows);
      expect(starts).toHaveBeenCalledOnce();
      expect(stops).not.toHaveBeenCalled();
      await plugins.disable({ pluginId: workflow });
      expect(stops).toHaveBeenCalledOnce();
      expect(settings).toThrow();
      await expect(check(queued)).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  }));
