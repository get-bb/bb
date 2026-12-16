import { setTimeout as waitForRequeueWindow } from "node:timers/promises";
import { join } from "node:path";
import { rename } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { createNodeBbSdk } from "@bb/sdk";
import { buildConcurrency } from "@bb/plugin-pilots/concurrency";
import { z } from "zod";
import { expect, it, vi } from "vitest";
import { createIntegrationFetch } from "../helpers/fetch.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { withHarness, type IntegrationHarness } from "../helpers/harness.js";
import {
  createProjectFixture,
  createReadyHostThread,
  createReadyReuseThread,
} from "../helpers/fixtures.js";
import { getThreadEvents, sendTextMessage } from "../helpers/api.js";
import { waitForThreadStatus } from "../helpers/assertions.js";
import { countTurnEvents } from "../helpers/thread-diagnostics.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const pluginId = "concurrency-limit-pilot";
const contractId = "concurrency-limit/limits";
const view = z.object({
  globalLimit: z.number().nullable(),
  hostOverrides: z.array(z.object({ hostId: z.string(), limit: z.number() })),
  hosts: z.array(
    z.object({
      id: z.string(),
      availableParallelism: z.number().nullable(),
      automaticLimit: z.number(),
      effectiveLimit: z.number(),
      override: z.number().nullable(),
    }),
  ),
});
const timeout = scaleTimeoutMs(15000);
async function setup(h: IntegrationHarness, kind: "preview" | "services") {
  const root = h.server.config.dataDir;
  const path = join(root, "capacity");
  const request = createIntegrationFetch(h.server.localAuthorization);
  const { plugins, threads } = createNodeBbSdk({
    baseUrl: h.serverUrl,
    fetch: request,
  });
  await buildConcurrency(path, INTEGRATION_APP_VERSION, kind);
  const row = await plugins.install({ source: "path:" + path });
  expect(row.status, row.statusDetail ?? kind).toBe("running");
  expect(row.services).toEqual([
    { name: "capacity-detector", state: "running" },
  ]);
  expect(row.app.bundle?.compatible).toBe(true);
  const project = await createProjectFixture(h, { name: "Capacity" });
  const { thread, environment } = await createReadyHostThread(h, {
    projectId: project.id,
    workspace: { type: "unmanaged", path: h.repoDir },
  });
  const counts = async (id = thread.id) => {
    const events = await getThreadEvents(h.api, id);
    return {
      started: countTurnEvents(events, "turn/started"),
      completed: countTurnEvents(events, "turn/completed"),
    };
  };
  const queue = (threadId = thread.id) =>
    threads.queuedMessages.list({ threadId });
  const read = async () =>
    view.parse(
      await plugins.experimental_callService({
        contractId,
        member: "configuration",
      }),
    );
  return {
    plugins,
    thread,
    counts,
    queue,
    root,
    path,
    read,
    row,
    sibling: () =>
      createReadyReuseThread(h, {
        environmentId: environment.id,
        projectId: project.id,
      }),
    preview: () =>
      plugins.callRpc({
        pluginId,
        method: "getConfiguration",
        outputSchema: view,
      }),
    update: async (input: {
      globalLimit: number | null;
      hostOverrides: Array<{ hostId: string; limit: number }>;
    }) =>
      view.parse(
        await plugins.experimental_callService({
          contractId,
          member: "update",
          input,
        }),
      ),
    async cli(...argv: string[]) {
      const response = await request(
        h.serverUrl + "/api/v1/plugins/" + pluginId + "/cli",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ argv }),
        },
      );
      expect(response.status).toBe(200);
      return z
        .object({
          exitCode: z.number(),
          stdout: z.string(),
          stderr: z.string(),
        })
        .parse(await response.json());
    },
    async held(reason: string, threadId = thread.id) {
      await vi.waitFor(
        async () => {
          const rows = await queue(threadId);
          expect(rows).toHaveLength(1);
          expect(rows[0]?.waitingOn).toEqual({
            kind: "plugin",
            pluginId,
            reason,
          });
        },
        { timeout },
      );
    },
    async released(
      before: { started: number; completed: number },
      id = thread.id,
    ) {
      await vi.waitFor(
        async () => {
          expect(await counts(id)).toEqual({
            started: before.started + 1,
            completed: before.completed + 1,
          });
          expect(await queue(id)).toEqual([]);
        },
        { timeout },
      );
    },
  };
}

