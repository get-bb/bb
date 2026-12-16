import { createDeferredPromise } from "@bb/test-helpers";
import { describe, it, expect, vi } from "vitest";
import { definePlugin } from "@get-bb/plugin/server";
import { z } from "zod";
import {
  defineService,
  state,
  method,
  describeServices,
  type Provider,
} from "@get-bb/plugin";
import {
  projectState,
  type Observation,
} from "@get-bb/plugin/internal/observations";
import { ServerConnection } from "@get-bb/plugin/changes";
import { ProviderEnvironment } from "@get-bb/plugin/providers";
import { builtinProviderEnvironment } from "../../../src/services/plugins/builtin-provider-environment.js";
import { builtinChanges } from "../../../src/services/plugins/builtin-changes.js";
import type { BbSdk } from "@bb/sdk";
import { Gate } from "../../fixtures/dispatch-contract.js";
import { serverServiceSource } from "../../../src/services/plugins/server-service-artifact.js";
import {
  readServiceEntry,
  ServiceGraph,
  type ServiceSource,
  type ServiceCaller,
} from "@bb/plugin-runtime";

function contract(id: string) {
  return {
    id,
    version: "2.0.0",
    runtime: "server",
    members: { read: { kind: "method", schema: {} } },
  };
}
const need = (id: string) => ({ contract: contract(id), range: "^2" });

function entry(
  pluginId: string,
  provides: string[],
  inject: string[],
  apply: ServiceSource["apply"],
  optional: string[] = [],
): ServiceSource {
  return {
    ...readServiceEntry(
      {
        format: 1,
        inject: inject.map(need),
        optional: optional.map(need),
        provides: provides.map(contract),
      },
      {
        pluginId,
        runtime: "server",
        coreNames: new Set(["threads"]),
        allowedCore: new Set(pluginId === "builtin" ? ["threads"] : []),
      },
    ),
    apply,
  };
}

