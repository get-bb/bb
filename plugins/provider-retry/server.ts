import {
  readRetryDiagnostic,
  decisions,
  type RetryDiagnostic,
} from "./src/diagnostics.js";
import {
  retryAvailabilityMethod,
  retryAvailabilityContract,
  type RetryAvailability,
} from "./src/retry-contract.js";
import { definePlugin, defineService, remote } from "@get-bb/plugin-sdk/next";
import type {} from "./src/service-contract.js";
import { registerProviderRetryCli } from "./src/cli.js";
import {
  DEFAULT_MAXIMUM_WAIT_MS,
  decideRetry,
  isRateLimitFailure,
} from "./src/retry-policy.js";

const pool = defineService("provider-retry.v1", {
  availability: remote(retryAvailabilityContract[retryAvailabilityMethod]),
});
const MAXIMUM_WAIT_OPTIONS = ["6 hours", "24 hours", "No limit"] as const;

function maximumWaitMs(value: string): number | null {
  switch (value) {
    case "6 hours":
      return DEFAULT_MAXIMUM_WAIT_MS;
    case "24 hours":
      return 24 * 60 * 60 * 1_000;
    case "No limit":
      return null;
    default:
      throw new Error(
        `Unsupported maximum provider retry wait: ${String(value)}`,
      );
  }
}

export default providerRetry();
export function providerRetry(
  onReady?: (
    read: (threadId: string) => Promise<RetryDiagnostic | null>,
  ) => void,
) {
  return definePlugin({
    inject: ["threads", "cli", "logger", "storage", "settings"],
    async apply(ctx) {
      const settings = ctx.settings.define({
        maximumWait: {
          type: "select",
          label: "Maximum automatic wait",
          description:
            "Do not schedule a subscription-limit retry when its reset is farther away than this.",
          options: [...MAXIMUM_WAIT_OPTIONS],
          default: "6 hours",
        },
      });
      const initialSettings = await settings.get();
      let maximumWait = maximumWaitMs(initialSettings.maximumWait);
      settings.onChange((next) => {
        maximumWait = maximumWaitMs(next.maximumWait);
      });

      const getDecision = (threadId: string) =>
        readRetryDiagnostic(ctx.storage.kv, threadId);
      ctx.provide(decisions, {
        getDecision,
        read: ({ threadId }) => getDecision(threadId),
      });
      ctx.on("turn/failed", async (event) => {
        let availability: RetryAvailability = { kind: "not-routed" };
        if (isRateLimitFailure(event)) {
          const sources = await ctx.discover(pool);
          for (const source of sources) {
            try {
              const result = await source.availability(
                { threadId: event.threadId, requestId: event.requestId },
                { signal: AbortSignal.timeout(5_000) },
              );
              if (result.kind !== "not-routed") {
                availability = result;
                break;
              }
            } catch (error) {
              ctx.logger.warn(
                `Retry availability failed for ${event.threadId}: ${String(error)}`,
              );
              availability = {
                kind: "unavailable",
                reason: "source-unavailable",
              };
            }
          }
        }
        const decision = decideRetry({
          availability,
          failure: event,
          maximumWaitMs: maximumWait,
          now: Date.now(),
          random: Math.random(),
        });
        const recordDecision = () =>
          ctx.storage.kv.set(`decision:${event.threadId}`, {
            requestId: event.requestId,
            observedAt: Date.now(),
            availability,
            decision,
          });
        if (decision.kind === "decline") {
          await recordDecision();
          ctx.logger.info(
            `Automatic retry skipped for ${event.threadId}: ${decision.reason}${availability.kind === "unavailable" ? ` (${availability.reason})` : ""}.`,
          );
          return;
        }
        await ctx.threads.retry(event.threadId, {
          turnRequestId: event.requestId,
          sendAt: decision.sendAt,
          reason: decision.reason,
        });
        await recordDecision();
      });

      registerProviderRetryCli(ctx.cli, ctx.threads.queue, getDecision);
      onReady?.(getDecision);
    },
  });
}
