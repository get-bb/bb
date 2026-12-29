import { HttpError, type ServerContext } from "@get-bb/plugin/server";
import type { Client, Threads } from "@get-bb/plugin";
import { ProviderRetry } from "@get-bb/plugins/provider-retry";
import { z } from "zod";

export const RETRY_DECISION_WAIT_MS = 60_000;

type ThreadsClient = Client<typeof Threads>;
export type RetryHandoffApi = {
  threads: Pick<ThreadsClient, "get"> & {
    queue: Pick<ThreadsClient["queue"], "list">;
    events: Pick<ThreadsClient["events"], "list">;
  };
};

export type RetryHandoff =
  | { kind: "stand-down"; reason: string }
  | { kind: "wait" }
  | { kind: "re-run" };

const turnRequestSchema = z
  .object({
    requestId: z.string(),
    retryOfRequestId: z.string().optional(),
  })
  .passthrough();
type TurnRequest = z.infer<typeof turnRequestSchema>;

const RECENT_REQUEST_LIMIT = 100;

function firstRequestId(request: TurnRequest): string {
  return request.retryOfRequestId ?? request.requestId;
}

function isThreadGoneError(error: unknown): boolean {
  return error instanceof HttpError && error.status === 404;
}

export type ReadDecision = (
  threadId: string,
) => Promise<{ requestId: string } | null | "absent">;

export function followRetryDecisions(
  ctx: Pick<
    ServerContext<readonly [], readonly [], [typeof ProviderRetry]>,
    "inject"
  >,
): ReadDecision {
  let read: ReadDecision = async () => "absent";
  ctx.inject([ProviderRetry], ({ providerRetry }) => {
    read = async (threadId) => {
      const signal = AbortSignal.timeout(5_000);
      try {
        return await providerRetry.decision(threadId, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
        throw new Error("Provider retry decision timed out");
      }
    };
    return () => {
      read = async () => "absent";
    };
  });
  return (threadId) => read(threadId);
}

export async function readRetryHandoff(
  bb: RetryHandoffApi,
  args: {
    threadId: string;
    failedAt: number;
    failedRequestId: string | null;
    now: number;
    readDecision: ReadDecision;
  },
): Promise<RetryHandoff> {
  const { threadId } = args;
  let thread;
  try {
    thread = await bb.threads.get(threadId);
  } catch (error) {
    if (isThreadGoneError(error)) return { kind: "re-run" };
    throw error;
  }
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return { kind: "re-run" };
  }
  const decision = await args.readDecision(threadId);
  const queue = await bb.threads.queue.list({ threadId });
  const requests = (
    await bb.threads.events.list(threadId, {
      types: ["client/turn/requested"],
      order: "desc",
      limit: String(RECENT_REQUEST_LIMIT),
    })
  ).map((event) => turnRequestSchema.parse(event.data));
  const { failedRequestId } = args;
  const failedIndex = requests.findIndex(
    ({ requestId }) => requestId === failedRequestId,
  );
  const failed: TurnRequest | undefined =
    requests[failedIndex] ??
    (failedRequestId === null ? requests[0] : { requestId: failedRequestId });
  if (failed === undefined) return { kind: "re-run" };
  const chain = firstRequestId(failed);
  for (const { payload } of queue) {
    if (payload.kind === "retry" && payload.retryOfTurnRequestId === chain) {
      return {
        kind: "stand-down",
        reason: `a retry (${payload.reason}) is queued in thread ${threadId}`,
      };
    }
  }
  const newer = failedIndex === -1 ? requests : requests.slice(0, failedIndex);
  const retry = newer.find((request) => request.retryOfRequestId === chain);
  if (
    retry !== undefined &&
    (thread.status !== "error" || retry !== newer[0])
  ) {
    return {
      kind: "stand-down",
      reason: `a retry of the failed turn ran in thread ${threadId}`,
    };
  }
  if (
    thread.status !== "error" ||
    decision === "absent" ||
    decision?.requestId === (retry ?? failed).requestId ||
    args.now - args.failedAt >= RETRY_DECISION_WAIT_MS
  ) {
    return { kind: "re-run" };
  }
  return { kind: "wait" };
}
