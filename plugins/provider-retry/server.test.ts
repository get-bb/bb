import { ProviderRetry, type RetryAvailability } from "./contract.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  type CreateFakePluginHostOptions,
} from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { makeQueueEntry, makeTurnFailedEvent } from "@get-bb/plugin/testing";
import type { PluginTurnFailedEvent } from "@get-bb/plugin-sdk";
import entry from "./server.js";
import {
  MAX_RETRY_ATTEMPTS,
  OVERLOAD_RETRY_BASE_MS,
  RESET_BUFFER_MS,
  RESET_JITTER_MS,
  UNAVAILABLE_RETRY_BASE_MS,
  decideRetry,
} from "./src/retry-policy.js";

const V1_AVAILABILITY = "provider-retry.v1.availability";

type QueueEntry = ReturnType<typeof makeQueueEntry>;

const NOW_MS = Date.parse("2026-08-05T12:00:00.000Z");
const RESET_AT_MS = NOW_MS + 5 * 60 * 60 * 1_000;
const THREAD_ID = "thread-limited";
const REQUEST_ID = "creq_aaaaaaaaaa";
const PLUGIN_ID = "provider-retry";

type RateLimits = NonNullable<PluginTurnFailedEvent["rateLimits"]>;

function rateLimits(overrides: Partial<RateLimits> = {}): RateLimits {
  return {
    providerId: "codex",
    status: "blocked",
    kind: "subscription-window",
    windows: [
      {
        providerKey: "primary",
        label: "Current session",
        status: "blocked",
        resetsAtMs: RESET_AT_MS,
      },
    ],
    reachedReason: "rate_limit_reached",
    overageStatus: null,
    overageReason: null,
    ...overrides,
  };
}

function failure(
  overrides: Partial<PluginTurnFailedEvent> = {},
): PluginTurnFailedEvent {
  return makeTurnFailedEvent({
    threadId: THREAD_ID,
    requestId: REQUEST_ID,
    errorInfo: {
      category: "rate-limit",
      providerCode: "usage_limit_reached",
      httpStatusCode: 429,
    },
    rateLimits: rateLimits(),
    ...overrides,
  });
}

function overloadedFailure(
  overrides: Partial<PluginTurnFailedEvent> = {},
): PluginTurnFailedEvent {
  return failure({
    errorInfo: {
      category: "overloaded",
      providerCode: "serverOverloaded",
      httpStatusCode: 529,
    },
    rateLimits: null,
    ...overrides,
  });
}

function queuedRetry(overrides: Partial<QueueEntry> = {}): QueueEntry {
  return makeQueueEntry({
    id: "queued_1",
    threadId: THREAD_ID,
    sendAt: RESET_AT_MS + RESET_BUFFER_MS,
    waitingOn: { kind: "time" },
    payload: {
      kind: "retry",
      retryOfTurnRequestId: REQUEST_ID,
      attempt: 2,
      reason: "Rate limited",
    },
    ...overrides,
  });
}

interface QueuedMessageTarget {
  threadId: string;
  queuedMessageId: string;
}
interface QueuedMessageSend extends QueuedMessageTarget {
  mode: string;
}

interface RetryRequest {
  threadId: string;
  turnRequestId?: string;
  sendAt?: number;
  reason?: string;
}

function createHost(
  queued: QueueEntry[] = [],
  plugins: NonNullable<CreateFakePluginHostOptions["sdk"]>["plugins"] = {
    experimental_discoverRpc: async () => [],
  },
) {
  const deleted: QueuedMessageTarget[] = [];
  const sent: QueuedMessageSend[] = [];
  const retries: RetryRequest[] = [];
  const sdk: CreateFakePluginHostOptions["sdk"] = {
    plugins,
    threads: {
      queue: { list: async () => queued },
      retry: async (args: RetryRequest) => {
        retries.push(args);
        return {
          ok: true,
          delivery: "queued",
          turnRequestId: args.turnRequestId ?? REQUEST_ID,
          attempt: 2,
          queuedMessageId: "queued_1",
          waitingOn: { kind: "time" },
          sendAt: args.sendAt ?? null,
        };
      },
      queuedMessages: {
        delete: async (args: QueuedMessageTarget) => {
          deleted.push(args);
          return { ok: true };
        },
        send: async (args: QueuedMessageSend) => {
          sent.push(args);
          return { ok: true };
        },
      },
    },
  };
  return {
    ...createFakePluginHost({ pluginId: PLUGIN_ID, sdk }),
    deleted,
    retries,
    sent,
  };
}

