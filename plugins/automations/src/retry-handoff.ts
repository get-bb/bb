import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { defineService, remote, type Context } from "@get-bb/plugin-sdk/next";
import type { RetryDecisions } from "./provider-retry-contract.js";
import { z } from "zod";

export const RETRY_DECISION_WAIT_MS = 60_000;

const PROVIDER_RETRY_PLUGIN_ID = "provider-retry";
const PROVIDER_RETRY_DECISION_METHOD = "decision.get";

export type GetRetryDecisions = () => RetryDecisions | undefined;
type Sdk = BbPluginApi["sdk"];
export type RetryHandoffApi = {
  sdk: {
    threads: Pick<Sdk["threads"], "get"> & {
      queue: Pick<Sdk["threads"]["queue"], "list">;
      events: Pick<Sdk["threads"]["events"], "list">;
    };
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

const providerRetryDecisionSchema = z
  .object({ requestId: z.string() })
  .passthrough()
  .nullable();

function isThreadGoneError(error: unknown): boolean {
  return error instanceof experimental_BbHttpError && error.status === 404;
}

const decisions = defineService(`${PROVIDER_RETRY_PLUGIN_ID}:decisions`, {
  read: remote({
    method: PROVIDER_RETRY_DECISION_METHOD,
    input: z.object({ threadId: z.string() }),
    output: providerRetryDecisionSchema,
  }),
});
export type FindRetryDecision = (
  threadId: string,
) => Promise<{ requestId: string } | null | "absent">;
export function remoteRetryDecision(
  ctx: Pick<Context, "discover">,
): FindRetryDecision {
  return async (threadId) => {
    const sources = await ctx.discover(decisions);
    const source = sources.find(
      (item) => item.pluginId === PROVIDER_RETRY_PLUGIN_ID,
    );
    return source
      ? source.read({ threadId }, { signal: AbortSignal.timeout(5_000) })
      : "absent";
  };
}
async function readProviderRetryDecision(
  fallback: FindRetryDecision,
  threadId: string,
  getRetryDecisions?: GetRetryDecisions,
): Promise<{ requestId: string } | null | "absent"> {
  const reader = getRetryDecisions?.();
  if (reader) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        reader.getDecision(threadId),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Provider retry decision timed out")),
            5_000,
          );
        }),
      ]);
      return providerRetryDecisionSchema.parse(result);
    } finally {
      clearTimeout(timer);
    }
  }
  return fallback(threadId);
}

export async function readRetryHandoff(
  bb: RetryHandoffApi,
  args: {
    threadId: string;
    failedAt: number;
    now: number;
    getRetryDecisions?: GetRetryDecisions;
    fallback: FindRetryDecision;
  },
): Promise<RetryHandoff> {
  const { threadId } = args;
  let thread;
  try {
    thread = await bb.sdk.threads.get({ threadId });
  } catch (error) {
    if (isThreadGoneError(error)) return { kind: "re-run" };
    throw error;
  }
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return { kind: "re-run" };
  }
  const decision = await readProviderRetryDecision(
    args.fallback,
    threadId,
    args.getRetryDecisions,
  );
  const queued = (await bb.sdk.threads.queue.list({ threadId })).find(
    (row) => row.payload.kind === "retry",
  );
  if (queued?.payload.kind === "retry") {
    return {
      kind: "stand-down",
      reason: `a retry (${queued.payload.reason}) is queued in thread ${threadId}`,
    };
  }
  const [latest] = await bb.sdk.threads.events.list({
    threadId,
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
