import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  defineService,
  defineRemote,
  remote,
  type Context,
} from "@get-bb/plugin-sdk/next";
import { z } from "zod";

export const RETRY_DECISION_WAIT_MS = 60_000;

const PROVIDER_RETRY_PLUGIN_ID = "provider-retry";
const PROVIDER_RETRY_DECISION_METHOD = "decision.get";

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

const providerRetryDecisionSchema = z
  .object({
    requestId: z.string(),
    decision: z.object({
      kind: z.enum(["retry", "decline"]),
      reason: z.string(),
    }),
  })
  .nullable();

function isThreadGoneError(error: unknown): boolean {
  return error instanceof experimental_BbHttpError && error.status === 404;
}

const decisionRead = {
  method: PROVIDER_RETRY_DECISION_METHOD,
  input: z.object({ threadId: z.string().min(1) }),
  output: providerRetryDecisionSchema,
} as const;
const decisions = defineService(`${PROVIDER_RETRY_PLUGIN_ID}:decisions`, {
  read: remote(decisionRead),
});
const remoteDecisions = defineRemote(
  { [decisionRead.method]: decisionRead },
  { read: decisionRead.method },
);
export type ReadDecision = (
  threadId: string,
) => Promise<z.infer<typeof providerRetryDecisionSchema> | "absent">;

export function followRetryDecisions(
  ctx: Pick<Context, "inject" | "remote">,
): ReadDecision {
  let local: ReadDecision | undefined;
  ctx.inject([decisions], (child) => {
    local = async (threadId) =>
      providerRetryDecisionSchema.parse(
        await child.decisions.read(
          { threadId },
          { signal: AbortSignal.timeout(5_000) },
        ),
      );
    return () => {
      local = undefined;
    };
  });
  return async (threadId) => {
    if (local) return local(threadId);
    const sources = await ctx.remote.discover(remoteDecisions, "read");
    const source = sources.find(
      (item) => item.pluginId === PROVIDER_RETRY_PLUGIN_ID,
    );
    return source
      ? source.read({ threadId }, { signal: AbortSignal.timeout(5_000) })
      : "absent";
  };
}

export async function readRetryHandoff(
  bb: RetryHandoffApi,
  readDecision: ReadDecision,
  args: { threadId: string; failedAt: number; now: number },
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
  const decision = await readDecision(threadId);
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
