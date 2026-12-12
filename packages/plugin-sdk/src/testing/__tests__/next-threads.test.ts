import { expect, it } from "vitest";
import {
  definePlugin,
  testFactory,
  threads,
  type Threads,
} from "../../next.js";
import { createFakePluginHost, makeQueueEntry } from "../index.js";

async function mount(id: string) {
  const host = createFakePluginHost({ pluginId: id });
  let bound: Threads | undefined;
  const entry = definePlugin({
    inject: { work: threads },
    apply(ctx) {
      expect(ctx).not.toHaveProperty("legacy");
      expect(ctx).not.toHaveProperty("threads");
      bound = ctx.work;
    },
  });
  expect(entry.inject).toEqual({ work: "@bb/threads" });
  await testFactory(entry)(host.bb);
  if (!bound) throw new Error("missing injected service");
  return { api: bound, harness: host.harness };
}

it("uses the consumer's own SDK and projects only the selected row's identity", async () => {
  const first = await mount("one");
  const second = await mount("two");
  const row = makeQueueEntry({ id: "pending", threadId: "thread" });
  const sdk = first.harness.sdk;
  sdk.stub("threads.queue.list", async () => [row]);
  sdk.stub("threads.queuedMessages.send", async () => ({
    ok: true,
    delivery: "sent",
  }));
  sdk.stub("threads.queuedMessages.delete", async () => ({ ok: true }));
  const { list, send, cancel } = first.api.queue;
  const [pending] = await list({ threadId: "thread" });
  if (!pending) throw new Error("missing row");
  await expect(send(pending)).resolves.toEqual({ ok: true, delivery: "sent" });
  await send(pending, "steer");
  await cancel(pending);
  const target = { threadId: "thread", queuedMessageId: "pending" };
  expect(sdk.callsTo("threads.queuedMessages.send")).toEqual([
    [{ ...target, mode: "auto" }],
    [{ ...target, mode: "steer" }],
  ]);
  expect(sdk.callsTo("threads.queuedMessages.delete")).toEqual([[target]]);
  expect(second.harness.sdk.calls).toEqual([]);
  await first.harness.dispose();
  await second.harness.dispose();
});

it("propagates retry failures once, and never calls a retired service", async () => {
  const { api, harness } = await mount("plugin");
  const error = new Error("turn moved on");
  harness.sdk.stub("threads.retry", async () => {
    throw error;
  });
  await expect(
    api.retry("thread", {
      turnRequestId: "failed",
      sendAt: 123,
      reason: "reset",
    }),
  ).rejects.toBe(error);
  expect(harness.sdk.callsTo("threads.retry")).toEqual([
    [
      {
        threadId: "thread",
        turnRequestId: "failed",
        sendAt: 123,
        reason: "reset",
      },
    ],
  ]);
  await harness.dispose();
  const row = { threadId: "thread", id: "q" };
  for (const action of [
    api.retry("thread"),
    api.queue.list(),
    api.queue.send(row),
    api.queue.cancel(row),
  ]) {
    await expect(action).rejects.toMatchObject({ name: "AbortError" });
  }
  expect(harness.sdk.calls).toHaveLength(1);
});

it("cancels queue reads with either signal and skips pre-cancelled requests", async () => {
  const { api, harness } = await mount("plugin");
  const signals: AbortSignal[] = [];
  harness.sdk.stub(
    "threads.queue.list",
    async ({ signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  );
  const controller = new AbortController();
  const pending = api.queue.list({ signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    api.queue.list({ signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const next = expect(api.queue.list()).rejects.toMatchObject({
    name: "AbortError",
  });
  await harness.dispose();
  await next;
  expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});
