import type { Client, Threads } from "@get-bb/plugin";
import type { ServerContext } from "@get-bb/plugin/server";
import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import {
  ProviderRetry,
  type RetryDiagnostic,
} from "bb-plugin-provider-retry/contract";
import { z } from "zod";

export const RETRY_DECISION_WAIT_MS = 60_000;

export type ThreadsClient = Client<typeof Threads>;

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

const turnRequestSchema = z
  .object({
    requestId: z.string(),
    retryOfRequestId: z.string().optional(),
  })
  .passthrough();

function isThreadGoneError(error: unknown): boolean {
  return error instanceof experimental_BbHttpError && error.status === 404;
}

export type ReadDecision = (threadId: string) => Promise<
  | {
      requestId: string;
      decision: Pick<RetryDiagnostic["decision"], "kind" | "reason">;
    }
  | null
  | "absent"
>;

export function followRetryDecisions(
  ctx: Pick<
    ServerContext<readonly [], readonly [], [typeof ProviderRetry]>,
    "inject"
  >,
): ReadDecision {
  let read: ReadDecision = async () => "absent";
  ctx.inject([ProviderRetry], ({ providerRetry }) => {
    read = (threadId) =>
      providerRetry.decision(threadId, { signal: AbortSignal.timeout(5_000) });
    return () => {
      read = async () => "absent";
    };
  });
  return (threadId) => read(threadId);
}

export async function readRetryHandoff(
  threads: ThreadsClient,
  readDecision: ReadDecision,
  args: { threadId: string; failedAt: number; now: number },
): Promise<RetryHandoff> {
  const { threadId } = args;
  let thread;
  try {
    thread = await threads.get(threadId);
  } catch (error) {
    if (isThreadGoneError(error)) return { kind: "re-run" };
    throw error;
  }
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return { kind: "re-run" };
  }
  const decision = await readDecision(threadId);
  const queued = (await threads.queue.list({ threadId })).find(
    (row) => row.payload.kind === "retry",
  );
  if (queued?.payload.kind === "retry") {
    return {
      kind: "stand-down",
      reason: `a retry (${queued.payload.reason}) is queued in thread ${threadId}`,
    };
  }
  const [latest] = await threads.events.list(threadId, {
    types: ["client/turn/requested"],
    order: "desc",
    limit: "1",
  });
  const request =
    latest === undefined ? null : turnRequestSchema.parse(latest.data);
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
