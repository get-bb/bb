import {
  decisions,
  defineDecisions,
  readRetryDiagnostic,
  type RetryDiagnostic,
} from "./src/diagnostics.js";
import {
  retryAvailabilityMethod,
  retryAvailabilityContract,
} from "./src/retry-contract.js";
import { definePlugin, defineService, remote } from "@get-bb/plugin-sdk/next";
import type {} from "./src/service-contract.js";
import { registerProviderRetryCli } from "./src/cli.js";
import { listQueuedRetries } from "./src/queued-retries.js";
import {
  maximumWaitMs,
  maximumWaitSetting,
  retryHandler,
} from "./src/retry-handler.js";

const pool = defineService("provider-retry.v1", {
  availability: remote(retryAvailabilityContract[retryAvailabilityMethod]),
});
export default providerRetry();
export function providerRetry(
  onReady?: (
    read: (threadId: string) => Promise<RetryDiagnostic | null>,
  ) => void,
  owner?: string,
) {
  return definePlugin({
    inject: ["threads", "cli", "logger", "storage", "settings"],
    async apply(ctx) {
      const settings = ctx.settings.define({
        maximumWait: {
          ...maximumWaitSetting,
          options: [...maximumWaitSetting.options],
        },
      });
      const initialSettings = await settings.get();
      let maximumWait = maximumWaitMs(initialSettings.maximumWait);
      settings.onChange((next) => {
        maximumWait = maximumWaitMs(next.maximumWait);
      });

      const getDecision = (threadId: string) =>
        readRetryDiagnostic(ctx.storage.kv, threadId);
      ctx.provide(owner === undefined ? decisions : defineDecisions(owner), {
        getDecision,
        read: ({ threadId }) => getDecision(threadId),
      });
      ctx.on(
        "turn/failed",
        retryHandler({
          maximumWait: () => maximumWait,
          sources: () => ctx.discover(pool),
          log: ctx.logger,
          record: (key, value) => ctx.storage.kv.set(key, value),
          retry: (id, input) => ctx.threads.retry(id, input),
        }),
      );

      registerProviderRetryCli(
        ctx.cli,
        {
          list: (threadId) => listQueuedRetries(ctx.threads.queue, threadId),
          cancel: (row) => ctx.threads.queue.cancel(row),
          send: (row) => ctx.threads.queue.send(row),
        },
        getDecision,
      );
      onReady?.(getDecision);
    },
  });
}