describe("provider retry policy", () => {
  it("waits for the reported reset plus a buffer, jittered within its bound", () => {
    const earliest = decideRetry({
      availability: { kind: "not-routed" },
      failure: failure(),
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0,
    });
    const latest = decideRetry({
      availability: { kind: "not-routed" },
      failure: failure(),
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0.999_999,
    });
    expect(earliest).toEqual({
      kind: "retry",
      sendAt: RESET_AT_MS + RESET_BUFFER_MS,
      reason: "Rate limited",
    });
    expect(latest.kind).toBe("retry");
    if (latest.kind !== "retry") return;
    expect(latest.sendAt).toBeGreaterThan(RESET_AT_MS + RESET_BUFFER_MS);
    expect(latest.sendAt).toBeLessThan(
      RESET_AT_MS + RESET_BUFFER_MS + RESET_JITTER_MS,
    );
  });

  it("never schedules a retry in the past when the reset has already passed", () => {
    const decision = decideRetry({
      availability: { kind: "not-routed" },
      failure: failure({
        rateLimits: rateLimits({
          windows: [
            {
              providerKey: "primary",
              label: "Current session",
              status: "blocked",
              resetsAtMs: NOW_MS - 60_000,
            },
          ],
        }),
      }),
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0,
    });
    expect(decision).toEqual({
      kind: "retry",
      sendAt: NOW_MS + RESET_BUFFER_MS,
      reason: "Rate limited",
    });
  });

  it("waits for the latest blocked window, not the first to open", () => {
    const weekly = RESET_AT_MS + 48 * 60 * 60 * 1_000;
    const decision = decideRetry({
      availability: { kind: "not-routed" },
      failure: failure({
        rateLimits: rateLimits({
          windows: [
            {
              providerKey: "session",
              label: "Session",
              status: "blocked",
              resetsAtMs: RESET_AT_MS,
            },
            {
              providerKey: "weekly",
              label: "Weekly",
              status: "blocked",
              resetsAtMs: weekly,
            },
          ],
        }),
      }),
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0,
    });
    expect(decision).toEqual({
      kind: "retry",
      sendAt: weekly + RESET_BUFFER_MS,
      reason: "Rate limited",
    });
  });

  it("declines a reset beyond the configured maximum wait", () => {
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure(),
        maximumWaitMs: 60 * 60 * 1_000,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "beyond-maximum-wait" });
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure(),
        maximumWaitMs: 24 * 60 * 60 * 1_000,
        now: NOW_MS,
        random: 0,
      }).kind,
    ).toBe("retry");
  });

  it("retries overloads with exponential backoff and bounded jitter", () => {
    const overloaded = overloadedFailure();
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: overloaded,
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({
      kind: "retry",
      sendAt: NOW_MS + OVERLOAD_RETRY_BASE_MS,
      reason: "Provider overloaded",
    });
    const fourthAttempt = decideRetry({
      availability: { kind: "not-routed" },
      failure: { ...overloaded, attemptNumber: 4 },
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0.999_999,
    });
    expect(fourthAttempt.kind).toBe("retry");
    if (fourthAttempt.kind !== "retry") return;
    const fourthDelay = OVERLOAD_RETRY_BASE_MS * 2 ** 3;
    expect(fourthAttempt.sendAt).toBeGreaterThan(NOW_MS + fourthDelay);
    expect(fourthAttempt.sendAt).toBeLessThan(NOW_MS + fourthDelay * 2);
  });

  it.each<{ name: string; errorInfo: PluginTurnFailedEvent["errorInfo"] }>([
    {
      name: "Claude Code behind an unreachable Account Pooler",
      errorInfo: {
        category: "internal",
        providerCode: null,
        httpStatusCode: 502,
      },
    },
    {
      name: "Codex behind an unreachable Account Pooler",
      errorInfo: {
        category: "stream-disconnected",
        providerCode: "responseStreamDisconnected",
        httpStatusCode: 502,
      },
    },
    {
      name: "Codex native retry exhaustion on a gateway error",
      errorInfo: {
        category: "too-many-failed-attempts",
        providerCode: "responseTooManyFailedAttempts",
        httpStatusCode: 503,
      },
    },
    {
      name: "a provider connection failure",
      errorInfo: {
        category: "connection-failed",
        providerCode: "httpConnectionFailed",
        httpStatusCode: null,
      },
    },
  ])("retries $name with backoff that starts at a minute", ({ errorInfo }) => {
    const unavailable = failure({ errorInfo, rateLimits: null });
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: unavailable,
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({
      kind: "retry",
      sendAt: NOW_MS + UNAVAILABLE_RETRY_BASE_MS,
      reason: "Provider unavailable",
    });
    const fourthAttempt = decideRetry({
      availability: { kind: "not-routed" },
      failure: { ...unavailable, attemptNumber: 4 },
      maximumWaitMs: null,
      now: NOW_MS,
      random: 0.999_999,
    });
    expect(fourthAttempt.kind).toBe("retry");
    if (fourthAttempt.kind !== "retry") return;
    const fourthDelay = UNAVAILABLE_RETRY_BASE_MS * 2 ** 3;
    expect(fourthAttempt.sendAt).toBeGreaterThan(NOW_MS + fourthDelay);
    expect(fourthAttempt.sendAt).toBeLessThan(NOW_MS + fourthDelay * 2);
  });

  it("declines failures that are not retryable, and limits that do not reset", () => {
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure({
          errorInfo: {
            category: "unauthorized",
            providerCode: null,
            httpStatusCode: 401,
          },
        }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "not-retryable" });
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure({ rateLimits: null }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "no-rate-limit-state" });
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure({ rateLimits: rateLimits({ kind: "credits" }) }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "not-resettable" });
  });

  it("gives up once a turn has been retried its maximum number of times", () => {
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure({ attemptNumber: MAX_RETRY_ATTEMPTS }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "attempts-exhausted" });
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: failure({ attemptNumber: MAX_RETRY_ATTEMPTS - 1 }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }).kind,
    ).toBe("retry");
    expect(
      decideRetry({
        availability: { kind: "not-routed" },
        failure: overloadedFailure({ attemptNumber: MAX_RETRY_ATTEMPTS }),
        maximumWaitMs: null,
        now: NOW_MS,
        random: 0,
      }),
    ).toEqual({ kind: "decline", reason: "attempts-exhausted" });
  });
});

