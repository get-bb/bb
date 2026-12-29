import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  Background,
  defineService,
  event,
  Hosts,
  Projects,
  Server,
  hook,
  local,
  method,
  state,
  Storage,
  System,
  Threads,
} from "../index.js";
import {
  Access,
  Plugins,
  ServerMove,
  Skills,
  Theme,
  ThreadSections,
} from "../services.js";
import { definePlugin as defineHost } from "../host.js";
import { definePlugin } from "../server.js";
import { startHost } from "../testing/host.js";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import { fakeService, makeThreadResponse } from "../testing/index.js";

const Tasks = defineService("tasks", {
  blockers: state({ id: z.string(), output: z.array(z.string()) }),
  close: method({
    id: z.string(),
    input: z.object({ note: z.string().max(5) }),
    output: z.boolean(),
  }),
  closed: event(z.object({ id: z.string() })),
  beforeClose: hook({
    input: z.object({ id: z.string() }),
    output: z.object({ allow: z.boolean() }),
  }),
  format: local<(id: string) => string>(),
});
const Links = defineService("links", { count: method({ output: z.number() }) });

const tasks = definePlugin({
  provides: [Tasks],
  apply(ctx) {
    const open = new Map([["1", ["2", "3"]]]);
    const service = ctx.provide(Tasks, (caller) => ({
      blockers: (id) => open.get(id) ?? [],
      async close(id, { note }) {
        for (const ask of service.listeners("beforeClose"))
          if (!(await ask({ id })).allow) return false;
        open.set(id, []);
        service.refresh("blockers", id);
        await service.emit("closed", { id: `${id} ${caller.plugin} ${note}` });
        return true;
      },
      format: (id) => `#${id}`,
    }));
  },
});

function fakeTasks() {
  let blockers = ["2"];
  const close = vi.fn(async (_id: string) => true);
  const service = fakeService(Tasks, { blockers: () => blockers, close });
  return {
    service,
    close,
    set(next: string[]) {
      blockers = next;
      service.refresh("blockers");
    },
  };
}

