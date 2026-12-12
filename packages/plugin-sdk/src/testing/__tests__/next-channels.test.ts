import { it, expect, vi } from "vitest";
import * as v from "valibot";
import { definePlugin, testFactory } from "../../next.js";
import { realtime, defineChannel, type Realtime } from "../../next-realtime.js";
import { appRealtime, type ReceiveSignal } from "../../internal/channels.js";
import { createFakePluginHost } from "../index.js";
const channel = defineChannel(
  "ping",
  v.pipe(
    v.string(),
    v.transform((s) => s.length),
  ),
);
it("validates before publishing and preserves wire input across schema transforms", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "owner" });
  let events: Realtime | undefined;
  await testFactory(
    definePlugin({
      inject: { events: realtime },
      apply(ctx) {
        events = ctx.events;
      },
    }),
  )(bb);
  if (!events) throw Error("missing events");
  await events.publish(channel, "hello");
  await expect(
    Reflect.apply(events.publish, events, [channel, 42]),
  ).rejects.toThrow("Invalid event");
  expect(harness.realtimeSignals).toEqual([
    expect.objectContaining({ channel: "ping", payload: "hello" }),
  ]);
  await harness.dispose();
  await expect(events.publish(channel, "late")).rejects.toMatchObject({
    name: "AbortError",
  });
});
it("isolates channel and owner, orders validation, drops stale deliveries and stops once", async () => {
  const owner = new AbortController(),
    stop = vi.fn();
  let receive!: ReceiveSignal;
  const service = appRealtime("owner", owner.signal, (fn) => {
    receive = fn;
    return stop;
  });
  const values: number[] = [];
  const release = service.on(channel, (n) => values.push(n));
  function send(payload: unknown, pluginId = "owner", channel = "ping") {
    receive({ pluginId, channel, payload });
  }
  send("other", "different");
  send("other", "owner", "pong");
  send(42);
  send("hello");
  send("ok");
  await vi.waitFor(() => expect(values).toEqual([5, 2]));
  send("late");
  owner.abort();
  release();
  send("later");
  await Promise.resolve();
  expect(values).toEqual([5, 2]);
  expect(stop).toHaveBeenCalledOnce();
});

it("cancels an in-flight parse independently of the app lifetime", async () => {
  const controller = new AbortController(),
    owner = new AbortController(),
    listener = vi.fn(),
    stop = vi.fn();
  let receive!: ReceiveSignal;
  const events = appRealtime("owner", owner.signal, (fn) => {
    receive = fn;
    return stop;
  });
  let resume!: () => void;
  const pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const delayed = defineChannel(
    "wait",
    v.pipeAsync(
      v.string(),
      v.transformAsync(async (input) => {
        await pause;
        return input;
      }),
    ),
  );
  events.on(delayed, listener, { signal: controller.signal });
  receive({ pluginId: "owner", channel: "wait", payload: "skip" });
  await Promise.resolve();
  controller.abort();
  resume();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(listener).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  expect(owner.signal.aborted).toBe(false);
});
