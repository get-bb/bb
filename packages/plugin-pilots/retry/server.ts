import { definePlugin } from "@get-bb/plugin/server";
import { Cli } from "@get-bb/plugin/cli";
import { Threads } from "@get-bb/plugin/threads";
import { StorageKv } from "@get-bb/plugin/storage";
import { RetryDecisions } from "@bb/plugin-pilots/retry-api";
import { RetryRouting } from "@bb/plugin-pilots/retry-routing";
import { registerProviderRetryCli } from "../../../plugins/provider-retry/src/cli.js";
import { readRetryDiagnostic } from "../../../plugins/provider-retry/src/diagnostic.js";
import {
  maximumWaitMs,
  maximumWaitSetting,
  retryHandler,
} from "../../../plugins/provider-retry/src/retry-handler.js";
import { withinDeadline } from "./deadline.js";

export default definePlugin({
  inject: [Threads, Cli, StorageKv],
  provides: [RetryDecisions, RetryRouting],
  settings: { maximumWait: maximumWaitSetting },
  apply(ctx) {
    const get = (id: string) => readRetryDiagnostic(ctx.storageKv, id);
    ctx.provide(RetryDecisions, { get });
    const routing = ctx.provide(RetryRouting, {});
    ctx.on(
      "threads/turnFailed",
      retryHandler({
        log: ctx.log,
        maximumWait: () => maximumWaitMs(ctx.settings.maximumWait),
        record: ctx.storageKv.set,
        retry: ctx.threads.retry,
        sources: async () =>
          [...routing.listeners("availability")]
            .sort((a, b) => a.pluginId.localeCompare(b.pluginId))
            .map((read) => ({
              availability: (input, { signal }) =>
                withinDeadline(AbortSignal.any([signal, ctx.signal]), () =>
                  read(input),
                ),
            })),
      }),
    );
    registerProviderRetryCli(
      ctx.cli,
      {
        async list(threadId) {
          const rows =
            threadId === undefined
              ? await ctx.threads.listQueuedRetries()
              : await ctx.threads.queuedRetries(threadId);
          return rows.map(({ id, threadId, sendAt }) => ({
            id,
            threadId,
            sendAt,
          }));
        },
        send: ({ threadId, id }) => ctx.threads.sendQueued(threadId, id),
        cancel: ({ threadId, id }) => ctx.threads.cancelQueued(threadId, id),
      },
      get,
    );
  },
});