describe("a provider", () => {
  it("validates calls and gives each caller its own implementation", async () => {
    const { bb } = createFakePluginHost({ pluginId: "tasks" });
    const plugin = await startPlugin(tasks, { bb });
    const client = plugin.service(Tasks, "links");
    await expect(client.close("1", { note: "too long" })).rejects.toThrow(
      /tasks.close/,
    );
    const seen: unknown[] = [];
    const live = client.blockers("1");
    const stop = live.subscribe(() => seen.push(live.getSnapshot()));
    await vi.waitFor(() =>
      expect(seen.at(-1)).toEqual({ status: "ready", data: ["2", "3"] }),
    );
    await expect(client.close("1", { note: "ok" })).resolves.toBe(true);
    await vi.waitFor(() =>
      expect(seen.at(-1)).toEqual({ status: "ready", data: [] }),
    );
    stop();
    expect(await client.blockers("1")).toEqual([]);
    expect(client.format("1")).toBe("#1");
    await plugin.stop();
    await expect(client.close("1", { note: "ok" })).rejects.toThrow("stopped");
  });

  it("refreshes one value, or every value under an id", async () => {
    const Pages = defineService("pages", {
      page: state({
        id: z.string(),
        input: z.object({ at: z.number() }),
        output: z.number(),
      }),
    });
    let version = 0;
    const pages = fakeService(Pages, { page: () => version });
    const { bb } = createFakePluginHost({ pluginId: "reader" });
    const seen: Record<string, number> = {};
    await startPlugin(
      definePlugin({
        inject: [Pages],
        apply(ctx) {
          ctx.effect(() => {
            const stops = (["a", "b"] as const).flatMap((id) =>
              [1, 2].map((at) => {
                const page = ctx.pages.page(id, { at });
                return page.subscribe(() => {
                  const next = page.getSnapshot();
                  if (next.status === "ready") seen[id + at] = next.data;
                });
              }),
            );
            return () => stops.forEach((stop) => stop());
          });
        },
      }),
      { bb, services: [pages] },
    );
    const settled = (expected: Record<string, number>) =>
      vi.waitFor(() => expect(seen).toEqual(expected));
    await settled({ a1: 0, a2: 0, b1: 0, b2: 0 });
    version = 1;
    pages.refresh("page", "a", { at: 1 });
    await settled({ a1: 1, a2: 0, b1: 0, b2: 0 });
    version = 2;
    pages.refresh("page", "a");
    await settled({ a1: 2, a2: 2, b1: 0, b2: 0 });
    version = 3;
    pages.refresh("page");
    await settled({ a1: 3, a2: 3, b1: 3, b2: 3 });
  });

  it("refreshes values by tag, and works only while somebody follows", async () => {
    const Lists = defineService("lists", {
      open: state({
        input: z.object({ list: z.string().default("all") }),
        output: z.number(),
        tags: ({ input }) => ["list:" + input.list],
      }),
    });
    let version = 0;
    const watching: string[] = [];
    const lists = fakeService(Lists, {
      open: {
        read: () => version,
        watch({ list }, { signal }) {
          watching.push(list);
          signal.addEventListener("abort", () => watching.pop());
        },
      },
    });
    const { bb } = createFakePluginHost({ pluginId: "reader" });
    const seen: number[] = [];
    const plugin = await startPlugin(
      definePlugin({
        inject: [Lists],
        apply(ctx) {
          ctx.effect(() => {
            const open = ctx.lists.open({});
            return open.subscribe(() => {
              const next = open.getSnapshot();
              if (next.status === "ready") seen.push(next.data);
            });
          });
        },
      }),
      { bb, services: [lists] },
    );
    await vi.waitFor(() => expect(seen).toEqual([0]));
    expect(watching).toEqual(["all"]);
    version = 1;
    lists.refreshTags(["list:other"]);
    lists.refreshTags(["list:all"]);
    await vi.waitFor(() => expect(seen).toEqual([0, 1]));
    await plugin.stop();
    expect(watching).toEqual([]);
  });

  it("reads a value again once its watch runs, unless the provider opts out", async () => {
    const Pages = defineService("pages", {
      page: state({ output: z.number() }),
      patch: state({ output: z.number() }),
    });
    const { bb, harness } = createFakePluginHost({ pluginId: "pages" });
    const watching: string[] = [];
    const plugin = await startPlugin(
      definePlugin({
        provides: [Pages],
        apply(ctx) {
          ctx.provide(Pages, {
            page: { read: () => 1, watch: () => void watching.push("page") },
            patch: {
              read: () => 1,
              initialRefresh: false,
              watch: () => void watching.push("patch"),
            },
          });
        },
      }),
      { bb },
    );
    for (const name of ["patch", "page"])
      harness.experimental_watchRpc(`svc.pages.${name}`, { input: null });
    await vi.waitFor(() =>
      expect(harness.experimental_rpcInvalidations).toHaveLength(1),
    );
    expect(watching.sort()).toEqual(["page", "patch"]);
    expect(harness.experimental_rpcInvalidations[0]).toHaveLength(1);
    expect(harness.experimental_rpcInvalidations[0]![0]).toContain(
      "svc.pages.page",
    );
    await plugin.stop();
  });

  it("sends an event on its V1 channel too", async () => {
    const Doors = defineService("doors", {
      closed: event(z.object({ id: z.string() }), { alias: "door-closed" }),
      opened: event(z.object({ id: z.string() })),
    });
    const { bb, harness } = createFakePluginHost({ pluginId: "doors" });
    const plugin = await startPlugin(
      definePlugin({
        provides: [Doors],
        apply(ctx) {
          const doors = ctx.provide(Doors, {});
          ctx.effect(() => {
            void doors.emit("closed", { id: "1" });
            void doors.emit("opened", { id: "2" });
          });
        },
      }),
      { bb },
    );
    await vi.waitFor(() =>
      expect(harness.realtimeSignals).toEqual([
        { channel: "svc.doors.closed", payload: { id: "1" } },
        { channel: "door-closed", payload: { id: "1" } },
        { channel: "svc.doors.opened", payload: { id: "2" } },
      ]),
    );
    await plugin.stop();
  });

  it("watches a value for remote followers of the new and the V1 name", async () => {
    const Counts = defineService("tasks", {
      count: state({
        input: z.object({ taskId: z.string() }),
        output: z.number(),
        alias: "taskCount",
      }),
    });
    const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
    const watching = new Set<string>();
    await startPlugin(
      definePlugin({
        provides: [Counts],
        apply(ctx) {
          ctx.provide(Counts, {
            count: {
              read: () => 1,
              watch({ taskId }) {
                watching.add(taskId);
                return () => watching.delete(taskId);
              },
            },
          });
        },
      }),
      { bb },
    );
    for (const method of ["taskCount", "svc.tasks.count"]) {
      const stop = harness.experimental_watchRpc(method, {
        input: { taskId: "1" },
      });
      await vi.waitFor(() => expect([...watching]).toEqual(["1"]));
      stop();
      expect(watching.size).toBe(0);
    }
  });

  it("follows a value with keyTags one key at a time", async () => {
    const Git = defineService("git", {
      status: state({
        input: z.object({ keys: z.array(z.string()) }),
        output: z.record(z.string(), z.number()),
        keyTags: (key) => [`repo:${key}`],
        alias: "status",
      }),
    });
    const watching = new Set<string>();
    let reads = 0;
    const status = {
      read: ({ keys }: { keys: string[] }) => {
        reads++;
        return Object.fromEntries(keys.map((key) => [key, reads]));
      },
      watch(key: string) {
        watching.add(key);
        return () => void watching.delete(key);
      },
    };
    const git = fakeService(Git, { status });
    await startPlugin(
      definePlugin({
        inject: [Git],
        apply(ctx) {
          const value = ctx.git.status({ keys: ["a", "b"] });
          ctx.effect(() => value.subscribe(() => {}));
        },
      }),
      {
        bb: createFakePluginHost({ pluginId: "links" }).bb,
        services: [git],
      },
    );
    await vi.waitFor(() => expect([...watching]).toEqual(["a", "b"]));
    for (const refresh of [
      () => git.refresh("status", { keys: ["b", "c"] }),
      () => git.refreshTags(["repo:a"]),
      () => git.refresh("status"),
    ]) {
      const before = reads;
      refresh();
      await vi.waitFor(() => expect(reads).toBe(before + 1));
    }
    const before = reads;
    git.refresh("status", { keys: ["c"] });
    git.refreshTags(["repo:c"]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reads).toBe(before);

    const { bb, harness } = createFakePluginHost({ pluginId: "git" });
    await startPlugin(
      definePlugin({
        provides: [Git],
        apply: (ctx) => void ctx.provide(Git, { status }),
      }),
      { bb },
    );
    for (const method of ["status", "svc.git.status"]) {
      const stop = harness.experimental_watchRpc(method, { key: "z" });
      await vi.waitFor(() => expect([...watching]).toContain("z"));
      stop();
      expect([...watching]).toEqual(["a", "b"]);
    }
  });

  it("answers the same calls over RPC", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "tasks" });
    await startPlugin(tasks, { bb });
    await expect(
      harness.callRpc("svc.tasks.close", { id: "1", input: { note: "ok" } }),
    ).resolves.toBe(true);
    await expect(harness.callRpc("svc.tasks.blockers", "1")).resolves.toEqual(
      [],
    );
    expect(harness.realtimeSignals.map(({ payload }) => payload)).toEqual([
      { id: "1 bb ok" },
    ]);
  });

  it("fails when a listed service was never provided", async () => {
    const { bb } = createFakePluginHost({ pluginId: "tasks" });
    await expect(
      startPlugin(definePlugin({ provides: [Tasks], apply() {} }), { bb }),
    ).rejects.toThrow("never provided");
  });
});

