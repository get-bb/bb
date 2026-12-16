import type { ReadDecision } from "./retry-handoff.js";

export const RETRY_DECISION_WAIT_MS = 60_000;

export type RetryHandoff =
  | { kind: "stand-down"; reason: string }
  | { kind: "wait" }
  | { kind: "re-run" }
  | { kind: "give-up"; reason: string };

const FINAL_PROVIDER_RETRY_DECLINES = new Set([
  "attempts-exhausted",
  "beyond-maximum-wait",
  "pool-unavailable",
]);

interface RetryReads {
  lifecycle(threadId: string): Promise<{
    archivedAt: number | null;
    deletedAt: number | null;
    status: string;
  } | null>;
  queuedRetries(threadId: string): Promise<readonly { reason: string }[]>;
  latestRequest(
    threadId: string,
  ): Promise<{ requestId: string; retryOfRequestId?: string } | null>;
}

export interface HandoffInput {
  threadId: string;
  failedAt: number;
  now: number;
}
export async function checkRetryHandoff(
  threads: RetryReads,
  readDecision: ReadDecision,
  args: HandoffInput,
): Promise<RetryHandoff> {
  const { threadId } = args;
  const thread = await threads.lifecycle(threadId);
  if (!thread || thread.archivedAt !== null || thread.deletedAt !== null)
    return { kind: "re-run" };
  const decision = await readDecision(threadId);
  const [queued] = await threads.queuedRetries(threadId);
  if (queued) {
    return {
      kind: "stand-down",
      reason: `a retry (${queued.reason}) is queued in thread ${threadId}`,
    };
  }
  const request = await threads.latestRequest(threadId);
  if (thread.status !== "error") {
    return request?.retryOfRequestId === undefined
      ? { kind: "re-run" }
      : {
          kind: "stand-down",
          reason: `a retry of the failed turn ran in thread ${threadId}`,
        };
  }
  if (request === null || decision === "absent") return { kind: "re-run" };
  if (decision?.requestId === request.requestId) {
    return decision.decision.kind === "decline" &&
      FINAL_PROVIDER_RETRY_DECLINES.has(decision.decision.reason)
      ? { kind: "give-up", reason: decision.decision.reason }
      : { kind: "re-run" };
  }
  if (args.now - args.failedAt >= RETRY_DECISION_WAIT_MS) {
    return { kind: "re-run" };
  }
  return { kind: "wait" };
}

const RETRY_HANDOFF_POLL_MS = 1_000;

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const settle = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", settle);
      resolve();
    };
    const timeout = setTimeout(settle, ms);
    signal.addEventListener("abort", settle, { once: true });
  });
}

export async function awaitRetryHandoff(
  threadId: string,
  signal: AbortSignal,
  read: (args: HandoffInput) => Promise<RetryHandoff>,
  warn: (message: string) => void,
): Promise<RetryHandoff> {
  const failedAt = Date.now();
  while (true) {
    let handoff: RetryHandoff;
    try {
      handoff = await read({
        threadId,
        failedAt,
        now: Date.now(),
      });
    } catch (error) {
      warn(
        `Could not read the retry state of workflow worker ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      handoff =
        Date.now() - failedAt < RETRY_DECISION_WAIT_MS
          ? { kind: "wait" }
          : { kind: "re-run" };
    }
    if (handoff.kind !== "wait") return handoff;
    await sleep(RETRY_HANDOFF_POLL_MS, signal);
    if (signal.aborted) throw new Error("Workflow cancelled");
  }
}
