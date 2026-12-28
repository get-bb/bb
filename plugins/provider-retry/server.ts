import { Cli, People, Storage, Threads } from "@get-bb/plugin";
import { Plugins } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { ProviderRetry } from "./contract.js";
import { availabilitySources, readAvailability } from "./src/availability.js";
import { registerProviderRetryCli } from "./src/cli.js";
import { readRetryDiagnostic } from "./src/diagnostics.js";
import {
  DEFAULT_MAXIMUM_WAIT_MS,
  decideRetry,
  isRateLimitFailure,
} from "./src/retry-policy.js";

const MAXIMUM_WAIT_MS = {
  "6 hours": DEFAULT_MAXIMUM_WAIT_MS,
  "24 hours": 24 * 60 * 60 * 1_000,
  "No limit": null,
} as const;

export default definePlugin({
  inject: [Cli, People, Plugins, Storage, Threads],
  provides: [ProviderRetry],
  settings: {
    maximumWait: {
      type: "select",
      label: "Maximum automatic wait",
      description:
        "Do not schedule a subscription-limit retry when its reset is farther away than this.",
      options: ["6 hours", "24 hours", "No limit"],
      default: "6 hours",
    },
  },
  apply(ctx) {
    const { cli, log, plugins, storage, threads } = ctx;
    const maximumWaitMs = MAXIMUM_WAIT_MS[ctx.settings.maximumWait];
    const decision = (threadId: string) =>
      readRetryDiagnostic(storage.kv, threadId);
    const provided = ctx.provide(ProviderRetry, { decision });

    ctx.on("threads/turnFailed", async (failure) => {
      const { threadId, requestId } = failure;
      const availability = isRateLimitFailure(failure)
        ? await readAvailability(
            await availabilitySources(provided, plugins),
            { threadId, requestId },
            (message) => log.warn(message),
          )
        : { kind: "not-routed" as const };
      const now = Date.now();
      const decided = decideRetry({
        availability,
        failure,
        maximumWaitMs,
        now,
        random: Math.random(),
      });
      if (decided.kind === "retry")
        await threads.retry(threadId, {
          turnRequestId: requestId,
          sendAt: decided.sendAt,
          reason: decided.reason,
        });
      else
        log.info(
          `Automatic retry skipped for ${threadId}: ${decided.reason}${availability.kind === "unavailable" ? ` (${availability.reason})` : ""}.`,
        );
      await storage.kv.set(`decision:${threadId}`, {
        requestId,
        observedAt: Date.now(),
        availability,
        decision: decided,
      });
    });

    registerProviderRetryCli(cli, threads.queue, decision, (thread) =>
      ctx.people.require("viewer", { thread }),
    );
  },
});