describe("a consumer", () => {
  it("follows state, hears events and answers hooks of a faked service", async () => {
    const fake = fakeTasks();
    const { bb } = createFakePluginHost({ pluginId: "links" });
    const heard: unknown[] = [];
    await startPlugin(
      definePlugin({
        inject: [Tasks],
        apply(ctx) {
          ctx.on("tasks/closed", ({ id }) => void heard.push(id));
          ctx.on("tasks/beforeClose", async ({ id }) => ({
            allow: (await ctx.tasks.blockers(id)).length === 0,
          }));
        },
      }),
      { bb, services: [fake.service] },
    );
    await fake.service.emit("closed", { id: "1" });
    expect(heard).toEqual(["1"]);
    const [ask] = fake.service.listeners("beforeClose");
    expect(ask!.plugin).toBe("links");
    expect(await ask!({ id: "1" })).toEqual({ allow: false });
    fake.set([]);
    expect(await ask!({ id: "1" })).toEqual({ allow: true });
  });

  it("answers a hook one by one, all at once, or around each other", async () => {
    const Gate = defineService("gate", {
      find: hook({ input: z.string(), output: z.string().nullable() }),
      render: hook({
        waterfall: true,
        input: z.string(),
        output: z.string(),
      }),
    });
    const gate = fakeService(Gate, {});
    const asked: string[] = [];
    const add = (
      pluginId: string,
      find: (input: string) => string | null,
      render: (next: () => Promise<string>) => Promise<string>,
    ) =>
      startPlugin(
        definePlugin({
          inject: [Gate],
          apply(ctx) {
            ctx.on("gate/find", (input) => {
              asked.push(pluginId);
              return find(input);
            });
            ctx.on("gate/render", (_input, next) => render(next));
          },
        }),
        { bb: createFakePluginHost({ pluginId }).bb, services: [gate] },
      );
    await add(
      "a",
      () => null,
      async (next) => `a(${await next()})`,
    );
    const b = await add(
      "b",
      (input) => input + "!",
      async (next) => `b(${await next()})`,
    );
    await add(
      "c",
      () => {
        throw new Error("broken");
      },
      (next) => next(),
    );
    expect(await gate.serial("find", "x")).toBe("x!");
    expect(asked).toEqual(["a", "b"]);
    await expect(gate.parallel("find", "x")).rejects.toMatchObject({
      message: '1 of 3 listeners of "gate/find" failed',
      errors: [expect.objectContaining({ message: "broken" })],
    });
    expect(asked).toHaveLength(5);
    expect(await gate.waterfall("render", "x", () => "page")).toBe(
      "a(b(page))",
    );
    await b.stop();
    expect(await gate.waterfall("render", "x", () => "page")).toBe("a(page)");
    const twice = await add(
      "d",
      () => "d",
      async (next) => (await next()) + (await next()),
    );
    await expect(gate.waterfall("render", "x", () => "page")).rejects.toThrow(
      "next() ran twice",
    );
    await twice.stop();
    expect(() => Reflect.apply(gate.listeners, gate, ["render"])).toThrow(
      "ask it with waterfall()",
    );
    await expect(
      Reflect.apply(gate.waterfall, gate, ["find", "x", () => null]),
    ).rejects.toThrow("is not a waterfall");
  });

  it("gives every answer in install order, and undefined when nobody has one", async () => {
    const Gate = defineService("gate", {
      find: hook({ input: z.number(), output: z.number().nullable() }),
    });
    const gate = fakeService(Gate, {});
    expect(await gate.serial("find", 1)).toBeUndefined();
    expect(await gate.parallel("find", 1)).toEqual([]);
    for (const [pluginId, answer] of [
      ["a", null],
      ["b", 0],
      ["c", 2],
    ] as const)
      await startPlugin(
        definePlugin({
          inject: [Gate],
          apply: (ctx) => void ctx.on("gate/find", () => answer),
        }),
        { bb: createFakePluginHost({ pluginId }).bb, services: [gate] },
      );
    expect(await gate.parallel("find", 1)).toEqual([null, 0, 2]);
    expect(await gate.serial("find", 1)).toBe(0);
  });

  it("hears an event once, and says when bb's connection came back", async () => {
    const fake = fakeTasks();
    const heard: unknown[] = [];
    let connection: ((event: object) => void) | undefined;
    const { bb } = createFakePluginHost({
      pluginId: "links",
      sdk: {
        subscribe: ({
          event,
          callback,
        }: {
          event: string;
          callback: never;
        }) => {
          if (event === "realtime:connection") connection = callback;
          return () => {};
        },
      } as never,
    });
    const plugin = await startPlugin(
      definePlugin({
        inject: [System, Tasks],
        apply(ctx) {
          ctx.once("tasks/closed", ({ id }) => void heard.push(id));
          const stop = ctx.once("tasks/closed", () => void heard.push("no"));
          stop();
          ctx.on("system/connectionChanged", ({ state, reconnected }) => {
            heard.push([state, reconnected]);
          });
        },
      }),
      { bb, services: [fake.service] },
    );
    await startPlugin(
      definePlugin({
        optional: [Tasks],
        apply(ctx) {
          ctx.inject([Tasks], (child) => {
            child.once("tasks/closed", ({ id }) => void heard.push("in " + id));
          });
        },
      }),
      {
        bb: createFakePluginHost({ pluginId: "later" }).bb,
        services: [fake.service],
      },
    );
    await fake.service.emit("closed", { id: "1" });
    await fake.service.emit("closed", { id: "2" });
    expect(heard).toEqual(["in 1", "1"]);
    connection!({
      state: "connected",
      reconnected: true,
      reconnectDelayMs: null,
    });
    expect(heard.at(-1)).toEqual(["connected", true]);
    await plugin.stop();
  });

  it("explains a missing service, a missing grant and an unfilled fake", async () => {
    const { bb } = createFakePluginHost({ pluginId: "links" });
    await expect(
      startPlugin(definePlugin({ inject: [Tasks], apply() {} }), { bb }),
    ).rejects.toThrow("fakeService");
    await expect(
      startPlugin(
        definePlugin({ apply: (ctx) => void Reflect.get(ctx, "threads") }),
        { bb },
      ),
    ).rejects.toThrow("Add its contract to inject");
    await expect(
      startPlugin(
        definePlugin({
          inject: [Tasks],
          async apply(ctx) {
            await ctx.tasks.blockers("1");
          },
        }),
        { bb, services: [fakeService(Tasks)] },
      ),
    ).rejects.toThrow('The fake "tasks" has no "blockers"');
  });

  it("runs optional setup only when the service is there", async () => {
    const entry = (seen: string[]) =>
      definePlugin({
        optional: [Tasks],
        apply(ctx) {
          ctx.inject([Tasks], (child) => {
            seen.push("start");
            child.effect(() => () => void seen.push("stop"));
          });
        },
      });
    const without: string[] = [];
    await startPlugin(entry(without), {
      bb: createFakePluginHost({ pluginId: "links" }).bb,
    });
    expect(without).toEqual([]);
    const seen: string[] = [];
    const plugin = await startPlugin(entry(seen), {
      bb: createFakePluginHost({ pluginId: "links" }).bb,
      services: [fakeTasks().service],
    });
    expect(seen).toEqual(["start"]);
    plugin.withdraw(Tasks);
    expect(seen).toEqual(["start", "stop"]);
    plugin.offer(fakeTasks().service);
    plugin.offer(fakeTasks().service);
    expect(seen).toEqual(["start", "stop", "start", "stop", "start"]);
    await plugin.stop();
    expect(seen).toHaveLength(6);
  });
});