describe("native service transactions", () => {
  it("rejects missing, padded and multiple provider IDs below typed listeners and preserves scope on rollback", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const entry = readServiceEntry(
      describeServices({ inject: [ProviderEnvironment] }),
      {
        pluginId: "by-provider",
        runtime: "server",
        coreNames: new Set(),
      },
    );
    const seen = vi.fn(() => []);
    const consumer = (args?: unknown[]): ServiceSource => ({
      ...entry,
      apply(scope) {
        scope.on(ProviderEnvironment.id, "entries", seen, args);
      },
    });
    const env = builtinProviderEnvironment();
    await graph.install(...env.sources, consumer(["one"]));
    try {
      for (const args of [undefined, [], [123], [""], [" one"], ["one", "two"]])
        await expect(graph.install(consumer(args))).rejects.toThrow(
          "provider ID",
        );
      await expect(
        graph.install({
          ...entry,
          apply(scope) {
            scope.on(ProviderEnvironment.id, "entries", seen, ["one"]);
            scope.on(ProviderEnvironment.id, "entries", seen, ["one"]);
          },
        }),
      ).rejects.toThrow(/Duplicate/);
      const context = { hostId: "first", threadId: null, projectId: null };
      expect(env.entries("two").size).toBe(0);
      expect(
        await env.entries("one").get("by-provider")!.resolve(context),
      ).toEqual([]);
      expect(seen).toHaveBeenCalledExactlyOnceWith({ ...context, id: "one" });
      await graph.install(consumer(["two"]));
      expect(env.entries("one").size).toBe(0);
      expect(env.entries("two").size).toBe(1);
    } finally {
      await graph.stop();
    }
    expect(env.entries("two").size).toBe(0);
  });
  it("keeps the reconnect delay and subsequent reconnect flag only on the committed subscription", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const events = vi.fn();
    const release = vi.fn();
    const subscribe = vi.fn((args: Parameters<BbSdk["subscribe"]>[0]) => {
      if (args.event !== "realtime:connection")
        throw Error("unexpected interest");
      const send = args.callback;
      reconnect = () => {
        send({
          state: "disconnected",
          reconnected: false,
          reconnectDelayMs: 1250,
        });
        send({ state: "connected", reconnected: true, reconnectDelayMs: null });
      };
      return release;
    });
    let reconnect = () => {};
    const reader = (fail = false) => {
      const entry = definePlugin({
        inject: [ServerConnection],
        apply(ctx) {
          expect(() =>
            Reflect.apply(ctx.on, ctx, [
              "system/connection/changed",
              events,
              { id: "t" },
            ]),
          ).toThrow("listener ID");
          expect(() =>
            Reflect.apply(ctx.on, ctx, [
              "system/connection/changed",
              events,
              { once: true },
            ]),
          ).toThrow("listener options");
          expect(() =>
            Reflect.apply(ctx.on, ctx, ["threads/changes/changed", events]),
          ).toThrow("Undeclared");
          ctx.on("system/connection/changed", events);
          if (fail) throw Error("declined");
        },
      });
      return serverServiceSource(
        readServiceEntry(entry.services, {
          pluginId: "watcher",
          runtime: "server",
          coreNames: new Set(),
        }),
        async () => ({ default: entry }),
      );
    };
    await graph.install(...builtinChanges(() => ({ subscribe })), reader());
    await expect(graph.install(reader(true))).rejects.toThrow("declined");
    expect(subscribe).toHaveBeenCalledOnce();
    reconnect();
    expect(events.mock.calls).toEqual([
      [{ state: "disconnected", reconnected: false, reconnectDelayMs: 1250 }],
      [{ state: "connected", reconnected: true, reconnectDelayMs: null }],
    ]);
    await graph.stop();
    reconnect();
    expect(events).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  });
  it("releases a listener cancelled synchronously by its initial connection snapshot", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const stop = new AbortController();
    const release = vi.fn();
    const notify = vi.fn();
    let late = () => {};
    const changes = builtinChanges(() => ({
      subscribe(args: Parameters<BbSdk["subscribe"]>[0]) {
        if (args.event !== "realtime:connection")
          throw Error("unexpected interest");
        const send = args.callback;
        late = () =>
          send({
            state: "disconnected",
            reconnected: false,
            reconnectDelayMs: 500,
          });
        send({
          state: "connecting",
          reconnected: false,
          reconnectDelayMs: null,
        });
        return release;
      },
    }));
    const listener = definePlugin({
      inject: [ServerConnection],
      apply(ctx) {
        ctx.on(
          "system/connection/changed",
          (value) => {
            notify(value);
            stop.abort();
          },
          { signal: stop.signal },
        );
      },
    });
    const source = serverServiceSource(
      readServiceEntry(listener.services, {
        pluginId: "interested",
        runtime: "server",
        coreNames: new Set(),
      }),
      async () => ({ default: listener }),
    );
    await graph.install(...changes, source);
    late();
    expect(notify).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    await graph.stop();
    expect(release).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
  });
  it("shares silent state work by validated read until its last observer or generation leaves", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const data = defineService("board", {
      list: state({
        id: z.string().min(1),
        input: z.strictObject({ page: z.number(), open: z.boolean() }),
        output: z.number(),
      }),
      reset: method({ output: z.number() }),
    });
    const start =
      vi.fn<(id: string, page: number, signal: AbortSignal) => void>();
    const read = vi.fn(() => 1);
    let late!: () => void;
    const source = (fail = false) => {
      const entry = definePlugin({
        provides: [data],
        apply(ctx) {
          const owner = ctx.provide(data, { list: read, reset: () => 0 });
          const register = () =>
            owner.whileObserved("list", (id, filters, signal) =>
              start(id, filters.page, signal),
            );
          register();
          expect(register).toThrow("Duplicate");
          late = register;
          if (fail) throw Error("refused");
        },
      });
      return serverServiceSource(
        readServiceEntry(entry.services, {
          pluginId: "provider",
          runtime: "server",
          coreNames: new Set(),
        }),
        async () => ({ default: entry }),
      );
    };
    await graph.install(source());
    expect(late).toThrow("registration closed");
    const bind = (pluginId: string, signal: AbortSignal) =>
      graph.bindApp(
        readServiceEntry(describeServices({ inject: [data] }), {
          pluginId,
          runtime: "app",
          coreNames: new Set(),
        }),
        data.id,
        signal,
      )!;
    const window = new AbortController();
    const a = bind("window-a", window.signal);
    const b = bind("window-b", new AbortController().signal);
    expect(a.producers).toEqual(["list"]);
    const refresh = vi.fn();
    const filter = { page: 1, open: true };
    const first = ["p", filter];
    const off = a.watch("list", refresh, first);
    filter.page = 2;
    const other = b.watch("list", refresh, ["p", { open: true, page: 1 }]);
    a.watch("list", refresh, first);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start.mock.calls.map(([id, page]) => [id, page])).toEqual([
      ["p", 1],
      ["p", 2],
    ]);
    expect(read).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    const one = start.mock.calls[0]![2],
      two = start.mock.calls[1]![2];
    off();
    off();
    expect(one.aborted).toBe(false);
    window.abort();
    expect(two.aborted).toBe(true);
    expect(one.aborted).toBe(false);
    await expect(graph.install(source(true))).rejects.toThrow("refused");
    expect(one.aborted).toBe(false);
    other();
    expect(one.aborted).toBe(true);
    expect(() => b.watch("reset", refresh, [])).toThrow();
    expect(() => b.watch("list", refresh, ["x".repeat(16385), filter])).toThrow(
      "16 KiB",
    );
    b.watch("list", refresh, ["p", { page: "bad", open: true }]);
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledTimes(2);
    b.watch("list", refresh, first);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
    await graph.install(source());
    expect(start.mock.calls[2]![2].aborted).toBe(true);
    expect(() => b.watch("list", refresh, first)).toThrow();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("keeps a diamond live during preparation, rolls back a failed leaf and swaps the entire group once", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const trace: string[] = [];
    const gate = createDeferredPromise<void>();
    const entered = createDeferredPromise<void>();
    const discarded: string[] = [];
    const commands: string[] = [];
    const core = entry("builtin", ["threads"], [], (ctx) => {
      ctx.provide("threads", { read: (caller) => caller.pluginId });
    });
    let fail = false;
    function provider(id: string) {
      return entry(id, ["tasks"], ["threads"], (ctx) => {
        const caller = ctx.get("threads").read();
        ctx.signal.addEventListener("abort", () => discarded.push(id));
        ctx.provide("tasks", {
          read: ({ pluginId }) => {
            if (!pluginId) throw Error("Expected a plugin");
            commands.push(pluginId);
            return caller;
          },
        });
        ctx.effect(() => {
          trace.push("start " + id);
          return () => {
            trace.push("stop " + id);
          };
        });
      });
    }
    function branch(id: string) {
      return entry(id, [id], ["tasks"], (ctx) => {
        const { read } = ctx.get("tasks");
        ctx.signal.addEventListener("abort", () => discarded.push(id));
        ctx.provide(id, { read: () => read() });
        ctx.effect(() => {
          trace.push("start " + id);
          return () => {
            trace.push("stop " + id);
          };
        });
      });
    }
    let run!: () => unknown[];
    const leaf = entry("leaf", [], ["left", "right"], async (ctx) => {
      const left = ctx.get("left");
      const right = ctx.get("right");
      ctx.signal.addEventListener("abort", () => discarded.push("leaf"));
      ctx.effect(() => {
        run = () => [left.read(), right.read()];
        trace.push("start leaf");
        return () => {
          trace.push("stop leaf");
        };
      });
      if (fail) {
        entered.resolve();
        await gate.promise;
        throw Error("leaf rejected candidate");
      }
    });
    await graph.install(leaf, branch("left"), branch("right"), provider("a"));
    expect(graph.plan.waiting.get("leaf")).toContain("threads");
    expect(trace).toEqual([]);
    await graph.install(core);
    expect(run()).toEqual(["a", "a"]);
    const old = run;
    const starts = ["start a", "start right", "start left", "start leaf"];
    expect(trace).toEqual(starts);
    await graph.install(provider("b"));
    expect(trace).toEqual(starts);
    fail = true;
    const attempt = graph.select("tasks", "b");
    await entered.promise;
    expect(run()).toEqual(["a", "a"]);
    gate.resolve();
    await expect(attempt).rejects.toThrow("leaf rejected candidate");
    expect(discarded).toEqual(["leaf", "left", "right", "b"]);
    expect(trace).toEqual(starts);
    expect(run()).toEqual(["a", "a"]);
    fail = false;
    await graph.select("tasks", "b");
    expect(run()).toEqual(["b", "b"]);
    expect(old).toThrow();
    expect(commands).toEqual(Array(4).fill(["left", "right"]).flat());
    expect(trace.slice(4)).toEqual([
      "start b",
      "start right",
      "start left",
      "start leaf",
      "stop leaf",
      "stop left",
      "stop right",
      "stop a",
    ]);
    await graph.stop();
    expect(run).toThrow();
    expect(report).not.toHaveBeenCalled();
  });

  it("follows committed optional bindings, never reuses a retired child and honors an explicit choice through disable", async () => {
    const graph = new ServiceGraph(vi.fn());
    const trace: string[] = [];
    let current!: (...args: unknown[]) => unknown;
    const follower = entry(
      "reader",
      [],
      [],
      (ctx) => {
        trace.push("apply");
        expect(() => ctx.get("tasks")).toThrow("Undeclared");
        ctx.follow(["tasks"], (child) => {
          current = child.get("tasks").read;
          trace.push(String(current()));
          return () => {
            trace.push("removed");
          };
        });
      },
      ["tasks"],
    );
    const tasks = (id: string) =>
      entry(id, ["tasks"], [], (ctx) =>
        ctx.provide("tasks", { read: () => id }),
      );
    await graph.install(follower, tasks("a"));
    const old = current;
    await graph.install(tasks("b"));
    await graph.select("tasks", "b");
    expect(graph.describe("a")).toMatchObject({
      state: "waiting",
      waitingReason: "Standby service provider",
    });
    expect(graph.describe("b")).not.toHaveProperty("waitingReason");
    expect(old).toThrow();
    await graph.remove("b");
    expect(graph.describe("a")?.waitingReason).toBe(
      "Missing selected provider for tasks: b",
    );
    expect(current).toThrow();
    expect(graph.plan.selections.get("tasks")?.status).toBe("waiting");
    await graph.install(tasks("b"));
    await graph.stop();
    expect(trace).toEqual([
      "apply",
      "a",
      "removed",
      "b",
      "removed",
      "b",
      "removed",
    ]);
  });

  it("checks caller and owner on both sides of awaits and keeps registration closed", async () => {
    const graph = new ServiceGraph(vi.fn());
    const gate = createDeferredPromise<number>();
    let run!: () => unknown;
    let caller!: ServiceCaller;
    let late!: () => void;
    const invoked = vi.fn((origin: ServiceCaller) => {
      caller = origin;
      return gate.promise;
    });
    const source = entry("owner", ["tasks"], [], (ctx) => {
      ctx.provide("tasks", { read: invoked });
      late = () => ctx.provide("tasks", { read: invoked });
    });
    const reader = entry("reader", [], ["tasks"], (ctx) => {
      run = ctx.get("tasks").read;
    });
    await graph.install(reader, source);
    const result = run();
    expect(caller.pluginId).toBe("reader");
    expect(late).toThrow("closed");
    await graph.remove("reader");
    expect(caller.signal.aborted).toBe(true);
    expect(run).toThrow();
    gate.resolve(1);
    await expect(result).rejects.toThrow();
    expect(invoked).toHaveBeenCalledTimes(1);
    await graph.stop();
  });

  it("serializes a waiting update against the last committed selection without retrying commands", async () => {
    const graph = new ServiceGraph(vi.fn());
    const gate = createDeferredPromise<void>();
    const entered = createDeferredPromise<void>();
    const result = createDeferredPromise<number>();
    let run!: () => unknown;
    const invoke = vi.fn(() => result.promise);
    const a = entry("a", ["tasks"], [], (ctx) =>
      ctx.provide("tasks", { read: invoke }),
    );
    const b = entry("b", ["tasks"], [], async (ctx) => {
      entered.resolve();
      await gate.promise;
      ctx.provide("tasks", { read: () => "b" });
    });
    const reader = entry("user", [], ["tasks"], (ctx) => {
      const read = ctx.get("tasks").read;
      ctx.effect(() => {
        run = read;
      });
    });
    await graph.install(a, reader);
    await graph.install(b);
    const original = run;
    const started = run();
    const first = graph.select("tasks", "b");
    await entered.promise;
    const second = graph.install(
      entry("b", ["tasks"], [], (ctx) =>
        ctx.provide("tasks", { read: () => "latest" }),
      ),
    );
    expect(run).toBe(original);
    gate.resolve();
    await Promise.all([first, second]);
    result.resolve(1);
    await expect(started).rejects.toThrow();
    expect(original).toThrow();
    expect(run()).toBe("latest");
    expect(invoke).toHaveBeenCalledTimes(1);
    await graph.stop();
  });

  it("refuses missing, foreign, extra and undeclared bindings", async () => {
    const graph = new ServiceGraph(vi.fn());
    await expect(
      graph.install(entry("bad", ["tasks"], [], () => {})),
    ).rejects.toThrow("Missing implementation");
    await expect(
      graph.install(entry("bad", [], [], (ctx) => ctx.provide("tasks", {}))),
    ).rejects.toThrow("Undeclared provision");
    await expect(
      graph.install(
        entry("bad", ["tasks"], [], (ctx) =>
          ctx.provide("tasks", { read: () => 1, write: () => 2 }),
        ),
      ),
    ).rejects.toThrow("Invalid implementation");
    await expect(
      graph.install(
        entry("bad", [], [], (ctx) => ctx.follow(["tasks"], () => {})),
      ),
    ).rejects.toThrow("Undeclared optional");
    expect(graph.plan.active.size).toBe(0);
  });

  it("checks the actual optional bindings, not array methods supplied by the plugin", async () => {
    const graph = new ServiceGraph(vi.fn());
    const request = ["tasks"];
    request.some = () => false;
    await expect(
      graph.install(
        entry("untyped", [], [], (ctx) => ctx.follow(request, () => {}), [
          "other",
        ]),
      ),
    ).rejects.toThrow("Undeclared optional service");
  });
  it("does not publish when the durable choice cannot be saved", async () => {
    const publish = vi.fn();
    const graph = new ServiceGraph(vi.fn(), {
      read: () => new Map([["tasks", "a"]]),
      write() {
        throw Error("store unavailable");
      },
    });
    const source = (id: string) =>
      entry(id, ["tasks"], [], (ctx) => {
        ctx.provide("tasks", { read: () => id });
        ctx.effect(() => {
          publish(id);
        });
      });
    await graph.install(source("a"), source("b"));
    await expect(graph.select("tasks", "b")).rejects.toThrow(
      "store unavailable",
    );
    expect(graph.plan.active.has("a")).toBe(true);
    expect(publish.mock.calls).toEqual([["a"]]);
    await graph.stop();
  });

  it("does not read the settings store during shutdown and reloads saved choices on the next start", async () => {
    const read = vi.fn(() => new Map([["tasks", "a"]]));
    const graph = new ServiceGraph(vi.fn(), { read, write: vi.fn() });
    const source = (id: string) =>
      entry(id, ["tasks"], [], (ctx) => {
        ctx.provide("tasks", { read: () => id });
      });
    await graph.install(source("a"), source("b"));
    expect(graph.plan.active.has("a")).toBe(true);
    await graph.stop();
    expect(read).toHaveBeenCalledTimes(1);
    read.mockReturnValue(new Map([["tasks", "b"]]));
    await graph.install(source("a"), source("b"));
    expect(graph.plan.active.has("b")).toBe(true);
    await graph.stop();
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("publishes listeners only on commit and refuses saved dispatch after either side retires", async () => {
    const graph = new ServiceGraph(vi.fn());
    const gate = createDeferredPromise<void>();
    const pending = createDeferredPromise<void>();
    const started = createDeferredPromise<void>();
    const signals = {
      ...contract("signals"),
      members: {
        check: { kind: "hook", schema: {} },
        changed: { kind: "event", schema: {} },
      },
    };
    function source(id: string, apply: ServiceSource["apply"]) {
      return {
        ...readServiceEntry(
          {
            format: 1,
            provides: id === "owner" ? [signals] : [],
            inject: id === "owner" ? [] : [{ contract: signals, range: "^2" }],
            optional: [],
          },
          { pluginId: id, runtime: "server", coreNames: new Set() },
        ),
        apply,
      };
    }
    let ask!: () => ReadonlyArray<(value: unknown) => Promise<unknown>>;
    const owner = source("owner", (ctx) => {
      ctx.provide("signals", {});
      ask = () => ctx.listeners("signals", "check", "hook");
      expect(ask).toThrow("not active");
    });
    const live = source("reader", (ctx) => {
      ctx.on("signals", "check", (value) =>
        value === "slow" ? pending.promise : "live",
      );
      expect(() => ctx.listeners("signals", "check", "hook")).toThrow(
        "not active",
      );
      expect(() => ctx.on("signals", "other", vi.fn())).toThrow("channel");
    });
    await graph.install(owner, live);
    const saved = ask()[0];
    const failed = graph.install(
      source("reader", async (ctx) => {
        ctx.on("signals", "check", () => "staged");
        started.resolve();
        await gate.promise;
        throw Error("refused");
      }),
    );
    await started.promise;
    expect(ask()).toHaveLength(1);
    expect(await saved(null)).toBe("live");
    gate.resolve();
    await expect(failed).rejects.toThrow("refused");
    expect(ask()).toHaveLength(1);
    const slow = saved("slow");
    await graph.remove("reader");
    pending.resolve();
    await expect(slow).rejects.toThrow("listener");
    expect(ask()).toHaveLength(0);
    await graph.stop();
    expect(ask).toThrow("not active");
  });
  it("delivers provider refreshes to scoped reads without mixing generations", async () => {
    const graph = new ServiceGraph(vi.fn());
    const origin = {
      pluginId: "server",
      runtime: "server" as const,
      coreNames: new Set<string>(),
    };
    const reads: string[] = [];
    let provider!: Provider<typeof Gate>;
    let first!: Observation<number>;
    let other!: Observation<number>;
    const source = (count: number) => {
      const entry = definePlugin({
        provides: [Gate],
        apply(ctx) {
          const owner = ctx.provide(Gate, {
            running(id) {
              reads.push(id);
              return count;
            },
            recheck: (id) => id,
          });
          ctx.effect(() => {
            provider = owner;
          });
        },
      });
      return serverServiceSource(
        readServiceEntry(entry.services, origin),
        async () => ({ default: entry }),
      );
    };
    const reader: ServiceSource = {
      ...readServiceEntry(describeServices({ inject: [Gate] }), {
        ...origin,
        pluginId: "app",
      }),
      apply(ctx) {
        const gate = ctx.get(Gate.id);
        ctx.effect(() => {
          const model = projectState(Gate, {
            signal: ctx.signal,
            watch: (name, refresh) =>
              ctx.on(Gate.id, name, (id) => {
                if (id === undefined || typeof id === "string") refresh(id);
              }),
            reconnect: () => () => {},
            read: (queries) =>
              Promise.all(
                queries.map(async ({ name, key, args }) => ({
                  key,
                  data: await gate[name](...args),
                })),
              ),
          });
          first = model.running("project_1");
          other = model.running("project_10");
          const releases = [first.subscribe(vi.fn()), other.subscribe(vi.fn())];
          return () => {
            for (const release of releases) release();
          };
        });
      },
    };
    await graph.install(reader, source(1));
    await vi.waitFor(() =>
      expect(other.getSnapshot()).toEqual({ status: "ready", data: 1 }),
    );
    expect(reads.splice(0)).toEqual(["project_1", "project_10"]);
    provider.refresh("running/project_1");
    provider.refresh("running/project_1");
    await vi.waitFor(() => expect(reads).toEqual(["project_1"]));
    const old = first;
    const stale = provider;
    await graph.install(source(2));
    expect(old.getSnapshot().status).toBe("loading");
    expect(() => stale.refresh("running")).toThrow("active");
    await vi.waitFor(() =>
      expect(first.getSnapshot()).toEqual({ status: "ready", data: 2 }),
    );
    await graph.stop();
    expect(first.getSnapshot().status).toBe("loading");
  });
  it("keeps unexposed methods private and drops late results without replaying a write", async () => {
    const graph = new ServiceGraph(vi.fn());
    const calls = vi.fn();
    const wait = createDeferredPromise<void>();
    function provider(pluginId: string) {
      const item = entry(pluginId, ["tasks"], [], (ctx) =>
        ctx.provide("tasks", {
          read: async (caller) => {
            calls(caller);
            await wait.promise;
            return pluginId;
          },
        }),
      );
      if (pluginId !== "private")
        item.manifest.provides[0].members.read.user = true;
      return item;
    }
    const request = { contractId: "tasks", member: "read" };
    const controller = new AbortController();
    const call = () => graph.callUser(request, "owner", controller.signal);
    await graph.install(provider("private"));
    await expect(call()).rejects.toThrow("No user operation");
    await graph.stop();
    await graph.install(provider("first"));
    await graph.install(provider("second"));
    const reply = call();
    expect(calls).toHaveBeenCalledTimes(1);
    const caller = calls.mock.calls[0][0];
    expect(caller.userId).toBe("owner");
    expect(caller.pluginId).toBeUndefined();
    await graph.select("tasks", "second");
    expect(caller.signal.aborted).toBe(true);
    wait.resolve();
    await expect(reply).rejects.toThrow();
    controller.abort();
    await expect(call()).rejects.toThrow();
    expect(calls).toHaveBeenCalledTimes(1);
    await graph.stop();
  });

  it("pins app calls and watches to the declared contract, caller and live provider generation", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const origin = (pluginId: string) => ({
      pluginId,
      runtime: "server" as const,
      coreNames: new Set<string>(),
    });
    const remote = {
      ...contract("board"),
      members: {
        read: { kind: "state", schema: {} },
        save: { kind: "method", schema: {} },
        changed: { kind: "event", schema: {} },
        before: { kind: "hook", schema: {} },
        memory: { kind: "local", schema: {} },
      },
    };
    const next = {
      ...remote,
      version: "2.1.0",
      members: { ...remote.members, added: { kind: "method", schema: {} } },
    };
    const request = { contract: remote, range: "^2" };
    const app = (needs = [request]) =>
      readServiceEntry(
        { format: 1, inject: needs, optional: [], provides: [] },
        { ...origin("dashboard"), runtime: "app" },
      );
    const peers: ServiceCaller[] = [];
    const saved = createDeferredPromise<string>();
    const started = createDeferredPromise<void>();
    let emit!: (name: string, kind: "state" | "event") => Promise<void>;
    const source = (pluginId: string): ServiceSource => ({
      ...readServiceEntry(
        { format: 1, provides: [next], inject: [], optional: [] },
        origin(pluginId),
      ),
      apply(scope) {
        scope.provide("board", {
          read: (caller) => {
            peers.push(caller);
            return pluginId;
          },
          save: (caller) => {
            peers.push(caller);
            started.resolve();
            return saved.promise;
          },
          memory: () => 1,
          added: () => 2,
        });
        scope.effect(() => {
          emit = async (name, kind) => {
            for (const fn of scope.listeners("board", name, kind))
              await fn("project_1");
          };
        });
      },
    });
    const life = new AbortController();
    const requestSignal = new AbortController().signal;
    const bind = (entry = app()) => graph.bindApp(entry, "board", life.signal);
    expect(bind()).toBeUndefined();
    await graph.install(source("first"));
    await graph.install(source("second"));
    expect(() => bind(app([]))).toThrow("Undeclared");
    expect(bind(app([{ ...request, range: "2.0.0" }]))).toBeUndefined();
    const binding = bind()!;
    expect(binding.providerId).toBe("first");
    await expect(
      binding.call("read", "state", [], requestSignal),
    ).resolves.toBe("first");
    expect(peers[0]).toMatchObject({ pluginId: "dashboard", committed: true });
    expect(peers[0]).not.toHaveProperty("userId");
    for (const name of [
      "save",
      "memory",
      "added",
      "changed",
      "before",
      "toString",
    ])
      await expect(
        binding.call(name, "state", [], requestSignal),
      ).rejects.toThrow();
    await expect(
      binding.call("added", "method", [], requestSignal),
    ).rejects.toThrow();
    await expect(
      binding.call("memory", "method", [], requestSignal),
    ).rejects.toThrow();
    await expect(
      binding.call("read", "state", [], AbortSignal.abort()),
    ).rejects.toThrow();
    expect(peers).toHaveLength(1);
    const refreshed = vi.fn();
    const changed = vi.fn();
    expect(() => binding.watch("before", changed)).toThrow();
    const release = binding.watch("read", refreshed);
    binding.watch("changed", changed);
    await emit("read", "state");
    await emit("changed", "event");
    expect(refreshed).toHaveBeenCalledExactlyOnceWith("project_1");
    expect(changed).toHaveBeenCalledExactlyOnceWith("project_1");
    release();
    await emit("read", "state");
    expect(refreshed).toHaveBeenCalledOnce();
    const write = binding.call("save", "method", [], requestSignal);
    await started.promise;
    await graph.select("board", "second");
    expect(binding.signal.aborted).toBe(true);
    expect(peers[1].signal.aborted).toBe(true);
    saved.resolve("too late");
    await expect(write).rejects.toThrow();
    await expect(
      binding.call("save", "method", [], requestSignal),
    ).rejects.toThrow();
    expect(peers).toHaveLength(2);
    await emit("changed", "event");
    expect(changed).toHaveBeenCalledOnce();
    const other = bind()!;
    other.watch("changed", changed);
    await emit("changed", "event");
    expect(changed).toHaveBeenCalledTimes(2);
    life.abort();
    await emit("changed", "event");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(other.signal.aborted).toBe(true);
    expect(() => other.watch("changed", changed)).toThrow();
    await expect(
      other.call("read", "state", [], requestSignal),
    ).rejects.toThrow();
    await graph.stop();
    expect(report).not.toHaveBeenCalled();
  });

  it("rejects exclusive overlap before preparation and distinguishes effect errors from rollback", async () => {
    const report = vi.fn();
    const graph = new ServiceGraph(report);
    const apply = vi.fn();
    const failure = Error("effect failed");
    const owner = entry("exclusive", ["tasks"], [], (ctx) => {
      ctx.provide("tasks", { read: () => 1 });
      ctx.effect(() => {
        throw failure;
      });
    });
    await graph.install({ ...owner, exclusive: true });
    expect(report).toHaveBeenCalledWith("exclusive", failure);
    await graph.install(entry("other", ["tasks"], [], apply));
    await expect(graph.select("tasks", "other")).rejects.toThrow("restart");
    expect(apply).not.toHaveBeenCalled();
    expect(graph.plan.active.has("exclusive")).toBe(true);
    await graph.stop();
  });
});
