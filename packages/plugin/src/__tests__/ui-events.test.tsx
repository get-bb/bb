// @vitest-environment jsdom
import { appRealtime } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { definePlugin } from "../app.js";
import { defineService, event, Shell } from "../index.js";
import { addedTo, loadPluginApp, renderSlot } from "../testing/app.js";

const Jobs = defineService("jobs", {
  done: event(z.string().transform((id) => id.length)),
});

function realtime() {
  const owner = new AbortController();
  const stopped = vi.fn();
  let receive!: Parameters<Parameters<typeof appRealtime>[2]>[0];
  const events = appRealtime("jobs", owner.signal, (listener) => {
    receive = listener;
    return stopped;
  });
  return {
    events,
    owner,
    stopped,
    send: (payload: unknown, channel = "ping", pluginId = "jobs") =>
      receive({ pluginId, channel, payload }),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("hears checked events in an app entry, once or until it stops listening", async () => {
  const every: number[] = [];
  const once: number[] = [];
  const scoped: number[] = [];
  const end = new AbortController();
  let stop!: () => void;
  const app = await loadPluginApp(
    definePlugin({
      inject: [Jobs, Shell],
      apply(ctx) {
        stop = ctx.on("jobs/done", (length) => void every.push(length));
        ctx.once("jobs/done", (length) => void once.push(length));
        ctx.on("jobs/done", (length) => void scoped.push(length), {
          signal: end.signal,
        });
        ctx.shell.homepageSection.add({
          id: "home",
          title: "Home",
          component: () => null,
        });
      },
    }),
    { pluginId: "jobs" },
  );
  const [home] = addedTo(app, Shell, "homepageSection");
  const view = renderSlot(home!, { projectId: null });
  const emit = async (payload: unknown) => {
    await view.emitRealtime("svc.jobs.done", payload);
    await settle();
  };
  await emit(42);
  await emit("hello");
  end.abort();
  await emit("ok");
  stop();
  await emit("late");
  expect(every).toEqual([5, 2]);
  expect(once).toEqual([5]);
  expect(scoped).toEqual([5]);
});

it("keeps to one plugin and one event, in order, until the entry stops", async () => {
  const { events, owner, send, stopped } = realtime();
  const slow = z.string().transform(async (text) => {
    if (text === "slow") await settle();
    return text;
  });
  const seen: string[] = [];
  const release = events.on({ name: "ping", schema: slow }, (text) =>
    seen.push(text),
  );
  send("other event", "pong");
  send("other plugin", "ping", "tasks");
  send(42);
  send("slow");
  send("fast");
  await vi.waitFor(() => expect(seen).toEqual(["slow", "fast"]));
  send("late");
  owner.abort();
  release();
  send("later");
  await settle();
  expect(seen).toEqual(["slow", "fast"]);
  expect(stopped).toHaveBeenCalledOnce();
});

it("drops an event that is still being checked when its listener goes", async () => {
  const { events, owner, send, stopped } = realtime();
  const listener = vi.fn();
  const end = new AbortController();
  let finish!: () => void;
  const checked = new Promise<void>((resolve) => (finish = resolve));
  const schema = z.string().transform(async (text) => {
    await checked;
    return text;
  });
  events.on({ name: "ping", schema }, listener, { signal: end.signal });
  send("dropped");
  await settle();
  end.abort();
  finish();
  await settle();
  expect(listener).not.toHaveBeenCalled();
  expect(stopped).toHaveBeenCalledOnce();
  expect(owner.signal.aborted).toBe(false);
});

it("goes on after a listener fails", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { events, send } = realtime();
    const seen: string[] = [];
    events.on({ name: "ping", schema: z.string() }, (text) => {
      if (text === "bad") throw new Error("Broken listener");
      seen.push(text);
    });
    send("bad");
    send("good");
    await vi.waitFor(() => expect(seen).toEqual(["good"]));
    expect(error).toHaveBeenCalledExactlyOnceWith(
      "Plugin event delivery failed",
      "jobs",
      "ping",
    );
  } finally {
    error.mockRestore();
  }
});
