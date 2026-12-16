import { expect, it, vi, expectTypeOf } from "vitest";
import * as v from "valibot";
import { defineService, method, state, local } from "../src/index.js";
import { definePlugin, type Definition, type HostCaller } from "../src/host.js";
import { machineMethod, machineSignature } from "../src/machine.js";

const Machine = defineService(
  "sleep/worker",
  {
    set: method({ input: v.boolean(), output: v.string() }),
    read: state({ id: v.picklist(["idle", "busy"]), output: v.boolean() }),
  },
  { on: "host" },
);

function worker(definition: Definition) {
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
      { signal, lifecycle, experimental_retainWorker: retain },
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