it("stops waiting for a provider when the caller gives up", async () => {
  const plugin = await startPlugin(
    definePlugin({
      provides: [Links],
      apply: (ctx) =>
        void ctx.provide(Links, { count: () => new Promise<number>(() => {}) }),
    }),
    { bb: createFakePluginHost({ pluginId: "links" }).bb },
  );
  await expect(
    plugin.service(Links).count({ signal: AbortSignal.timeout(5) }),
  ).rejects.toThrow("timeout");
});

describe("the fake bb", () => {
  it("serves core services, events and hooks", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "links",
      sdk: { threads: { listRunning: async () => [] } },
    });
    const idle: string[] = [];
    await startPlugin(
      definePlugin({
        inject: [Background, Storage, Threads],
        async apply(ctx) {
          await ctx.storage.kv.set("a", 1);
          ctx.on("threads/idle", ({ thread }) => void idle.push(thread.id));
          ctx.on("threads/beforeDispatch", async () =>
            (await ctx.threads.listRunning()).length
              ? { action: "wait", reason: "busy" }
              : { action: "proceed" },
          );
          ctx.background.service("loop", async ({ signal }) => {
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve, { once: true }),
            );
          });
        },
      }),
      { bb },
    );
    expect(await bb.storage.kv.get("a")).toBe(1);
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "t" }),
      lastAssistantText: null,
    });
    expect(idle).toEqual(["t"]);
    expect(harness.registrations.hooks["message.dispatch"]).not.toBeNull();
    const loop = harness.behavior.runService("loop");
    loop.controller.abort();
    await loop.done;
  });

  it("answers about bb itself, its machines and its sidebar", async () => {
    const calls: unknown[] = [];
    const record =
      (name: string) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args]);
        return name as never;
      };
    const { bb } = createFakePluginHost({
      pluginId: "links",
      sdk: {
        hosts: { pickFolder: record("pick") },
        projects: { sidebarBootstrap: record("sidebar") },
        status: { get: record("status") },
        system: {
          acknowledgeAppUpdate: record("seen"),
          deleteMachineEnvironmentVariable: record("forget"),
          reloadConfig: record("reload"),
        },
        threads: { sidebarPage: record("page") },
      },
    });
    let marker: unknown;
    await startPlugin(
      definePlugin({
        inject: [Hosts, Projects, Server, System, Threads],
        async apply(ctx) {
          await ctx.hosts.pickFolder("h1", { clientHostId: "h2" });
          await ctx.projects.sidebarBootstrap();
          await ctx.system.status({ threadId: "t1" });
          await ctx.system.updates.acknowledge({ version: "2" } as never);
          await ctx.system.machineEnvironment.delete({ name: "A" });
          await ctx.system.settings.reload();
          await ctx.threads.sidebarPage({ cursor: "c" } as never);
          marker = ctx.server.tunnelMarker;
        },
      }),
      { bb },
    );
    const signal = expect.any(AbortSignal);
    expect(calls).toEqual([
      ["pick", { hostId: "h1", clientHostId: "h2", signal }],
      ["sidebar", { signal }],
      ["status", { threadId: "t1" }],
      ["seen", { version: "2" }],
      ["forget", { name: "A" }],
      ["reload"],
      ["page", { cursor: "c", signal }],
    ]);
    expect(marker).toEqual(bb.server.experimental_tunnelMarker);
  });

  it("takes the ID first, and leaves the old names behind", async () => {
    const calls: unknown[] = [];
    const record = (name: string) => async (input: unknown) => {
      calls.push([name, input]);
      return name as never;
    };
    const { bb } = createFakePluginHost({
      pluginId: "links",
      sdk: {
        experimental_access: { revokeCredential: record("revoke") },
        plugins: {
          callRpc: record("call") as never,
          catalog: { search: record("search") },
          chooseService: record("choose"),
          experimental_startUpdate: record("update"),
          experimental_updateJobs: { get: record("job") },
          marketplaces: { setEnabled: record("market") },
          updateSettings: async (input) => {
            calls.push(["settings", input]);
            return {
              schema: {
                notes: {
                  type: "string",
                  label: "Notes",
                  experimental_multiline: true,
                },
              },
            } as never;
          },
        },
        skills: {
          getContent: record("content"),
          registry: { entries: record("entries") },
        },
        theme: { resolve: record("theme") },
        threadSections: { update: record("section") },
      },
    });
    await startPlugin(
      definePlugin({
        inject: [Access, Plugins, Skills, Theme, ThreadSections],
        async apply({ access, plugins, skills, theme, threadSections }) {
          await access.revokeCredential("c1");
          await plugins.callRpc("p1", {
            method: "read",
            outputSchema: { parse: String },
          });
          await plugins.catalog.search("tasks");
          await plugins.chooseService("terminals", { pluginId: null });
          await plugins.startUpdate("p1");
          await plugins.updateJobs.get("j1");
          await plugins.marketplaces.setEnabled("m1", { enabled: false });
          const { schema } = await plugins.updateSettings("p1", {
            values: { a: 1 },
          });
          expect(schema["notes"]).toMatchObject({ multiline: true });
          await skills.getContent("s1", {
            projectId: "pr1",
            environmentId: null,
            path: "SKILL.md",
          });
          await skills.registry.entries(["a", "b"]);
          await theme.resolve("dark");
          await threadSections.update("t1", { name: "Later" });
          await expect(plugins.enable("")).rejects.toThrow("resource id");
        },
      }),
      { bb },
    );
    expect(calls).toEqual([
      ["revoke", { id: "c1" }],
      [
        "call",
        { pluginId: "p1", method: "read", outputSchema: { parse: String } },
      ],
      ["search", { query: "tasks" }],
      ["choose", { service: "terminals", pluginId: null }],
      ["update", { pluginId: "p1" }],
      ["job", { jobId: "j1" }],
      ["market", { name: "m1", enabled: false }],
      ["settings", { pluginId: "p1", values: { a: 1 } }],
      [
        "content",
        {
          skillId: "s1",
          projectId: "pr1",
          environmentId: null,
          path: "SKILL.md",
        },
      ],
      ["entries", { registrySkillIds: ["a", "b"] }],
      ["theme", { themeId: "dark" }],
      ["section", { id: "t1", name: "Later" }],
    ]);
  });

  it("reads the guide, and deletes what a moved server left behind", async () => {
    const deleted = vi.fn(async () => ({ deleted: true }) as never);
    const { bb } = createFakePluginHost({
      pluginId: "links",
      sdk: {
        guide: {
          render: ({ chapter }: { chapter?: string } = {}) => ({
            content: chapter ?? "All",
          }),
        },
        hosts: {
          createJoinCode: async () => ({ joinCode: "abc" }) as never,
          experimental_deleteOldServerCopy: deleted,
        },
        system: { experimental_recordTelemetryEvent: deleted },
      },
    });
    const seen: unknown[] = [];
    await startPlugin(
      definePlugin({
        inject: [Hosts, ServerMove, System],
        async apply(ctx) {
          seen.push(
            await ctx.system.guide(),
            await ctx.system.guide("threads"),
            await ctx.hosts.createJoinCode(),
          );
          await ctx.serverMove.deleteOldCopy("h1");
          await ctx.system.recordTelemetryEvent({ event: "e" } as never);
        },
      }),
      { bb },
    );
    expect(seen).toEqual([
      { content: "All" },
      { content: "threads" },
      { joinCode: "abc" },
    ]);
    expect(deleted.mock.calls).toEqual([
      [{ hostId: "h1" }],
      [{ event: "e" }, undefined],
    ]);
  });

  it("replaces a stored setting that its schema rejects, unless told to keep it", async () => {
    const list = {
      type: "string",
      label: "List",
      default: "",
      schema: z.string().regex(/^[a-z,]*$/),
    } as const;
    const { bb } = createFakePluginHost({
      pluginId: "links",
      settings: { strict: "a,1", kept: "a,1" },
    });
    const seen: unknown[] = [];
    await startPlugin(
      definePlugin({
        settings: { strict: list, kept: { ...list, keepInvalid: true } },
        apply: (ctx) => void seen.push(ctx.settings.strict, ctx.settings.kept),
      }),
      { bb },
    );
    expect(seen).toEqual(["", "a,1"]);
  });

  it("adds nothing while its experiment is off", async () => {
    const entry = definePlugin({
      experiment: "links",
      settings: { key: { type: "string", label: "Key", required: true } },
      provides: [Links],
      apply: (ctx) =>
        void ctx.provide(Links, { count: () => ctx.settings.key.length }),
    });
    const off = await startPlugin(entry, {
      bb: createFakePluginHost({ pluginId: "links" }).bb,
    });
    expect(off.services).toEqual([]);
    const on = await startPlugin(entry, {
      bb: createFakePluginHost({ pluginId: "links", experiments: ["links"] })
        .bb,
      settings: { key: "ab" },
    });
    expect(await on.service(Links).count()).toBe(2);
  });

  it("reads settings, and refuses to start without a required one", async () => {
    const entry = definePlugin({
      settings: {
        key: { type: "string", label: "Key", required: true },
        size: { type: "number", label: "Size", default: 3 },
      },
      provides: [Links],
      apply(ctx) {
        ctx.provide(Links, {
          count: () => ctx.settings.size + ctx.settings.key.length,
        });
      },
    });
    const { bb } = createFakePluginHost({ pluginId: "links" });
    await expect(startPlugin(entry, { bb })).rejects.toThrow('"key"');
    const next = createFakePluginHost({ pluginId: "links" });
    const plugin = await startPlugin(entry, {
      bb: next.bb,
      settings: { key: "ab" },
    });
    expect(await plugin.service(Links).count()).toBe(5);
  });
});

