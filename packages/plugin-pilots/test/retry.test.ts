import { ServiceGraph } from "@bb/plugin-runtime";
import { describeServices } from "@get-bb/plugin";
import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makeQueueEntry,
  makeThreadResponse,
  makeTurnFailedEvent,
} from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { createProvider } from "../retry/provider.js";
import { createWorkflows } from "../retry/workflows.js";
import {
  readRetryHandoff,
  RETRY_DECISION_WAIT_MS,
} from "../../../plugins/workflows/src/retry-handoff.js";
import { source } from "./source.js";

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

const threadId = "worker";
const requestId = "creq_2222222222";

it("hands off a committed retry, respects a final refusal and never sends a failed command twice", async () => {
  const failures = vi.fn();
  const graph = new ServiceGraph(failures);
  const provider = createProvider();
  const consumer = createWorkflows();
  const release = gate<void>();
  let queued = false;
  const retry = createFakePluginHost({
    pluginId: "provider-retry",
    sdk: {
      threads: {
        retry: async ({ turnRequestId }) => {
          await release.promise;
          queued = true;
          return {
            ok: true,
            delivery: "queued",
            turnRequestId,
            attempt: 2,
            queuedMessageId: "queued_1",
            waitingOn: { kind: "time" },
            sendAt: null,
          };
        },
      },
    },
  });
  const workflows = createFakePluginHost({
    pluginId: "workflows",
    agentSkillIds: ["workflows"],
    sdk: {
      threads: {
        get: async () => makeThreadResponse({ id: threadId, status: "error" }),
        queue: {
          list: async () =>
            queued
              ? [
                  makeQueueEntry({
                    threadId,
                    payload: {
                      kind: "retry",
                      retryOfTurnRequestId: requestId,
                      attempt: 2,
                      reason: "Provider overloaded",
                    },
                  }),
                ]
              : [],
        },
        events: { list: async () => [{ data: { requestId } }] },
      },
    },
  });
  const handoff = (now = 0) =>
    readRetryHandoff(workflows.bb, consumer.readDecision, {
      threadId,
      failedAt: 0,
      now,
    });
  const fail = (attemptNumber = 1) =>
    retry.harness.behavior.emitThreadEvent(
      "turn.failed",
      makeTurnFailedEvent({
        threadId,
        requestId,
        attemptNumber,
        errorInfo: {
          category: "overloaded",
          providerCode: null,
          httpStatusCode: 529,
        },
      }),
    );
  try {
    await testFactory(consumer.preview)(workflows.bb);
    await graph.install(source("workflows", consumer.service));
    expect(await handoff()).toEqual({ kind: "re-run" });
    await testFactory(provider.preview)(retry.bb);
    await graph.install(source("provider-retry", provider.service));
    expect(await handoff()).toEqual({ kind: "wait" });
    expect(await handoff(RETRY_DECISION_WAIT_MS)).toEqual({ kind: "re-run" });
    const running = fail();
    await vi.waitFor(() =>
      expect(retry.harness.sdk.callsTo("threads.retry")).toHaveLength(1),
    );
    expect(await consumer.readDecision(threadId)).toBeNull();
    release.resolve();
    expect((await running).errors).toEqual([]);
    expect(await handoff()).toMatchObject({ kind: "stand-down" });
    expect(await consumer.readDecision(threadId)).toEqual({
      requestId,
      decision: { kind: "retry", reason: "Provider overloaded" },
    });
    expect(
      await retry.harness.callRpc("decision.get", { threadId }),
    ).toMatchObject({
      requestId,
      decision: { kind: "retry", sendAt: expect.any(Number) },
      observedAt: expect.any(Number),
    });
    await graph.remove("provider-retry");
    expect(await consumer.readDecision(threadId)).toBe("absent");
    expect(await handoff()).toMatchObject({ kind: "stand-down" });
    queued = false;
    expect(await handoff()).toEqual({ kind: "re-run" });
    await graph.install(source("provider-retry", provider.service));
    expect((await fail(5)).errors).toEqual([]);
    expect(await handoff()).toEqual({
      kind: "give-up",
      reason: "attempts-exhausted",
    });
    retry.harness.sdk.stub("threads.retry", async () => {
      throw Error("queue refused");
    });
    expect((await fail()).errors).toHaveLength(1);
    expect(await handoff()).toEqual({
      kind: "give-up",
      reason: "attempts-exhausted",
    });
    expect(retry.harness.sdk.callsTo("threads.retry")).toHaveLength(2);
    for (const method of [
      "plugins.callRpc",
      "plugins.experimental_discoverRpc",
    ])
      expect(workflows.harness.sdk.callsTo(method)).toHaveLength(0);
    expect(failures).not.toHaveBeenCalled();
  } finally {
    release.resolve();
    await graph.stop();
    await workflows.harness.dispose();
    await retry.harness.dispose();
  }
});

it("rejects a broken or retired optional reader, without replaying against a replacement", async () => {
  const graph = new ServiceGraph(vi.fn());
  const consumer = createWorkflows();
  const entered = gate<void>();
  const held = gate<null>();
  const read = vi
    .fn()
    .mockResolvedValueOnce({ requestId })
    .mockRejectedValueOnce(Error("decision refused"))
    .mockImplementationOnce(() => {
      entered.resolve();
      return held.promise;
    });
  const next = vi.fn().mockResolvedValue(null);
  const offer = (pluginId: string, get: () => Promise<unknown>) => ({
    pluginId,
    manifest: describeServices({ provides: [RetryDecisions] }),
    apply(scope: import("@bb/plugin-runtime").ServiceActivation) {
      scope.provide(RetryDecisions.id, { get });
    },
  });
  try {
    await graph.install(
      source("workflows", consumer.service),
      offer("alternate", read),
    );
    await expect(consumer.readDecision(threadId)).rejects.toThrow();
    await expect(consumer.readDecision(threadId)).rejects.toThrow(
      "decision refused",
    );
    const pending = expect(consumer.readDecision(threadId)).rejects.toThrow();
    await entered.promise;
    await graph.install(offer("alternate", next));
    await pending;
    expect(read).toHaveBeenCalledTimes(3);
    expect(next).not.toHaveBeenCalled();
    expect(await consumer.readDecision(threadId)).toBeNull();
    await graph.remove("workflows");
    await expect(consumer.readDecision(threadId)).rejects.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    held.resolve(null);
    await graph.stop();
  }
});
