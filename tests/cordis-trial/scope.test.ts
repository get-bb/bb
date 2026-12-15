import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeHostResponse,
} from "@get-bb/plugin-sdk/testing";
import { testFactory } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";
import { afterEach, describe, expect, it, vi } from "vitest";
import original from "bb-plugin-concurrency-limit/server.js";
import ported from "./limits.js";
import { call, component, event, plugin, service } from "./scope.js";

const notes = service("notes:main", {
  read: call(v.string(), v.string()),
  saved: event(v.string()),
});
const host = () => createFakePluginHost({ pluginId: "trial" });
afterEach(() => vi.useRealTimers());

describe("composition", () => {
  it("releases children before the parent, newest first", async () => {
    const { bb, harness } = host();
    const log: string[] = [];
    const child = component({
      apply(ctx, name: string) {
        ctx.effect(function* () {
          yield () => void log.push(name + ":first");
          yield () => void log.push(name + ":second");
        });
      },
    });
    await testFactory(
      plugin({
        apply(ctx) {
          ctx.effect(() => () => void log.push("parent"));
          ctx.use(child, "a");
          ctx.use(child, "b");
        },
      }),
    )(bb);
    await harness.dispose();
    expect(log).toEqual([
      "b:second",
      "b:first",
      "a:second",
      "a:first",
      "parent",
    ]);
  });

  it("rolls back a half-finished generator effect", async () => {
    const { bb } = host();
    const undo = vi.fn();
    await expect(
      testFactory(
        plugin({
          apply(ctx) {
            ctx.effect(function* () {
              yield undo;
              throw Error("second step failed");
            });
          },
        }),
      )(bb),
    ).rejects.toThrow("second step failed");
    expect(undo).toHaveBeenCalledOnce();
  });

  it("stops only the disposed child's listeners and signal", async () => {
    const { bb, harness } = host();
    const seen: string[] = [];
    const signals: AbortSignal[] = [];
    let stop: (() => Promise<void>) | undefined;
    const child = component({
      apply(ctx, name: string) {
        signals.push(ctx.signal);
        ctx.on("thread/deleted", () => void seen.push(name));
      },
    });
    await testFactory(
      plugin({
        apply(ctx) {
          stop = ctx.use(child, "short");
          ctx.use(child, "long");
        },
      }),
    )(bb);
    await stop?.();
    await harness.behavior.emitThreadEvent("thread.deleted", {
      thread: {} as never,
    });
    expect(seen).toEqual(["long"]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  it("fails activation when an async child fails, and cleans that child up", async () => {
    const { bb } = host();
    const undo = vi.fn();
    const child = component({
      async apply(ctx) {
        ctx.effect(() => undo);
        await Promise.resolve();
        throw Error("child failed");
      },
    });
    await expect(
      testFactory(plugin({ apply: (ctx) => void ctx.use(child) }))(bb),
    ).rejects.toThrow("child failed");
    expect(undo).toHaveBeenCalledOnce();
  });
});

describe("grants", () => {
  it("only hands a child what the entry holds and the child names", async () => {
    const { bb } = host();
    const wantsThreads = component({ inject: ["threads"], apply() {} });
    const visible: boolean[] = [];
    const wantsNothing = component({
      apply: (ctx) => void visible.push("storage" in ctx, "stored" in ctx),
    });
    await testFactory(
      plugin({
        inject: ["storage"],
        apply(ctx) {
          // @ts-expect-error the entry never declared threads
          expect(() => ctx.use(wantsThreads)).toThrow(
            "Entry does not grant this child: threads",
          );
          ctx.use(wantsNothing);
        },
      }),
    )(bb);
    expect(visible).toEqual([false, false]);
  });

  it("does not let a child publish as a service it did not declare", async () => {
    const { bb } = host();
    const errors: unknown[] = [];
    const child = component({
      apply(ctx) {
        try {
          void (ctx.emit as (name: string, value: string) => unknown)(
            "main/saved",
            "x",
          );
        } catch (error) {
          errors.push(error);
        }
      },
    });
    await testFactory(
      plugin({ provides: [notes], apply: (ctx) => void ctx.use(child) }),
    )(bb);
    expect(String(errors[0])).toContain("not provided by this scope");
  });
});

describe("a service another plugin owns", () => {
  const reader = component({
    inject: [notes],
    async apply(ctx, report: (value: string) => void) {
      report(await ctx.main.read("a"));
    },
  });
  const entry = (report: (value: string) => void) =>
    plugin({ apply: (ctx) => void ctx.use(reader, report) });

  it("leaves the child pending without failing the entry", async () => {
    const report = vi.fn();
    await testFactory(entry(report))(host().bb);
    expect(report).not.toHaveBeenCalled();
  });

  it("starts the child when the provider is there", async () => {
    const report = vi.fn();
    await testFactory(entry(report), {
      "notes:main": { read: async (id: string) => "note " + id },
    })(host().bb);
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith("note a"));
  });
});

describe("loop", () => {
  async function failThenWakeAnother(entry: typeof original) {
    vi.useFakeTimers();
    let changed: ((event: object) => void) | undefined;
    const attempts: string[] = [];
    const { bb, harness } = createFakePluginHost({
      pluginId: "concurrency-limit",
      sdk: {
        subscribe: ((subscription: {
          event: string;
          callback: (event: object) => void;
        }) => {
          if (subscription.event === "host:changed")
            changed = subscription.callback;
          return () => {};
        }) as unknown as BbPluginApi["sdk"]["subscribe"],
        hosts: {
          list: async () => [
            makeHostResponse({ id: "host-a", name: "a", status: "connected" }),
            makeHostResponse({ id: "host-b", name: "b", status: "connected" }),
          ],
        },
      },
      experimental_callHostRpc: ({ hostId }: { hostId: string }) => {
        attempts.push(hostId);
        if (hostId === "host-a" && attempts.length <= 2) throw Error("offline");
        return { availableParallelism: 4 };
      },
    });
    await testFactory(entry)(bb);
    const service = harness.behavior.runService("capacity-detector");
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toEqual(["host-a", "host-b"]);
    changed?.({
      type: "changed",
      entity: "host",
      id: "host-b",
      changes: ["host-connected"],
    });
    await vi.advanceTimersByTimeAsync(120_000);
    service.controller.abort();
    await service.done;
    return attempts.filter((id) => id === "host-a").length;
  }

  it("still owes a failed key its retry after another key wakes it", async () => {
    expect(await failThenWakeAnother(ported)).toBe(2);
  });

  it("the hand-written loop in Concurrency Limit forgets that retry", async () => {
    expect(await failThenWakeAnother(original)).toBe(1);
  });
});