it("cuts off a running call when it stops, and still answers its cleanup", async () => {
  const seen: string[] = [];
  const { bb, harness } = createFakePluginHost({ pluginId: "ends" });
  harness.sdk.stub("hosts.list", async () => []);
  let hosts!: { list(): Promise<unknown> };
  let running: AbortSignal | undefined;
  harness.sdk.stub("hosts.get", async ({ signal }) => {
    running = signal;
    return new Promise(() => {});
  });
  const plugin = await startPlugin(
    definePlugin({
      inject: [Hosts],
      apply(ctx) {
        hosts = ctx.hosts;
        ctx.effect(() => {
          void ctx.hosts.get("h1");
          return async () => {
            seen.push("cut off: " + running?.aborted);
            seen.push("hosts: " + (await ctx.hosts.list()).length);
          };
        });
      },
    }),
    { bb },
  );
  await vi.waitFor(() => expect(running?.aborted).toBe(false));
  await plugin.stop();
  expect(seen).toEqual(["cut off: true", "hosts: 0"]);
  await expect(hosts.list()).rejects.toThrow(/abort/iu);
});

it("calls a machine, and hears when its worker dies", async () => {
  const Machine = defineService(
    "links/machine",
    { scan: method({ output: z.string() }) },
    { on: "host" },
  );
  const calls: unknown[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "links",
    experimental_callHostRpc({ hostId, timeoutMs }) {
      calls.push(timeoutMs);
      return `from ${hostId}`;
    },
  });
  const exited: string[] = [];
  await startPlugin(
    definePlugin({
      inject: [Machine],
      provides: [Links],
      apply(ctx) {
        ctx.on(
          "links/machine/exited",
          ({ hostId }) => void exited.push(hostId),
        );
        ctx.provide(Links, {
          count: async () =>
            (await ctx.linksMachine.scan("m1", { timeoutMs: 90_000 })).length,
        });
      },
    }),
    { bb },
  );
  await expect(harness.callRpc("svc.links.count", null)).resolves.toBe(7);
  expect(calls).toEqual([90_000]);
  await harness.behavior.experimental_emitHostWorkerExit("m1");
  expect(exited).toEqual(["m1"]);
});

