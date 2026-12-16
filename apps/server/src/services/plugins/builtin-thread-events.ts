import { z } from "zod";
import {
  threadEventTypeValues,
  threadEventRowSchema,
  threadStatusSchema,
} from "@bb/domain";
import {
  threadMessageResponseSchema,
  THREAD_MESSAGE_CONTEXT_LIMIT,
  threadResponseSchema,
  THREAD_EVENT_LIST_PAGE_SIZE,
  threadContextResponseSchema,
  threadConversationOutlineQuerySchema,
  threadConversationOutlineResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ThreadMessages,
  type Neighborhood,
  ThreadEvents,
  ThreadSummary,
  type Match,
  type ContextUsage,
  type OutlineItem,
  type EventRow,
} from "@get-bb/plugin/thread-events";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";

const id = z.string().min(1);
const nonNegative = z.number().int().nonnegative();
const event = z.enum(threadEventTypeValues);
const list = z.tuple([
  id,
  z
    .strictObject({
      afterSeq: nonNegative.optional(),
      beforeSeq: nonNegative.optional(),
      limit: z
        .number()
        .int()
        .positive()
        .max(THREAD_EVENT_LIST_PAGE_SIZE)
        .optional(),
      order: z.enum(["asc", "desc"]).optional(),
      types: z.tuple([event], event).optional(),
    })
    .optional(),
]);
const next = z.tuple([
  id,
  z.strictObject({
    type: event,
    afterSeq: nonNegative.optional(),
    waitMs: nonNegative,
  }),
]);
const timeoutMs = nonNegative.optional();
const wait = z.tuple([
  id,
  z
    .union([
      z.strictObject({ status: threadStatusSchema.optional(), timeoutMs }),
      z.strictObject({ event, timeoutMs }),
    ])
    .optional(),
]);
const row: z.ZodType<EventRow> = threadEventRowSchema;
const common = { matched: z.literal(true), threadId: id };
const match: z.ZodType<Match> = z.union([
  z.object({
    ...common,
    target: z.object({ kind: z.literal("status"), status: threadStatusSchema }),
    thread: threadResponseSchema,
  }),
  z.object({
    ...common,
    target: z.object({ kind: z.literal("event"), eventType: event }),
    event: row,
  }),
]);
const size = nonNegative.max(THREAD_MESSAGE_CONTEXT_LIMIT).optional();
const neighborhood = z.tuple([
  id,
  z.number().int().positive(),
  z.strictObject({ before: size, after: size }).optional(),
]);
const message: z.ZodType<Neighborhood> = threadMessageResponseSchema;
const context: z.ZodType<{ usage: ContextUsage | null }> =
  threadContextResponseSchema;
const outline: z.ZodType<{ items: OutlineItem[]; maxSeq: number }> =
  threadConversationOutlineResponseSchema;
type Threads = PluginBbSdk["threads"];
export function builtinThreadEvents(api: (caller: ServiceCaller) => Threads) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(ThreadEvents), {
      list: read(
        list,
        (threads, [threadId, input], signal) =>
          threads.events.list({ threadId, ...input, signal }),
        row.array(),
      ),
      next: read(
        next,
        (threads, [threadId, input], signal) =>
          threads.events.wait({ threadId, ...input, signal }),
        row.nullable(),
      ),
      wait: read(
        wait,
        (threads, [threadId, input], signal) =>
          threads.wait({ threadId, ...input, signal }),
        match,
      ),
    }),
    builtinSource(describeService(ThreadMessages), {
      message: read(
        neighborhood,
        (threads, [threadId, seq, input], signal) =>
          threads.message({ threadId, seq, ...input, signal }),
        message,
      ),
    }),
    builtinSource(describeService(ThreadSummary), {
      context: read(
        z.tuple([id]),
        (threads, [threadId], signal) => threads.context({ threadId, signal }),
        context,
      ),
      outline: read(
        z.tuple([id, threadConversationOutlineQuerySchema.strict().optional()]),
        (threads, [threadId, input], signal) =>
          threads.conversationOutline({ threadId, ...input, signal }),
        outline,
      ),
    }),
  ];
}
