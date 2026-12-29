import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createFakePluginHost, startPlugin } from "../bb-only/testing/index.js";
import { definePlugin as defineHost } from "../host.js";
import { defineService, event, method } from "../index.js";
import { definePlugin } from "../server.js";
import { startHost } from "../testing/host.js";
import { startWith } from "./core-calls.js";

const Machine = defineService(
  "links/machine",
  {
    run: method({ input: z.string(), output: z.number() }),
    progress: event(z.number()),
  },
  { on: "host" },
);
const aborted = { name: "AbortError" };
const ended = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );

describe("a machine's worker", () => {
  it("mounts once, serves calls side by side, and cleans up in reverse", async () => {
    const trace: string[] = [];
    const worker = startHost(
      defineHost({
        provides: [Machine],
        apply(ctx) {
          trace.push(ctx.paths.dataDir);
          ctx.effect(() => () => void trace.push("last"));
          ctx.effect(() => async () => {
            trace.push(ctx.signal.aborted ? "aborted" : "live");
          });
          let count = 0;
          const machine = ctx.provide(Machine, {
            async run(input, call) {
              const turn = ++count;
              const lease = call.retainWorker();
              try {
                await machine.emit("progress", turn);
                if (input === "wait") await ended(call.signal);
                if (ctx.signal.aborted) return -1;
                return call.signal.aborted ? 0 : turn;
              } finally {
                await lease.dispose();
              }
            },
          });
        },
      }),
      { paths: { dataDir: "data", tempDir: "temp" } },
    );
    const machine = worker.service(Machine);
    const emitted = () => worker.emitted(Machine, "progress");
    await expect(
      machine.run("wait", { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject(aborted);
    expect(trace).toEqual([]);

    const caller = new AbortController();
    const first = machine.run("wait", { signal: caller.signal });
    await vi.waitFor(() => expect(emitted()).toEqual([1]));
    expect(await machine.run("go")).toBe(2);
    expect(worker.retained).toBe(1);
    caller.abort();
    expect(await first).toBe(0);
    expect(worker.retained).toBe(0);
    expect(trace).toEqual(["data"]);

    const last = machine.run("wait");
    await vi.waitFor(() => expect(emitted()).toEqual([1, 2, 3]));
    await worker.stop();
    expect(await last).toBe(-1);
    expect(trace).toEqual(["data", "aborted", "last"]);
  });

  it("cleans up a failed start once, and serves nothing from it", async () => {
    const cleanup = vi.fn();
    const run = vi.fn(() => 1);
    const worker = startHost(
      defineHost({
        provides: [Machine],
        apply(ctx) {
          ctx.provide(Machine, { run });
          ctx.effect(() => cleanup);
          throw new Error("no setup");
        },
      }),
    );
    const machine = worker.service(Machine);
    await expect(machine.run("a")).rejects.toThrow("no setup");
    expect(cleanup).toHaveBeenCalledOnce();
    await expect(machine.run("b")).rejects.toThrow("no setup");
    await worker.stop();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("a machine as the server sees it", () => {
  it("ends a call with its caller or the plugin, and checks both sides of it", async () => {
    const { ctx, harness, stop } = await startWith([Machine], {
      experimental_callHostRpc: async ({ input, signal }) => {
        if (input === "bad") return "text";
        if (input === "wait") {
          await ended(signal!);
          throw signal!.reason;
        }
        return 7;
      },
    });
    const { run } = ctx.linksMachine;
    const calls = harness.experimental_hostRpcCalls;
    const caller = new AbortController();
    const first = expect(
      run("one", "wait", { signal: caller.signal }),
    ).rejects.toMatchObject(aborted);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    caller.abort();
    await first;
    expect(await run("one", "go", { timeoutMs: 4500 })).toBe(7);
    expect(calls[1]).toMatchObject({
      method: "svc.links.machine.run",
      input: "go",
      hostId: "one",
      timeoutMs: 4500,
    });
    await expect(run("one", 1 as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(run("", "go")).rejects.toThrow("needs a machine id");
    expect(calls).toHaveLength(2);
    await expect(run("one", "bad")).rejects.toMatchObject({
      code: "invalid_output",
    });
    const second = expect(
      run("two", "wait", { signal: new AbortController().signal }),
    ).rejects.toMatchObject(aborted);
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    await stop();
    await second;
    await expect(run("one", "go")).rejects.toMatchObject(aborted);
    expect(calls).toHaveLength(4);
  });

  it("hears a machine's events with the machine they came from, until it stops", async () => {
    const { bb, harness } = createFakePluginHost({ pluginId: "links" });
    const heard: unknown[] = [];
    const plugin = await startPlugin(
      definePlugin({
        inject: [Machine],
        apply(ctx) {
          ctx.on("links/machine/progress", (value, { hostId }) => {
            heard.push([hostId, value]);
          });
          ctx.on("links/machine/progress", () => void heard.push("no"))();
        },
      }),
      { bb },
    );
    const emit = (payload: unknown) =>
      harness.experimental_emitHostSignal(
        "one",
        "svc.links.machine.progress",
        payload,
      );
    await emit(3);
    await expect(emit("bad")).rejects.toMatchObject({ code: "invalid_input" });
    await plugin.stop();
    await emit(4);
    expect(heard).toEqual([["one", 3]]);
  });
});