it("answers a machine method under its V1 name too", async () => {
  const Machine = defineService(
    "links/machine",
    {
      scan: method({
        id: z.string(),
        input: z.object({ deep: z.boolean() }),
        output: z.string(),
        alias: { method: "scanFolder", id: "path" },
        retryable: true,
      }),
    },
    { on: "host" },
  );
  const entry = () =>
    defineHost({
      provides: [Machine],
      apply: (ctx) =>
        ctx.provide(Machine, { scan: (path, { deep }) => `${path} ${deep}` }),
    });
  expect(entry()).toMatchObject({
    contract: { scanFolder: { experimental_retryable: true } },
  });
  const worker = startHost(entry());
  expect(await worker.service(Machine).scan("/a", { deep: true })).toBe(
    "/a true",
  );
  await worker.stop();
  const old = startHost(entry());
  await expect(
    old.call("scanFolder", { path: "/a", deep: false }),
  ).resolves.toBe("/a false");
});

it("starts a host entry again for the next worker, but not after a failed start", async () => {
  const Machine = defineService(
    "files/machine",
    { ping: method({ output: z.number() }) },
    { on: "host" },
  );
  const stopped: number[] = [];
  let starts = 0;
  const entry = defineHost({
    provides: [Machine],
    apply(ctx) {
      const start = ++starts;
      if (start === 3) throw new Error("no disk");
      ctx.effect(() => () => void stopped.push(start));
      ctx.provide(Machine, { ping: () => start });
    },
  });
  for (const expected of [1, 2]) {
    const worker = startHost(entry);
    expect(await worker.service(Machine).ping()).toBe(expected);
    await worker.stop();
    expect(stopped).toHaveLength(expected);
  }
  const broken = startHost(entry);
  await expect(broken.service(Machine).ping()).rejects.toThrow("no disk");
  await expect(broken.service(Machine).ping()).rejects.toThrow("no disk");
  expect(starts).toBe(3);
});

