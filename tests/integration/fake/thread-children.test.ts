import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { createNodeBbSdk } from "@bb/sdk";
import type { ServiceClient } from "@get-bb/plugin";
import type { Threads } from "@get-bb/plugin/threads";
import { it, expect, vi } from "vitest";
import entry from "../fixtures/thread-children.js";
import { INTEGRATION_APP_VERSION } from "../helpers/builtin-plugin-fixture.js";
import { createIntegrationFetch } from "../helpers/fetch.js";
import {
  createProjectFixture,
  createReadyHostThread,
} from "../helpers/fixtures.js";
import { withHarness } from "../helpers/harness.js";
import { rateLimitFixture } from "../helpers/retry.js";
import { scaleTimeoutMs } from "../helpers/time.js";

const timeout = scaleTimeoutMs(15000);
type Client = ServiceClient<typeof Threads>;
type Outcome = import("valibot").InferOutput<
  typeof Threads.members.settled.input
>;
type Instance = { client: Client; events: Outcome[] };
async function build(root: string, id: string) {
  const dir = join(root, id);
  const pkg = {
    name: "bb-plugin-" + id,
    version: "1.0.0",
    type: "module",
    bb: {
      name: id,
      description: "Installed thread child caller",
      branding: { icon: "Workflow" },
      server: "./dist/server.js",
    },
  };
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected workspace toolchain");
    },
  });
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    validatedConfig: {
      serverEntry: join(import.meta.dirname, "../fixtures/thread-children.ts"),
      packageName: pkg.name,
      pluginVersion: pkg.version,
    },
    serviceManifest: entry.services,
  });
  return dir;
}

it("attributes children and sends to the installed caller and projects settled outcomes", () =>
  withHarness(async (h) => {
    const { threads, plugins } = createNodeBbSdk({
      baseUrl: h.serverUrl,
      fetch: createIntegrationFetch(h.server.localAuthorization),
    });
    const project = await createProjectFixture(h, { name: "Thread children" });
    const { thread, environment } = await createReadyHostThread(h, {
      projectId: project.id,
      workspace: { type: "unmanaged", path: h.repoDir },
    });
    const owner = "child-owner",
      other = "other-owner";
    const instances = new Map<string, Instance>();
    vi.stubGlobal(
      "__bbThreadChildren",
      (id: string, client: Client, events: Outcome[]) =>
        instances.set(id, { client, events }),
    );
    async function install(id: string) {
      const dir = await build(h.server.config.dataDir, id);
      const row = await plugins.install({ source: "path:" + dir });
      expect(row.status, row.statusDetail ?? id).toBe("running");
      return instances.get(id)!;
    }
    try {
      const { client, events } = await install(owner);
      const peer = await install(other);
      const defaults = await client.defaults(thread.id);
      expect(defaults).toEqual({
        model: "fake-model",
        reasoningLevel: "medium",
        permissionMode: expect.any(String),
      });
      if (!defaults) throw Error("Missing defaults");
      const metadata = {
        source: thread.id,
        run: "run",
        nested: { attempt: 1 },
        constructor: "saved",
      };
      const page = { limit: 100, offset: 0 };
      const input = {
        ...defaults,
        metadata,
        projectId: project.id,
        environmentId: environment.id,
        providerId: "fake",
        prompt: "first worker",
        title: "Child",
      };
      for (const invalid of [new Date(), ["not", "an", "object"]]) {
        await expect(
          Reflect.apply(client.spawnChild, undefined, [
            thread.id,
            { ...input, metadata: invalid },
          ]),
        ).rejects.toThrow("plain JSON");
      }
      const malformed = { ...input, originPluginId: other };
      await expect(client.spawnChild(thread.id, malformed)).rejects.toThrow();
      await expect(
        client.spawnChild(thread.id, {
          ...input,
          metadata: { value: "x".repeat(256 * 1024) },
        }),
      ).rejects.toThrow("256 KiB");
      await expect(
        client.spawnChild(thread.id, {
          ...input,
          metadata: { value: new Date() },
        }),
      ).rejects.toThrow("plain JSON");
      await expect(client.listOwned({ ...page, limit: 101 })).rejects.toThrow();
      await expect(client.listOwned({ ...page, offset: -1 })).rejects.toThrow();
      expect(await client.listOwned(page)).toEqual([]);
      const { id } = await client.spawnChild(thread.id, input);
      const completed = () =>
        events.filter(
          (event) => event.threadId === id && event.outcome === "completed",
        );
      await vi.waitFor(() => expect(completed()).toHaveLength(1), { timeout });
      const child = await threads.get({ threadId: id });
      expect(child).toMatchObject({
        originPluginId: owner,
        lifecycleOwnerThreadId: thread.id,
        visibility: "hidden",
      });
      const { output } = await client.output(id);
      expect(output).toBeTruthy();
      expect(completed()).toEqual([
        { threadId: id, outcome: "completed", lastAssistantText: output },
      ]);
      expect(await client.listOwned(page)).toEqual([{ id }]);
      expect(await client.listOwned({ ...page, offset: 1 })).toEqual([]);
      expect(await peer.client.listOwned(page)).toEqual([]);
      expect(await client.metadata(id)).toEqual(metadata);
      expect(await peer.client.metadata(id)).toEqual({});
      await expect(
        Reflect.apply(peer.client.metadata, undefined, [id, owner]),
      ).rejects.toThrow();
      const message = { mode: "auto" as const, text: "second worker" };
      const spoof = { ...message, originPluginId: other };
      await expect(client.send(id, spoof)).rejects.toThrow();
      expect(await client.send(id, message)).toEqual({ delivery: "sent" });
      await vi.waitFor(() => expect(completed()).toHaveLength(2), { timeout });
      expect(
        await client.send(id, {
          mode: "steer-if-active",
          visibility: "agent-only",
          text: "for origin",
          sendAt: Date.now() + 3600000,
        }),
      ).toEqual({ delivery: "queued" });
      const rows = await threads.queuedMessages.list({ threadId: id });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        originPluginId: owner,
        content: [
          { type: "text", text: "for origin", visibility: "agent-only" },
        ],
      });
      await client.cancelQueued(id, rows[0]!.id);
      const outcome = async (event: unknown) =>
        vi.waitFor(() => expect(events).toContainEqual(event), { timeout });
      await outcome({
        outcome: "cancelled",
        threadId: id,
        originPluginId: owner,
      });
      const fail = await rateLimitFixture(h);
      const failed = fail(1);
      await outcome({
        outcome: "failed",
        threadId: failed.threadId,
        error: expect.toBeOneOf([null, expect.any(String)]),
      });
      expect(await client.stop(id)).toBeNull();
      expect(await client.archive(id)).toBeNull();
      await outcome({ outcome: "archived", threadId: id });
      expect(await client.listOwned(page)).toEqual([]);
      await plugins.disable({ pluginId: other });
      const prior = peer.events.length;
      await threads.delete({ threadId: id, childThreadsConfirmed: false });
      await outcome({ outcome: "deleted", threadId: id });
      expect(peer.events).toHaveLength(prior);
      await plugins.disable({ pluginId: owner });
      expect(() => client.spawnChild(thread.id, input)).toThrow();
      expect(() => client.send(thread.id, message)).toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  }));
