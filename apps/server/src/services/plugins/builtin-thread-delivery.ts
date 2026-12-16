import { z } from "zod";
import { resolvedThreadExecutionOptionsSchema } from "@bb/domain";
import {
  sendMessageRequestSchema,
  sendMessageResponseSchema,
  retryTurnRequestSchema,
  retryTurnResponseSchema,
  editMessageRequestSchema,
  editMessageResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadDelivery,
  ThreadRewrites,
  type SendReceipt,
  type RetryReceipt,
  type ExecutionDefaults,
} from "@get-bb/plugin/thread-delivery";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, builtinRead } from "./builtin-service-sources.js";

const id = z.string().min(1);
const send = z.tuple([
  id,
  sendMessageRequestSchema.omit({ originPluginId: true }).strict(),
]);
const edit = z.tuple([
  id,
  editMessageRequestSchema.omit({ originPluginId: true }),
]);
const retry = z.tuple([id, retryTurnRequestSchema.optional()]);
const sent: z.ZodType<SendReceipt> = sendMessageResponseSchema;
const retried: z.ZodType<RetryReceipt> = retryTurnResponseSchema;
const defaults: z.ZodType<ExecutionDefaults | null> =
  resolvedThreadExecutionOptionsSchema.nullable();
type Threads = PluginBbSdk["threads"];
export function builtinThreadDelivery(api: (caller: ServiceCaller) => Threads) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ThreadDelivery), {
      defaults: read(
        z.tuple([id]),
        (threads, [threadId], signal) =>
          threads.defaultExecutionOptions({ threadId, signal }),
        defaults,
      ),
      async send(caller, ...args) {
        const [threadId, input] = send.parse(args);
        return sent.parse(await api(caller).send({ threadId, ...input }));
      },
      async retry(caller, ...args) {
        const [threadId, input] = retry.parse(args);
        return retried.parse(
          await api(caller).retry({
            threadId,
            turnRequestId: input?.turnRequestId ?? undefined,
            reason: input?.reason,
            sendAt: input?.sendAt ?? undefined,
          }),
        );
      },
    }),
    builtinSource(describeService(ThreadRewrites), {
      async edit(caller, ...args) {
        const [threadId, input] = edit.parse(args);
        return editMessageResponseSchema.parse(
          await api(caller).editMessage({
            threadId,
            ...input,
            originPluginId: caller.pluginId,
          }),
        );
      },
    }),
  ];
}