it("publishes the same input under a V1 name as V1 did", async () => {
  const rename = { method: "rename", id: "shelfId", discoverable: true };
  const Shelves = defineService("shelves", {
    rename: method({
      id: z.string(),
      input: z.strictObject({ name: z.string() }),
      alias: rename,
    }),
    empty: method({ id: z.string(), alias: { ...rename, method: "empty" } }),
  });
  const { bb, harness } = createFakePluginHost();
  const plugin = await startPlugin(
    definePlugin({
      provides: [Shelves],
      apply: (ctx) => void ctx.provide(Shelves, { rename() {}, empty() {} }),
    }),
    { bb },
  );
  const { $schema, ...rest } = z.toJSONSchema(
    z.strictObject({ shelfId: z.string(), name: z.string() }),
  );
  const published = harness.registrations.experimental_publishedRpcMethods;
  const input = (name: string) =>
    published.find((entry) => entry.method === name)?.inputSchema;
  expect(input("rename")).toEqual({ $schema, ...rest });
  expect(input("empty")).not.toHaveProperty("additionalProperties");
  await expect(
    harness.callRpc("rename", { shelfId: "a", name: "b", extra: 1 }),
  ).rejects.toMatchObject({ code: "invalid_input" });
  await harness.callRpc("empty", { shelfId: "a", extra: 1 });
  await plugin.stop();
});

it("publishes what a service says about itself", async () => {
  const Usage = defineService(
    "usage",
    { read: method({ alias: { method: "usage.read", discoverable: true } }) },
    { description: "How much is left" },
  );
  const { bb, harness } = createFakePluginHost();
  const plugin = await startPlugin(
    definePlugin({
      provides: [Usage],
      apply: (ctx) => void ctx.provide(Usage, { read() {} }),
    }),
    { bb },
  );
  expect(harness.registrations.experimental_publishedRpcMethods).toEqual([
    expect.objectContaining({
      method: "usage.read",
      registrationDescription: "How much is left",
    }),
  ]);
  await plugin.stop();
  expect(() =>
    defineService("usage", { read: method() }, { description: " " }),
  ).toThrow('Service "usage" has an empty description');
});
