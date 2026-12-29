import {
  queuedMessageDeliveryModeValues,
  queuedMessageStateValues,
  startedOnBehalfOfInitiatorValues,
  threadCreateOriginValues,
} from "@bb/domain";
import type {
  PermissionMode,
  QueuedMessagePayloadKind,
  QueuedMessageWaitHolder,
} from "@bb/domain";
import { threads } from "@get-bb/plugin/bb-only/tables";
import type { QueuedExecutionSources } from "@get-bb/plugin/bb-only";
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const queuedThreadMessages = sqliteTable(
  "queued_thread_messages",
  {
    id: text("id").primaryKey(),
    systemNotice: text("system_notice"),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    senderThreadId: text("sender_thread_id"),
    senderUserId: text("sender_user_id"),
    origin: text("origin", { enum: threadCreateOriginValues }),
    originPluginId: text("origin_plugin_id"),
    requestedByInitiator: text("requested_by_initiator", {
      enum: startedOnBehalfOfInitiatorValues,
    }),
    requestedByThreadId: text("requested_by_thread_id"),
    model: text("model").notNull(),
    reasoningLevel: text("reasoning_level").notNull(),
    permissionMode: text("permission_mode").$type<PermissionMode>().notNull(),
    serviceTier: text("service_tier").notNull(),
    executionInputSources: text("execution_input_sources", { mode: "json" })
      .$type<QueuedExecutionSources>()
      .notNull()
      .default(sql`'{}'`),
    compactFirst: integer("compact_first", { mode: "boolean" })
      .notNull()
      .default(false),
    groupWithNext: integer("group_with_next", { mode: "boolean" })
      .notNull()
      .default(false),
    state: text("state", { enum: queuedMessageStateValues }).notNull(),
    sendAt: integer("send_at"),
    recheckAt: integer("recheck_at"),
    waitingOn: text("waiting_on"),
    waitHolder: text("wait_holder").$type<QueuedMessageWaitHolder>(),
    failureReason: text("failure_reason"),
    failureCount: integer("failure_count").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at"),
    payloadKind: text("payload_kind")
      .$type<QueuedMessagePayloadKind>()
      .notNull()
      .default("inline"),
    retryOfTurnRequestId: text("retry_of_turn_request_id"),
    retryAttempt: integer("retry_attempt"),
    retryReason: text("retry_reason"),
    deliveryMode: text("delivery_mode", {
      enum: queuedMessageDeliveryModeValues,
    })
      .notNull()
      .default("steer"),
    coalesceKey: text("coalesce_key"),
    coalesceState: text("coalesce_state"),
    claimedAt: integer("claimed_at"),
    claimToken: text("claim_token"),
    editHeldUntil: integer("edit_held_until"),
    sortKey: text("sort_key").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("queued_thread_messages_thread_created_idx").on(
      table.threadId,
      table.createdAt,
      table.id,
    ),
    index("queued_thread_messages_thread_sort_idx").on(
      table.threadId,
      table.sortKey,
      table.id,
    ),
    index("queued_thread_messages_due_idx").on(
      table.state,
      table.sendAt,
      table.id,
    ),
    index("queued_thread_messages_recheck_idx")
      .on(table.state, table.recheckAt, table.id)
      .where(sql`${table.recheckAt} IS NOT NULL`),
    index("queued_thread_messages_retry_idx").on(
      table.state,
      table.nextAttemptAt,
      table.id,
    ),
    index("queued_thread_messages_coalesce_idx")
      .on(table.threadId, table.coalesceKey)
      .where(sql`${table.coalesceKey} IS NOT NULL`),
    index("queued_thread_messages_wait_holder_idx")
      .on(table.waitHolder, table.id)
      .where(sql`${table.waitHolder} IS NOT NULL`),
  ],
);
