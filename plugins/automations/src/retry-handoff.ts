import { HttpError, type ServerContext } from "@get-bb/plugin/server";
import type { Client, Threads } from "@get-bb/plugin";
import { ProviderRetry } from "bb-plugin-provider-retry/contract";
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
  const queued = (await bb.threads.queue.list({ threadId })).find(
    (row) => row.payload.kind === "retry",
  );
  if (queued?.payload.kind === "retry") {
    return {
      kind: "stand-down",
      reason: `a retry (${queued.payload.reason}) is queued in thread ${threadId}`,
    };
  }
  const [latest] = await bb.threads.events.list(threadId, {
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
  if (
    request === null ||
    decision === "absent" ||
    decision?.requestId === request.requestId ||
    args.now - args.failedAt >= RETRY_DECISION_WAIT_MS
  ) {
    return { kind: "re-run" };
  }
  return { kind: "wait" };
}
