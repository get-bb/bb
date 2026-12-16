import { workerExited } from "../src/hosts.js";
import type { WatchEvent, WatchOptions } from "../src/host.js";
import { expect, it, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import { event, defineService, method, state, local } from "../src/index.js";
import {
  WorkerPaths,
  definePlugin,
  type Definition,
  type HostCaller,
} from "../src/host.js";
import { machineMethod, machineSignature } from "../src/machine.js";

const Machine = defineService(
  "sleep/worker",
  {
    set: method({ input: v.boolean(), output: v.string() }),
    read: state({ id: v.picklist(["idle", "busy"]), output: v.boolean() }),
  },
  { on: "host" },
);

function worker(
  definition: Definition,
  watch?: HostCaller["watch"],
  emit?: (key: string, value: unknown) => Promise<void>,
) {
  const lifecycle = new AbortController();
  const release = vi.fn(async () => {});
  const retain = vi.fn(() => ({ dispose: release }));
  const entry = definition as Definition & {
    handlers: Record<string, (input: object, ctx: object) => Promise<unknown>>;
    dispose(): Promise<void>;
  };
  async function call(
    name: string,
    args: unknown[],
    pluginId = "caller",
    signal = new AbortController().signal,
  ) {
    return entry.handlers[machineMethod(Machine.id, name)](
      {
        signature: await machineSignature(definition.services),
        pluginId,
        ownerId: "installed-worker",
        args,
      },
      {
        signal,
        lifecycle,
        experimental_emitSignal: emit,
        experimental_watch: watch,
        experimental_retainWorker: retain,
        experimental_paths: { dataDir: "owner", tempDir: "worker" },
      },
    );
  }
  return { call, release, retain, dispose: entry.dispose };
}

it("uses the current invocation, never the first caller or cancellation, and releases outstanding leases once", async () => {
  const events: string[] = [];
  let saved: HostCaller | undefined;
  let scope: AbortSignal | undefined;
  const entry = definePlugin({
    provides: [Machine],
    apply(ctx) {
      expect(ctx.pluginId).toBe("installed-worker");
      scope = ctx.signal;
      expect(ctx).not.toHaveProperty("rpc");
      expect(ctx).not.toHaveProperty("paths");
      expect(ctx).not.toHaveProperty("storagePaths");
      ctx.effect(() => {
        events.push("mounted");
        return () => {
          events.push("first");
        };
      });
      ctx.effect(() => () => {
        events.push("last");
      });
      ctx.provide(Machine, {
        async set(enabled) {
          expectTypeOf(enabled).toBeBoolean();
          expectTypeOf(this).toEqualTypeOf<HostCaller>();
          saved = this;
          const lease = this.retainWorker();
          if (!enabled) {
            await lease.dispose();
            await lease.dispose();
          }
          return this.pluginId;
        },
        read(id) {
          expectTypeOf(id).toEqualTypeOf<"idle" | "busy">();
          return id === "idle";
        },
      });
    },
  });
  expect(entry.services.provides[0].runtime).toBe("host");
  const w = worker(entry);
  await expect(w.call("read", ["other"])).rejects.toThrow("Invalid service ID");
  await expect(w.call("set", ["yes"])).rejects.toThrow("Invalid service input");
  await expect(w.call("set", [])).rejects.toThrow("arguments");
  expect(events).toEqual([]);
  const request = new AbortController();
  await expect(w.call("set", [false], "a", request.signal)).resolves.toBe("a");
  expect(() => saved?.retainWorker()).toThrow("closed");
  request.abort();
  await expect(w.call("set", [true], "b")).resolves.toBe("b");
  expect(scope?.aborted).toBe(false);
  expect(w.retain).toHaveBeenCalledTimes(2);
  expect(w.release).toHaveBeenCalledTimes(1);
  await Promise.all([w.dispose(), w.dispose()]);
  expect(scope?.aborted).toBe(true);
  expect(events).toEqual(["mounted", "last", "first"]);
  expect(w.release).toHaveBeenCalledTimes(2);
  await expect(w.call("read", ["idle"])).rejects.toThrow();
});

it("limits data and temporary paths to the declaring generation", async () => {
  let saved: (() => string) | undefined;
  const entry = definePlugin({
    provides: [Machine],
    inject: [WorkerPaths],
    apply(ctx) {
      const { data, temp } = ctx.storagePaths;
      saved = data;
      expect(() => Reflect.apply(data, null, ["other"])).toThrow("arguments");
      ctx.provide(Machine, {
        set: (enabled) => (enabled ? data() : temp()),
        read: () => true,
      });
    },
  });
  const w = worker(entry);
  const cancelled = new AbortController();
  await expect(w.call("set", [true], "first", cancelled.signal)).resolves.toBe(
    "owner",
  );
  cancelled.abort();
  await expect(w.call("set", [false], "second")).resolves.toBe("worker");
  expect(saved?.()).toBe("owner");
  await w.dispose();
  expect(() => saved?.()).toThrow();
  for (const inject of [
    [Machine],
    [WorkerPaths, WorkerPaths],
    [{ ...WorkerPaths, version: "2.0.0" }],
  ])
    expect(() =>
      Reflect.apply(definePlugin, null, [
        { provides: [Machine], inject, apply() {} },
      ]),
    ).toThrow("worker-local");
});

it("keeps established watches worker-owned while rejecting stale calls and pending cancellations", async () => {
  const messages: string[] = [];
  let receive: ((event: WatchEvent) => unknown) | undefined;
  let active: HostCaller | undefined;
  const stop = vi.fn(async () => {});
  const watch = vi.fn(
    async (options: WatchOptions, fn: (event: WatchEvent) => unknown) => {
      expect(options).toEqual({ rootPath: "/fixture", ignoredPaths: ["out"] });
      receive = fn;
      return { dispose: stop };
    },
  );
  const w = worker(
    definePlugin({
      provides: [Machine],
      apply(ctx) {
        ctx.provide(Machine, {
          async set(enabled) {
            active = this;
            const handle = await this.watch(
              { rootPath: "/fixture", ignoredPaths: ["out"] },
              (event) => {
                messages.push(event.kind);
              },
            );
            if (!enabled)
              await Promise.all([handle.dispose(), handle.dispose()]);
            return "registered";
          },
          read: () => true,
        });
      },
    }),
    watch,
  );
  await w.call("set", [false]);
  await receive?.({ kind: "rescan-required" });
  expect(messages).toEqual([]);
  expect(stop).toHaveBeenCalledOnce();
  const signal = new AbortController();
  await w.call("set", [true], "owner", signal.signal);
  await expect(
    active!.watch({ rootPath: "/fixture" }, () => {}),
  ).rejects.toThrow("closed");
  signal.abort();
  await receive?.({
    kind: "changed",
    changes: [{ type: "delete", path: "ignored" }],
  });
  expect(messages).toEqual(["changed"]);
  const pending = new AbortController();
  watch.mockImplementationOnce(async () => {
    pending.abort();
    return { dispose: stop };
  });
  await expect(
    w.call("set", [true], "owner", pending.signal),
  ).rejects.toThrow();
  expect(stop).toHaveBeenCalledTimes(2);
  await w.dispose();
  await receive?.({ kind: "watch-error", message: "stale" });
  expect(messages).toEqual(["changed"]);
  expect(stop).toHaveBeenCalledTimes(3);
});

it("allows only the provided machine to publish declared signals and never its own exit", async () => {
  const Announce = defineService(
    Machine.id,
    {
      ...Machine.members,
      progress: event(v.strictObject({ step: v.string() })),
      exited: workerExited,
    },
    { on: "host" },
  );
  let send: ((name: string, value: unknown) => Promise<void>) | undefined;
  const sent: unknown[] = [];
  const entry = definePlugin({
    provides: [Announce],
    apply(ctx) {
      const owner = ctx.provide(Announce, {
        set: () => ctx.pluginId,
        read: () => true,
      });
      send = (name, input) => Reflect.apply(owner.emit, null, [name, input]);
    },
  });
  const signals = Reflect.get(entry, "experimental_signals") as Record<
    string,
    { payload: v.GenericSchema }
  >;
  expect(Object.keys(signals)).toEqual([machineMethod(Machine.id, "progress")]);
  const emit = async (key: string, value: unknown) => {
    const result = await signals[key]!.payload["~standard"].validate(value);
    if (result.issues) throw Error("Invalid payload");
    sent.push(result.value);
  };
  const w = worker(entry, undefined, emit);
  await w.call("read", ["idle"]);
  await expect(send!("missing", {})).rejects.toThrow("Undeclared");
  await expect(send!("exited", { hostId: "fake" })).rejects.toThrow(
    "Undeclared",
  );
  await expect(send!("progress", { step: 3 })).rejects.toThrow(
    "Invalid payload",
  );
  await send!("progress", { step: "working" });
  await w.dispose();
  await expect(send!("progress", { step: "late" })).rejects.toThrow();
  expect(sent).toEqual([{ step: "working" }]);
});

it("never runs effects on incomplete provision and cleans a failed start without a second mount", async () => {
  const effect = vi.fn();
  const missing = worker(
    definePlugin({
      provides: [Machine],
      apply(ctx) {
        ctx.effect(effect);
      },
    }),
  );
  await expect(missing.call("read", ["idle"])).rejects.toThrow(
    "Missing machine implementation",
  );
  expect(effect).not.toHaveBeenCalled();
  const cleanup = vi.fn();
  const failed = worker(
    definePlugin({
      provides: [Machine],
      apply(ctx) {
        ctx.provide(Machine, { set: () => "done", read: () => true });
        ctx.effect(() => cleanup);
        ctx.effect(() => {
          throw Error("unavailable");
        });
      },
    }),
  );
  await expect(failed.call("set", [true])).rejects.toThrow("unavailable");
  await expect(failed.call("set", [false])).rejects.toThrow();
  await failed.dispose();
  expect(cleanup).toHaveBeenCalledOnce();
});

it("keeps server and local operations off the worker boundary", () => {
  const Other = defineService("other", {
    value: state({ output: v.string() }),
  });
  const Local = defineService(
    "internal",
    { open: local<() => void>() },
    { on: "host" },
  );
  // @ts-expect-error The entry can provide only machine services.
  expect(() => definePlugin({ provides: [Other], apply() {} })).toThrow(
    "machine service",
  );
  // @ts-expect-error In-process helpers do not cross the wire.
  expect(() => definePlugin({ provides: [Local], apply() {} })).toThrow(
    "machine operation",
  );
  expect(() =>
    definePlugin({ provides: [Machine, Machine], apply() {} }),
  ).toThrow("distinct");
});
