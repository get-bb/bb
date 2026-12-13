import { Context } from "cordis";
import { it, expect, vi } from "vitest";
import { makeTurnFailedEvent } from "@get-bb/plugin-sdk/testing";
import { diagnostics } from "./retry.js";
import { setup } from "./fixture.js";

const input = { threadId: "t" };

it("retains a working service through failed staging and rebinds native consumers only on promotion", async () => {
  const { server, host, slot, consumer, report, dispose } = setup();
  try {
    await slot.replace(diagnostics);
    await consumer;
    const held = server.get("decisions")!;
    expect(consumer.isReady).toBe(true);
    const failure = makeTurnFailedEvent({
      ...input,
      requestId: "first",
      errorInfo: null,
      rateLimits: null,
    });
    await server.parallel("turn/failed", failure);
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    const result = await held.read(input);
    expect(result).toMatchObject({
      requestId: "first",
      decision: { kind: "decline" },
    });
    expect(await host.harness.callRpc("decision.get", input)).toEqual(result);
    await expect(
      host.harness.callRpc("decision.get", { threadId: "" }),
    ).rejects.toThrow();
    const cleanup = vi.fn();
    await expect(
      slot.replace((ctx) => {
        ctx.effect(() => cleanup);
        ctx.provide("decisions", { read: async () => null });
        ctx.emit("retry/changed", "hidden");
        throw Error("failed after publishing");
      }),
    ).rejects.toThrow("failed after publishing");
    expect(cleanup).toHaveBeenCalledOnce();
    expect(await held.read(input)).toEqual(result);
    expect(report).toHaveBeenCalledOnce();
    await slot.replace(diagnostics);
    await consumer;
    await expect(held.read(input)).rejects.toThrow("Stale");
    await server.parallel("turn/failed", { ...failure, requestId: "second" });
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(report.mock.lastCall?.[0]).toMatchObject({ requestId: "second" });
    await slot.dispose();
    await consumer;
    expect(consumer.isReady).toBe(false);
    expect(server.get("decisions")).toBeUndefined();
    await expect(slot.replace(diagnostics)).rejects.toThrow("closed");
  } finally {
    await dispose();
  }
});

it("rejects a stale in-flight result, a pending dependency and a late promotion without exposing host-only services", async () => {
  const { server, slot, consumer, dispose } = setup();
  const hostOnly = server.provide("control", { read: () => "not granted" });
  try {
    let resume!: () => void;
    const suspended = new Promise<void>((done) => {
      resume = done;
    });
    await slot.replace((ctx) => {
      expect(ctx[Context.root].get("control")).toBeUndefined();
      expect(ctx.get("kv")).toBeUndefined();
      ctx.provide("decisions", {
        async read() {
          await suspended;
          return null;
        },
      });
    });
    await consumer;
    const pending = server.get("decisions")!.read(input);
    const staged = slot.replace(async (ctx) => {
      ctx.provide("decisions", { read: async () => null });
      await suspended;
    });
    await expect(
      slot.replace({ inject: ["missing"], apply() {} }),
    ).rejects.toThrow("Incomplete");
    await slot.replace(diagnostics);
    await consumer;
    const settled = Promise.all([
      expect(pending).rejects.toThrow("Stale"),
      expect(staged).rejects.toThrow("Superseded"),
    ]);
    resume();
    await settled;
    expect(await server.get("decisions")!.read(input)).toBeNull();
  } finally {
    await dispose();
    await hostOnly();
  }
});