it("holds and releases each turn exactly once under both installed policies and restores the preview configuration", () =>
  withHarness(async (h) => {
    const f = await setup(h, "preview");
    const { hostId } = h;
    await vi.waitFor(
      async () =>
        expect((await f.preview()).hosts[0]?.availableParallelism).toBe(
          availableParallelism(),
        ),
      { timeout },
    );
    const invalid = await f.cli("global", "-1", "--json");
    const unknown = await f.cli("host", "unknown", "--json");
    expect(invalid.exitCode).not.toBe(0);
    expect(unknown.exitCode).not.toBe(0);
    const help = await f.cli("host", "--help");
    const old = join(f.root, "preview");
    for (const generation of ["preview", "services"] as const) {
      if (generation === "services") {
        const saved = await f.preview();
        const status = await f.cli("status", "--json");
        await f.plugins.disable({ pluginId });
        await rename(f.path, old);
        await buildConcurrency(f.path, INTEGRATION_APP_VERSION);
        const active = await f.plugins.enable({ pluginId });
        expect(active.status, active.statusDetail ?? generation).toBe(
          "running",
        );
        expect(active.services).toEqual(f.row.services);
        expect(active.app.bundle?.jsUrl).toContain("bb_services=1");
        expect(await f.read()).toEqual(saved);
        expect(await f.cli("status", "--json")).toEqual(status);
        expect(await f.cli("global", "-1", "--json")).toEqual(invalid);
        expect(await f.cli("host", "unknown", "--json")).toEqual(unknown);
        expect(await f.cli("host", "--help")).toEqual(help);
      }
      const before = await f.counts();
      expect((await f.cli("host", hostId, "0")).exitCode).toBe(0);
      expect((await f.cli("global", "0")).exitCode).toBe(0);
      await sendTextMessage(h.api, f.thread.id, {
        text: "held by " + generation,
      });
      await f.held("0 of 0 running on all hosts");
      const id = (await f.queue())[0]!.id;
      expect((await f.cli("global", "unlimited")).exitCode).toBe(0);
      const { name } = z
        .object({ name: z.string() })
        .parse(JSON.parse((await f.cli("host", hostId, "--json")).stdout));
      await f.held("0 of 0 running on host " + name);
      expect((await f.queue())[0]!.id).toBe(id);
      expect(await f.counts()).toEqual(before);
      await waitForRequeueWindow(1001);
      if (generation === "preview") {
        expect((await f.cli("host", hostId, "1")).exitCode).toBe(0);
      } else {
        const first = { hostId, limit: 1 };
        await expect(
          f.update({ globalLimit: null, hostOverrides: [first, first] }),
        ).rejects.toThrow();
        expect((await f.read()).hosts[0]?.effectiveLimit).toBe(0);
        expect((await f.queue())[0]!.id).toBe(id);
        await f.update({ globalLimit: 2, hostOverrides: [first] });
      }
      await f.released(before);
    }
    const final = await f.read();
    expect(final.globalLimit).toBe(2);
    await f.plugins.disable({ pluginId });
    await rename(f.path, join(f.root, "services"));
    await rename(old, f.path);
    expect((await f.plugins.enable({ pluginId })).status).toBe("running");
    expect(await f.preview()).toEqual(final);
  }));

it("detects real machine capacity and rechecks once the running thread goes idle", () =>
  withHarness(async (h) => {
    const f = await setup(h, "services");
    await vi.waitFor(
      async () => {
        expect((await f.read()).hosts).toEqual([
          {
            id: h.hostId,
            availableParallelism: availableParallelism(),
            automaticLimit: availableParallelism(),
            effectiveLimit: availableParallelism(),
            override: null,
          },
        ]);
      },
      { timeout },
    );
    const other = (await f.sibling()).thread;
    const before = await f.counts(other.id);
    await f.update({ globalLimit: 1, hostOverrides: [] });
    await sendTextMessage(h.api, f.thread.id, {
      text: "delay:3000 keep one busy",
    });
    await waitForThreadStatus(h.api, f.thread.id, "active", timeout);
    await sendTextMessage(h.api, other.id, { text: "free on idle" });
    await f.held("1 of 1 running on all hosts", other.id);
    await f.released(before, other.id);
  }));
