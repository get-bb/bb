import { z } from "zod";
import { threadQueuedMessageSchema } from "@bb/domain";
import {
  createQueuedMessageRequestSchema,
  updateQueuedMessageRequestSchema,
  queuedMessageListQuerySchema,
  queuedMessageEditHoldResponseSchema,
  threadQueuedMessageListResponseSchema,
  operationResponseSchema,
  sendQueuedMessageResponseSchema,
  sendQueuedMessageModeSchema,
  reorderQueuedMessageRequestSchema,
  setQueuedMessageGroupBoundaryRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  WorkspaceQueue,
  QueuedMessages,
  type QueuedMessage,
} from "@get-bb/plugin/queue";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const pair = z.tuple([id, id]);
const filter = z.tuple([queuedMessageListQuerySchema.strict().optional()]);
const create = z.tuple([id, createQueuedMessageRequestSchema.strict()]);
const update = z.tuple([id, id, updateQueuedMessageRequestSchema.strict()]);
const reorder = z.tuple([id, id, reorderQueuedMessageRequestSchema.strict()]);
const boundary = z.tuple([
  id,
  setQueuedMessageGroupBoundaryRequestSchema.strict(),
]);
const send = z.tuple([id, id, sendQueuedMessageModeSchema]);
const rows: z.ZodType<QueuedMessage[]> = threadQueuedMessageListResponseSchema;
const row: z.ZodType<QueuedMessage> = threadQueuedMessageSchema;
function target(args: unknown[]) {
  const [threadId, queuedMessageId] = pair.parse(args);
  return { threadId, queuedMessageId };
}

export function builtinQueue(
  api: (caller: ServiceCaller) => PluginBbSdk["threads"],
) {
  const messages = (caller: ServiceCaller) => api(caller).queuedMessages;
  return [
    builtinSource(describeService(WorkspaceQueue), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [input] = filter.parse(args);
        const result = await api(caller).queue.list({ ...input, signal });
        signal.throwIfAborted();
        return rows.parse(result);
      },
    }),
    builtinSource(describeService(QueuedMessages), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [threadId] = z.tuple([id]).parse(args);
        const result = await messages(caller).list({ threadId, signal });
        signal.throwIfAborted();
        return rows.parse(result);
      },
      async create(caller, ...args) {
        const [threadId, input] = create.parse(args);
        return row.parse(await messages(caller).create({ threadId, ...input }));
      },
      async update(caller, ...args) {
        const [threadId, queuedMessageId, input] = update.parse(args);
        return row.parse(
          await messages(caller).update({
            threadId,
            queuedMessageId,
            ...input,
          }),
        );
      },
      async holdForEdit(caller, ...args) {
        return queuedMessageEditHoldResponseSchema.parse(
          await messages(caller).experimental_holdForEdit(target(args)),
        );
      },
      async releaseEditHold(caller, ...args) {
        return operationResponseSchema.parse(
          await messages(caller).experimental_releaseEditHold(target(args)),
        );
      },
      async reorder(caller, ...args) {
        const [threadId, queuedMessageId, neighbors] = reorder.parse(args);
        return rows.parse(
          await messages(caller).reorder({
            threadId,
            queuedMessageId,
            ...neighbors,
          }),
        );
      },
      async setGroupBoundary(caller, ...args) {
        const [threadId, input] = boundary.parse(args);
        return rows.parse(
          await messages(caller).setGroupBoundary({ threadId, ...input }),
        );
      },
      async send(caller, ...args) {
        const [threadId, queuedMessageId, mode] = send.parse(args);
        return sendQueuedMessageResponseSchema.parse(
          await messages(caller).send({ threadId, queuedMessageId, mode }),
        );
      },
      async delete(caller, ...args) {
        return operationResponseSchema.parse(
          await messages(caller).delete(target(args)),
        );
      },
    }),
  ];
}
