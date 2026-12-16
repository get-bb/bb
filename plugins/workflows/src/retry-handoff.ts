import { experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { defineService, remote, type Context } from "@get-bb/plugin-sdk/next";
import { z } from "zod";
import {
  checkRetryHandoff,
  type HandoffInput,
  type RetryHandoff,
} from "./handoff-policy.js";
export { RETRY_DECISION_WAIT_MS, type RetryHandoff } from "./handoff-policy.js";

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
export type ReadDecision = (
  threadId: string,
) => Promise<z.infer<typeof providerRetryDecisionSchema> | "absent">;

export function followRetryDecisions(
  ctx: Pick<Context, "inject" | "discover">,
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
    const sources = await ctx.discover(decisions);
    const source = sources.find(
      (item) => item.pluginId === PROVIDER_RETRY_PLUGIN_ID,
    );
    return source
      ? source.read({ threadId }, { signal: AbortSignal.timeout(5_000) })
      : "absent";
  };
}

export function readRetryHandoff(
  bb: RetryHandoffApi,
  readDecision: ReadDecision,
  args: HandoffInput,
): Promise<RetryHandoff> {
  const { threads } = bb.sdk;
  return checkRetryHandoff(
    {
      async lifecycle(threadId) {
        try {
          return await threads.get({ threadId });
        } catch (error) {
          if (isThreadGoneError(error)) return null;
          throw error;
        }
      },
      async queuedRetries(threadId) {
        const queued = (await threads.queue.list({ threadId })).find(
          (row) => row.payload.kind === "retry",
        );
        return queued?.payload.kind === "retry" ? [queued.payload] : [];
      },
      async latestRequest(threadId) {
        const [latest] = await threads.events.list({
          threadId,
          types: ["client/turn/requested"],
          order: "desc",
          limit: "1",
        });
        return latest === undefined
          ? null
          : turnRequestSchema.parse(latest.data);
      },
    },
    readDecision,
    args,
  );
}