describe("provider retry plugin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("listens for one event and answers no hook", async () => {
    const host = createHost();
    await startPlugin(entry, host);

    expect(host.harness.registrations.settingsDescriptors).toEqual({
      maximumWait: {
        type: "select",
        label: "Maximum automatic wait",
        description:
          "Do not schedule a subscription-limit retry when its reset is farther away than this.",
        options: ["6 hours", "24 hours", "No limit"],
        default: "6 hours",
      },
    });
    expect(host.harness.registrations.threadEventHandlers["turn.failed"]).toBe(
      1,
    );
    expect(host.harness.registrations.hooks["message.dispatch"]).toBeNull();
    expect(
      host.harness.registrations.cli?.commands.map((command) => command.name),
    ).toEqual(["status", "explain", "cancel", "retry"]);
    await host.harness.dispose();
  });

  it("publishes a failure's decision only once its retry is queued", async () => {
    const host = createHost();
    let releaseRetry = () => {};
    host.harness.sdk.stub("threads.retry", async (args: RetryRequest) => {
      await new Promise<void>((resolve) => {
        releaseRetry = resolve;
      });
      host.retries.push(args);
      return {
        ok: true,
        delivery: "queued",
        turnRequestId: REQUEST_ID,
        attempt: 2,
        queuedMessageId: "queued_1",
        waitingOn: { kind: "time" },
        sendAt: args.sendAt ?? null,
      } as never;
    });
    await startPlugin(entry, host);
    expect(
      host.harness.registrations.experimental_publishedRpcMethods,
    ).toContainEqual(expect.objectContaining({ method: "decision.get" }));

    const handled = host.harness.behavior.emitThreadEvent(
      "turn.failed",
      overloadedFailure(),
    );
    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.retry")).toHaveLength(1),
    );
    await expect(
      host.harness.callRpc("decision.get", { threadId: THREAD_ID }),
    ).resolves.toBeNull();
    releaseRetry();
    await handled;

    await expect(
      host.harness.callRpc("decision.get", { threadId: THREAD_ID }),
    ).resolves.toMatchObject({
      requestId: REQUEST_ID,
      decision: { kind: "retry", reason: "Provider overloaded" },
    });
    await host.harness.dispose();
  });

  it("asks core to retry the failed turn at the reset window", async () => {
    const host = createHost();
    await startPlugin(entry, host);

    const { errors } = await host.harness.behavior.emitThreadEvent(
      "turn.failed",
      failure(),
    );

    expect(errors).toEqual([]);
    expect(host.retries).toHaveLength(1);
    const retry = host.retries[0];
    expect(retry?.threadId).toBe(THREAD_ID);
    expect(retry?.turnRequestId).toBe(REQUEST_ID);
    expect(retry?.sendAt).toBeGreaterThanOrEqual(RESET_AT_MS + RESET_BUFFER_MS);
    expect(retry?.reason).toBe("Rate limited");
    await host.harness.dispose();
  });

  it.each<{
    availability: RetryAvailability;
    scheduled: boolean;
    reason: string;
  }>([
    {
      availability: { kind: "ready" },
      scheduled: true,
      reason: "Rate limited",
    },
    {
      availability: { kind: "blocked", retryAt: RESET_AT_MS },
      scheduled: true,
      reason: "Rate limited",
    },
    {
      availability: { kind: "blocked", retryAt: NOW_MS + 7 * 3_600_000 },
      scheduled: false,
      reason: "beyond-maximum-wait",
    },
    {
      availability: { kind: "unavailable", reason: "reset-unknown" },
      scheduled: false,
      reason: "pool-unavailable",
    },
  ])(
    "uses pool availability $availability and records an explainable decision",
    async ({ availability, scheduled, reason }) => {
      const host = createHost([], {
        experimental_discoverRpc: async () => [
          {
            pluginId: "account-pool",
            displayName: "Account Pooler",
            method: V1_AVAILABILITY,
          },
        ],
        callRpc: async () => availability,
      });
      await startPlugin(entry, host);
      expect(
        (await host.harness.behavior.emitThreadEvent("turn.failed", failure()))
          .errors,
      ).toEqual([]);
      expect(host.retries).toHaveLength(scheduled ? 1 : 0);
      const explained = await host.harness.runCli([
        "explain",
        THREAD_ID,
        "--json",
      ]);
      expect(explained.exitCode).toBe(0);
      const expected = {
        requestId: REQUEST_ID,
        availability,
        decision: { kind: scheduled ? "retry" : "decline", reason },
      };
      expect(JSON.parse(explained.stdout)).toMatchObject({
        threadId: THREAD_ID,
        diagnostic: expected,
      });
      expect(
        await host.harness.behavior.callRpc("decision.get", {
          threadId: THREAD_ID,
        }),
      ).toMatchObject(expected);
      await host.harness.dispose();
    },
  );

  it("asks plugins that listen before sources that only publish the V1 method", async () => {
    const callRpc = vi.fn(async () => ({ kind: "not-routed" }));
    const host = createHost([], {
      experimental_discoverRpc: async () =>
        ["account-pool", "old-pool"].map((pluginId) => ({
          pluginId,
          displayName: pluginId,
          method: V1_AVAILABILITY,
        })),
      callRpc,
    });
    const started = await startPlugin(entry, host);
    const ask = vi.fn(() => ({ kind: "not-routed" as const }));
    started.listener(ProviderRetry, "account-pool")(
      "provider-retry/availability",
      ask,
    );
    await host.harness.behavior.emitThreadEvent("turn.failed", failure());
    expect(ask).toHaveBeenCalledExactlyOnceWith({
      threadId: THREAD_ID,
      requestId: REQUEST_ID,
    });
    expect(callRpc).toHaveBeenCalledOnce();
    expect(callRpc.mock.calls[0]).toMatchObject([{ pluginId: "old-pool" }]);
    expect(
      await started.service(ProviderRetry).decision(THREAD_ID),
    ).toMatchObject({ requestId: REQUEST_ID });
    await host.harness.dispose();
  });

  it("retries a pooled HTTP 429 wrapped by Codex native retry exhaustion", async () => {
    const host = createHost([], {
      experimental_discoverRpc: async () => [
        {
          pluginId: "account-pool",
          displayName: "Account Pooler",
          method: V1_AVAILABILITY,
        },
      ],
      callRpc: async () => ({ kind: "blocked", retryAt: RESET_AT_MS }),
    });
    await startPlugin(entry, host);
    const result = await host.harness.behavior.emitThreadEvent(
      "turn.failed",
      failure({
        errorInfo: {
          category: "too-many-failed-attempts",
          providerCode: "responseTooManyFailedAttempts",
          httpStatusCode: 429,
        },
        rateLimits: null,
      }),
    );
    expect(result.errors).toEqual([]);
    expect(host.retries).toHaveLength(1);
    expect(host.retries[0]?.sendAt).toBeGreaterThanOrEqual(
      RESET_AT_MS + RESET_BUFFER_MS,
    );
    await host.harness.dispose();
  });

  it("retries a turn the Account Pooler failed because it could not reach the provider", async () => {
    const host = createHost();
    await startPlugin(entry, host);
    const result = await host.harness.behavior.emitThreadEvent(
      "turn.failed",
      failure({
        errorInfo: {
          category: "internal",
          providerCode: null,
          httpStatusCode: 502,
        },
        rateLimits: null,
      }),
    );
    expect(result.errors).toEqual([]);
    expect(host.retries).toHaveLength(1);
    expect(host.retries[0]?.reason).toBe("Provider unavailable");
    expect(host.retries[0]?.sendAt).toBeGreaterThanOrEqual(
      NOW_MS + UNAVAILABLE_RETRY_BASE_MS,
    );
    await host.harness.dispose();
  });

  it("reports a broken availability source instead of using a stale provider snapshot", async () => {
    const host = createHost([], {
      experimental_discoverRpc: async () => [
        {
          pluginId: "account-pool",
          displayName: "Account Pooler",
          method: V1_AVAILABILITY,
        },
      ],
      callRpc: async () => {
        throw new Error("source stopped");
      },
    });
    await startPlugin(entry, host);
    expect(
      (await host.harness.behavior.emitThreadEvent("turn.failed", failure()))
        .errors,
    ).toEqual([]);
    expect(host.retries).toEqual([]);
    expect(
      (await host.harness.runCli(["explain", THREAD_ID])).stdout,
    ).toContain("source-unavailable");
    await host.harness.dispose();
  });

  it("waits no longer than the setting allows", async () => {
    const host = createHost();
    const started = await startPlugin(entry, host);
    const beyondSixHours = failure({
      rateLimits: rateLimits({
        windows: [
          {
            providerKey: "primary",
            label: "Weekly",
            status: "blocked",
            resetsAtMs: NOW_MS + 7 * 60 * 60 * 1_000,
          },
        ],
      }),
    });

    await host.harness.behavior.emitThreadEvent("turn.failed", beyondSixHours);
    expect(host.retries).toEqual([]);

    await started.stop();
    await host.harness.dispose();
    const patient = createHost();
    await startPlugin(entry, {
      ...patient,
      settings: { maximumWait: "No limit" },
    });
    await patient.harness.behavior.emitThreadEvent(
      "turn.failed",
      beyondSixHours,
    );
    expect(patient.retries).toHaveLength(1);
    await patient.harness.dispose();
  });

  it("reports pending retries from the queue rather than private state", async () => {
    const host = createHost([queuedRetry()]);
    await startPlugin(entry, host);

    const status = await host.harness.runCli(["status", THREAD_ID, "--json"]);
    expect(status.exitCode).toBe(0);
    expect(JSON.parse(status.stdout ?? "")).toEqual({
      retries: [
        {
          id: "queued_1",
          threadId: THREAD_ID,
          sendAt: RESET_AT_MS + RESET_BUFFER_MS,
        },
      ],
    });
    expect(
      host.harness.inspection.sdk.callsTo("threads.queue.list")[0]?.[0],
    ).toEqual({ threadId: THREAD_ID, signal: expect.any(AbortSignal) });
    await host.harness.dispose();
  });

  it("cancels by deleting the queued row and retries by sending it now", async () => {
    const host = createHost([queuedRetry()]);
    await startPlugin(entry, host);

    const cancelled = await host.harness.runCli(["cancel", THREAD_ID]);
    expect(cancelled.exitCode).toBe(0);
    expect(host.deleted).toEqual([
      { threadId: THREAD_ID, queuedMessageId: "queued_1" },
    ]);

    const retried = await host.harness.runCli(["retry", THREAD_ID]);
    expect(retried.exitCode).toBe(0);
    expect(host.sent).toEqual([
      { threadId: THREAD_ID, queuedMessageId: "queued_1", mode: "auto" },
    ]);
    await host.harness.dispose();
  });

  it("reports no pending retry when no row is queued", async () => {
    const host = createHost();
    await startPlugin(entry, host);

    const status = await host.harness.runCli(["status"]);
    expect(status.stdout).toBe("No provider retries are pending.\n");
    const cancelled = await host.harness.runCli(["cancel", THREAD_ID]);
    expect(cancelled.exitCode).toBe(1);
    expect(host.deleted).toEqual([]);
    await host.harness.dispose();
  });

  it("acts on the invoking thread and says how to name one outside a thread", async () => {
    const host = createHost([queuedRetry()]);
    await startPlugin(entry, host);

    const cancelled = await host.harness.runCli(["cancel"], {
      threadId: THREAD_ID,
    });
    expect(cancelled.exitCode, cancelled.stderr).toBe(0);
    expect(host.deleted).toEqual([
      { threadId: THREAD_ID, queuedMessageId: "queued_1" },
    ]);

    const missing = await host.harness.runCli(["cancel"]);
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain(
      "A thread id is required: bb provider-retry cancel <thread-id>",
    );
    await host.harness.dispose();
  });

  it("documents the optional thread id, exits 2 on usage errors, and reports errors as JSON", async () => {
    const host = createHost();
    await startPlugin(entry, host);

    const help = (await host.harness.runCli(["retry", "--help"])).stdout;
    expect(help).toContain("bb provider-retry retry");
    expect(help).toContain("[<thread-id>]");

    const stray = await host.harness.runCli(["retry", THREAD_ID, "extra"]);
    expect(stray.exitCode).toBe(2);
    expect(host.sent).toEqual([]);

    const envelope = await host.harness.runCli(["cancel", THREAD_ID, "--json"]);
    expect(envelope.exitCode).toBe(1);
    expect(JSON.parse(envelope.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "no_pending_retry",
        message: `No pending provider retry exists for ${THREAD_ID}.`,
      },
    });
    expect(host.deleted).toEqual([]);
    await host.harness.dispose();
  });
});
