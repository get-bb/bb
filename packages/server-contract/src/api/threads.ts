import { z } from "zod";
import {
  activeThinkingSchema,
  callerExecutionInputSourceSchema,
  completedTurnDisplaySchema,
  environmentSchema,
  hostSchema,
  jsonValueSchema,
  pluginIdSchema,
  pluginMetadataSchema,
  pendingInteractionResolutionSchema,
  pendingInteractionSchema,
  threadTimelineSubscriptionTargetSchema,
  permissionModeInputSchema,
  promptInputSchema,
  clientTurnRequestIdSchema,
  queuedMessageWaitHolderSchema,
  queuedMessageWaitingOnSchema,
  queuedMessageWaitReasonSchema,
  reasoningLevelSchema,
  sessionOptionSelectionsSchema,
  sessionOptionValueSchema,
  rawThreadIdSchema,
  serviceTierSchema,
  startedOnBehalfOfSchema,
  threadCreateOriginSchema,
  threadOriginKindSchema,
  threadListEntrySchema,
  threadQueuedMessageSchema,
  threadSearchSourceKindSchema,
  threadStatusSchema,
  threadTimelineActivePromptModeSchema,
  threadTimelineModelFallbackSchema,
  threadTimelinePendingTodosSchema,
  threadEventTypeValues,
  threadParentNotificationsSchema,
  threadVisibilitySchema,
  threadWithRuntimeSchema,
  threadWorkEnvironmentIdsSchema,
} from "@bb/domain";
import type { CallerExecutionInputSource } from "@bb/domain";
import { THREAD_EVENT_LIST_PAGE_SIZE } from "../common.js";
import { providerCommandSchema } from "./projects.js";
import {
  timelineConversationRowSchema,
  timelineRowSchema,
  timelineUserConversationRowSchema,
  timelineWorkflowWorkRowSchema,
} from "../thread-timeline.js";
import {
  createThreadEnvironmentArgsSchema,
  FILE_LIST_QUERY_MAX_LENGTH,
  isCommaSeparatedIncludeQueryValue,
  pathListIncludeQueryValueSchema,
  threadContextWindowUsageSchema,
  workspaceFileListResponseSchema,
  workspacePathListResponseSchema,
} from "./shared.js";
import {
  DEFAULT_TURN_RETRY_REASON,
  THREAD_MENTION_RESOLVE_MAX_IDS,
  PLUGIN_THREAD_METADATA_LIST_MAX_IDS,
  THREAD_ANCESTORS_LIST_MAX_IDS,
  THREAD_DESCENDANTS_LIST_MAX_IDS,
  THREAD_CASCADE_LIST_MAX_IDS,
  THREAD_LIST_MAX_IDS,
  parseThreadListThreadIds,
  THREAD_MESSAGE_CONTEXT_LIMIT,
} from "./thread-client-constants.js";
import {
  panelFileSourceSchema,
  threadOpenSplitSchema,
  threadPaneActionSchema,
} from "./thread-signals.js";
export {
  panelFileSourceSchema,
  threadOpenSplitSchema,
  threadOpenSignalLenientSchema,
  threadPaneActionSchema,
  threadPaneActionSignalLenientSchema,
  threadTimelineSignalLenientSchema,
  type ReceivedThreadTimelineSignal,
} from "./thread-signals.js";
export {
  DEFAULT_TURN_RETRY_REASON,
  IDEMPOTENCY_KEY_HEADER,
  THREAD_MENTION_RESOLVE_MAX_IDS,
  PLUGIN_THREAD_METADATA_LIST_MAX_IDS,
  THREAD_ANCESTORS_LIST_MAX_IDS,
  THREAD_DESCENDANTS_LIST_MAX_IDS,
  THREAD_CASCADE_LIST_MAX_IDS,
  THREAD_LIST_MAX_IDS,
  parseThreadListThreadIds,
  THREAD_COUNT_ROOT_PARENT,
  THREAD_MESSAGE_CONTEXT_LIMIT,
} from "./thread-client-constants.js";
export const sendMessageModeSchema = z.enum([
  "queue-if-active",
  "steer-if-active",
  "steer-if-supported",
  "auto",
  "start",
  "steer",
]);

export const executionInputFieldSourceSchema = callerExecutionInputSourceSchema;
export type ExecutionInputFieldSource = CallerExecutionInputSource;

export const createExecutionInputSourcesSchema = z
  .object({
    providerId: executionInputFieldSourceSchema.optional(),
    model: executionInputFieldSourceSchema.optional(),
    serviceTier: executionInputFieldSourceSchema.optional(),
    reasoningLevel: executionInputFieldSourceSchema.optional(),
    permissionMode: executionInputFieldSourceSchema.optional(),
  })
  .strict();
export type CreateExecutionInputSources = z.infer<
  typeof createExecutionInputSourcesSchema
>;

export const existingThreadExecutionInputSourcesSchema = z
  .object({
    model: executionInputFieldSourceSchema.optional(),
    serviceTier: executionInputFieldSourceSchema.optional(),
    reasoningLevel: executionInputFieldSourceSchema.optional(),
    permissionMode: executionInputFieldSourceSchema.optional(),
  })
  .strict();
export type ExistingThreadExecutionInputSources = z.infer<
  typeof existingThreadExecutionInputSourcesSchema
>;

export const createThreadRequestSchema = z
  .object({
    projectId: z.string().min(1),
    providerId: z.string().min(1).optional(),
    origin: threadCreateOriginSchema,
    originPluginId: z.string().min(1).optional(),
    pluginMetadata: pluginMetadataSchema.optional(),
    lifecycleOwnerThreadId: z.string().min(1).optional(),
    visibility: threadVisibilitySchema.optional(),
    title: z.string().min(1).optional(),
    input: z.array(promptInputSchema),
    model: z.string().min(1).optional(),
    serviceTier: serviceTierSchema.optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    sessionOptions: sessionOptionSelectionsSchema.optional(),
    permissionMode: permissionModeInputSchema.optional(),
    executionInputSources: createExecutionInputSourcesSchema.optional(),
    /**
     * Where the thread works. For a provider that runs in the bb server
     * (`placement: "server"`) the thread has no environment, so this is not
     * made or reused: anything but `project-default` is a hint the agent is
     * told once, with the first message, and `project-default` leaves the
     * agent to decide.
     */
    environment: createThreadEnvironmentArgsSchema,
    parentThreadId: z.string().min(1).optional(),
    senderThreadId: z.string().min(1).optional(),
    /**
     * Which turn outcomes wake the parent: `auto` (all, the default), `stuck`
     * (failed, interrupted, or blocked on an approval or question), or `off`.
     */
    parentNotifications: threadParentNotificationsSchema.optional(),
    sectionId: z.string().min(1).nullable().optional(),
    pinned: z.boolean().optional(),
    sourceThreadId: z.string().min(1).optional(),
    sourceSeqEnd: z.number().int().nonnegative().optional(),
    startedOnBehalfOf: startedOnBehalfOfSchema.nullable().default(null),
    originKind: threadOriginKindSchema.nullable().default(null),
    /**
     * Epoch ms at which this thread's first message should dispatch. Present ⇒
     * the thread is created `pending` with no turn and no environment work,
     * and the first message is queued as a row waiting on the clock. Absent
     * ⇒ attempt the dispatch now; when nothing blocks it no queued row is ever
     * created and creation runs exactly as it did before the queue existed.
     */
    sendAt: z.number().int().nonnegative().optional(),
    pluginSubmission: z
      .object({ pluginId: pluginIdSchema, data: jsonValueSchema })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.origin === "plugin" && value.originPluginId === undefined) {
      ctx.addIssue({
        code: "custom",
        message: 'originPluginId is required when origin is "plugin"',
        path: ["originPluginId"],
      });
    }
    if (value.origin !== "plugin" && value.originPluginId !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: 'originPluginId requires origin "plugin"',
        path: ["originPluginId"],
      });
    }
    if (value.pluginMetadata !== undefined && value.origin !== "plugin") {
      ctx.addIssue({
        code: "custom",
        message: 'pluginMetadata requires origin "plugin"',
        path: ["pluginMetadata"],
      });
    }
    if (
      value.pluginMetadata !== undefined &&
      value.originPluginId !== undefined &&
      !pluginIdSchema.safeParse(value.originPluginId).success
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "pluginMetadata requires originPluginId to be a valid plugin id",
        path: ["originPluginId"],
      });
    }
    if (value.originKind === null && value.input.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "input must contain at least one entry",
        path: ["input"],
      });
    }
    if (value.originKind === null && value.sourceSeqEnd !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "sourceSeqEnd requires an originKind",
        path: ["sourceSeqEnd"],
      });
    }
  });
export type CreateThreadRequest = z.infer<typeof createThreadRequestSchema>;

const agentOnlyPromptInputSchema = promptInputSchema.and(
  z.object({ visibility: z.literal("agent-only") }),
);

export const forkThreadRequestSchema = z
  .object({
    sourceThreadId: z.string().min(1),
    sourceSeqEnd: z.number().int().nonnegative().optional(),
    input: z.array(promptInputSchema).min(1).optional(),
    agentContextSeed: z.array(agentOnlyPromptInputSchema).min(1).optional(),
    title: z.string().min(1).optional(),
    permissionMode: permissionModeInputSchema.optional(),
    visibility: threadVisibilitySchema.default("visible"),
    environment: createThreadEnvironmentArgsSchema.optional(),
    origin: threadCreateOriginSchema.default("sdk"),
    originPluginId: z.string().min(1).optional(),
    pluginMetadata: pluginMetadataSchema.optional(),
    lifecycleOwnerThreadId: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.origin === "plugin" && value.originPluginId === undefined) {
      ctx.addIssue({
        code: "custom",
        message: 'originPluginId is required when origin is "plugin"',
        path: ["originPluginId"],
      });
    }
    if (value.origin !== "plugin" && value.originPluginId !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: 'originPluginId requires origin "plugin"',
        path: ["originPluginId"],
      });
    }
    if (value.pluginMetadata !== undefined && value.origin !== "plugin") {
      ctx.addIssue({
        code: "custom",
        message: 'pluginMetadata requires origin "plugin"',
        path: ["pluginMetadata"],
      });
    }
    if (
      value.pluginMetadata !== undefined &&
      value.originPluginId !== undefined &&
      !pluginIdSchema.safeParse(value.originPluginId).success
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "pluginMetadata requires originPluginId to be a valid plugin id",
        path: ["originPluginId"],
      });
    }
  });
export type ForkThreadRequest = z.infer<typeof forkThreadRequestSchema>;

const sendMessageRequestFieldsSchema = z.object({
  input: z.array(promptInputSchema).min(1),
  model: z.string().optional(),
  serviceTier: serviceTierSchema.optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  permissionMode: permissionModeInputSchema.optional(),
  executionInputSources: existingThreadExecutionInputSourcesSchema.optional(),
  mode: sendMessageModeSchema,
  senderThreadId: z.string().min(1).optional(),
  originPluginId: pluginIdSchema.optional(),
  pluginSubmission: z
    .object({ pluginId: pluginIdSchema, data: jsonValueSchema })
    .optional(),
  /**
   * Epoch ms at which this message should dispatch. Present ⇒ nothing is sent
   * now; the message is queued as a row waiting on the clock, and the due
   * sweep re-attempts it then. Absent ⇒ attempt the dispatch now.
   */
  sendAt: z.number().int().nonnegative().optional(),
  /**
   * Compact the thread's context with the provider's manual compaction, then
   * deliver this message once compaction finishes; the response reports
   * `delivery: "queued"`. Needs an idle or errored thread whose provider
   * supports manual compaction, and cannot be combined with `sendAt` or
   * `mode: "steer"`. Absent ⇒ send without compacting.
   */
  compactFirst: z.literal(true).optional(),
});

export const sendMessageRequestSchema = sendMessageRequestFieldsSchema;
export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

/**
 * How a `send` request was taken.
 *
 * Two outcomes, because there are two: the attempt cleared and dispatched, or
 * something blocked it and it queued. The four-way `sent`/`queued`/`deferred`/
 * `held` split this replaces described WHICH queueing mechanism took the
 * message, and there is only one now — so the useful half of that answer, WHY
 * it is waiting, moved onto the queued arm where it can be typed.
 */
export const sendMessageDeliverySchema = z.enum(["sent", "queued"]);
export type SendMessageDelivery = z.infer<typeof sendMessageDeliverySchema>;

export const threadPendingInteractionKindSchema = z.enum([
  "user_question",
  "approval",
  "plugin_request",
  "plugin",
]);
export type ThreadPendingInteractionKind = z.infer<
  typeof threadPendingInteractionKindSchema
>;

/**
 * A pending interaction on a thread, by id and kind. `user_question` is
 * answered with `threads.interactions.resolve` (`kind: "user_answer"`),
 * `approval` with a decision, and `plugin_request` / `plugin` with
 * `threads.interactions.respond`.
 */
export const threadPendingInteractionRefSchema = z
  .object({
    id: z.string().min(1),
    kind: threadPendingInteractionKindSchema,
  })
  .strict();
export type ThreadPendingInteractionRef = z.infer<
  typeof threadPendingInteractionRefSchema
>;

/**
 * A discriminated union rather than a flat record with nullable extras: a
 * `sent` message has no queued row and no wait, and modelling those as "null
 * for now" would invite every caller to check fields that cannot exist.
 */
export const sendMessageResponseSchema = z.discriminatedUnion("delivery", [
  z.object({
    ok: z.literal(true),
    delivery: z.literal("sent"),
    /**
     * Thread event sequence of the delivered message, comparable with a
     * timeline's `maxSeq`: a timeline whose `maxSeq` is at least this value
     * already contains the message. Null when the send recorded no message,
     * such as `/clear`.
     */
    messageSequence: z.number().int().nonnegative().nullable(),
  }),
  z.object({
    ok: z.literal(true),
    delivery: z.literal("queued"),
    queuedMessage: threadQueuedMessageSchema,
    /**
     * The pending interaction the message is held behind, when the thread's
     * turn is paused on one. The message does not answer it: it is delivered
     * as a new turn only after the interaction is answered. Null when the
     * message waits on anything else.
     */
    experimental_blockedBy: threadPendingInteractionRefSchema.nullable(),
  }),
]);
export type SendMessageResponse = z.infer<typeof sendMessageResponseSchema>;

// `sendAt` is deliberately dropped: an edit rewrites a message that has
// already been dispatched, so there is nothing left to schedule.
export const editMessageRequestSchema = sendMessageRequestFieldsSchema
  .omit({
    mode: true,
    sendAt: true,
    pluginSubmission: true,
    compactFirst: true,
  })
  .extend({
    operationId: z.string().min(1),
    expectedRequestSequence: z.number().int().nonnegative().optional(),
  })
  .strict();
export type EditMessageRequest = z.infer<typeof editMessageRequestSchema>;

export const editMessageResponseSchema = z
  .object({
    ok: z.literal(true),
    operationId: z.string().min(1),
    requestSequence: z.number().int().nonnegative(),
  })
  .strict();
export type EditMessageResponse = z.infer<typeof editMessageResponseSchema>;

/**
 * The reason a retry carries when the caller names none. Filled here at the
 * boundary so the queued row, its card and `bb thread queue list` all read the
 * same word whether the retry came from a plugin, the CLI or the app.
 */

export const retryTurnRequestSchema = z
  .object({
    /**
     * The failed turn to re-submit. Null means the thread's own most recent
     * turn, which is the one whose failure put it in `error` — the only turn a
     * caller who did not watch the failure happen can mean.
     */
    turnRequestId: clientTurnRequestIdSchema.nullable().default(null),
    /**
     * Epoch ms to retry at. Null attempts the retry now (it may still queue
     * behind a busy thread or a plugin wait, like any other dispatch); a future
     * instant queues the row on the clock, which is what a rate-limit window
     * wants.
     */
    sendAt: z.number().int().nonnegative().nullable().default(null),
    /** Why the turn is being retried, shown verbatim on the queued row. */
    reason: queuedMessageWaitReasonSchema.default(DEFAULT_TURN_RETRY_REASON),
  })
  .strict();
export type RetryTurnRequest = z.infer<typeof retryTurnRequestSchema>;

/**
 * What a retry did, mirroring `sendMessageResponseSchema`: a retry is a
 * dispatch of a turn that already exists, so it is delivered or queued on
 * exactly the same terms as a send. The two retry-specific facts ride along,
 * because a caller that let the server pick the turn has no other way to learn
 * which one it picked.
 */
export const retryTurnResponseSchema = z.discriminatedUnion("delivery", [
  z.object({
    ok: z.literal(true),
    delivery: z.literal("sent"),
    /** The ORIGINAL request of the retry chain, which the retry re-submits. */
    turnRequestId: clientTurnRequestIdSchema,
    /** Which attempt this retry is: 2 is the first retry. */
    attempt: z.number().int().min(2),
  }),
  z.object({
    ok: z.literal(true),
    delivery: z.literal("queued"),
    turnRequestId: clientTurnRequestIdSchema,
    attempt: z.number().int().min(2),
    /** The row now carrying the retry; addressable for send-now or cancel. */
    queuedMessageId: z.string().min(1),
    waitingOn: queuedMessageWaitingOnSchema,
    sendAt: z.number().int().nonnegative().nullable(),
  }),
]);
export type RetryTurnResponse = z.infer<typeof retryTurnResponseSchema>;

/**
 * The failed turn `POST /threads/:id/retry` would re-submit, reported on the
 * thread so a surface can offer Retry without guessing from the timeline.
 */
export const threadFailedTurnSchema = z
  .object({
    /** The failed request itself: what `retry --turn` asserts. */
    turnRequestId: clientTurnRequestIdSchema,
    /**
     * Whether the provider accepted the turn's input before it failed. False
     * means the provider never saw the message, so a retry re-sends it and a
     * new message would not; true means a retry asks the agent to continue.
     */
    inputAccepted: z.boolean(),
    /**
     * Whether a retry of this turn is already queued or being sent. A retry
     * call refuses with `retry_already_queued` while this is true.
     */
    retryQueued: z.boolean(),
  })
  .strict();
export type ThreadFailedTurn = z.infer<typeof threadFailedTurnSchema>;

export const sendQueuedMessageModeSchema = z.enum(["auto", "steer"]);
export type SendQueuedMessageMode = z.infer<typeof sendQueuedMessageModeSchema>;

export const createQueuedMessageRequestSchema = z.object({
  input: z.array(promptInputSchema).min(1),
  model: z.string().optional(),
  serviceTier: serviceTierSchema.optional(),
  reasoningLevel: reasoningLevelSchema.optional(),
  permissionMode: permissionModeInputSchema.optional(),
  executionInputSources: existingThreadExecutionInputSourcesSchema.optional(),
  senderThreadId: z.string().min(1).optional(),
});
export type CreateQueuedMessageRequest = z.infer<
  typeof createQueuedMessageRequestSchema
>;

export const updateQueuedMessageRequestSchema = z
  .object({
    expectedUpdatedAt: z.number().int().nonnegative(),
    input: z.array(promptInputSchema).min(1).optional(),
    sendAt: z.number().int().nonnegative().nullable().optional(),
    model: z.string().min(1).optional(),
    reasoningLevel: reasoningLevelSchema.optional(),
    permissionMode: permissionModeInputSchema.optional(),
    serviceTier: serviceTierSchema.optional(),
  })
  .refine(
    ({ expectedUpdatedAt: _expectedUpdatedAt, ...changes }) =>
      Object.values(changes).some((value) => value !== undefined),
    {
      message:
        "Provide at least one of input, sendAt, model, reasoningLevel, permissionMode, or serviceTier",
    },
  );
export type UpdateQueuedMessageRequest = z.infer<
  typeof updateQueuedMessageRequestSchema
>;

export const queuedMessageEditHoldResponseSchema = z.object({
  leaseMs: z.number().int().positive(),
});
export type QueuedMessageEditHoldResponse = z.infer<
  typeof queuedMessageEditHoldResponseSchema
>;

export const sendQueuedMessageRequestSchema = z.object({
  mode: sendQueuedMessageModeSchema,
});
export type SendQueuedMessageRequest = z.infer<
  typeof sendQueuedMessageRequestSchema
>;

export const reorderQueuedMessageRequestSchema = z.object({
  previousQueuedMessageId: z.string().min(1).nullable(),
  nextQueuedMessageId: z.string().min(1).nullable(),
  groupBoundaryQueuedMessageId: z.string().min(1).optional(),
});
export type ReorderQueuedMessageRequest = z.infer<
  typeof reorderQueuedMessageRequestSchema
>;

export const setQueuedMessageGroupBoundaryRequestSchema = z.object({
  expectedGroupedPrefixQueuedMessageIds: z.array(z.string().min(1)).min(1),
  groupBoundaryQueuedMessageId: z.string().min(1),
});
export type SetQueuedMessageGroupBoundaryRequest = z.infer<
  typeof setQueuedMessageGroupBoundaryRequestSchema
>;

export const sendQueuedMessageResponseSchema = z.discriminatedUnion(
  "delivery",
  [
    z.object({ ok: z.literal(true), delivery: z.literal("sent") }),
    z.object({
      ok: z.literal(true),
      delivery: z.literal("queued"),
      queuedMessage: threadQueuedMessageSchema,
    }),
  ],
);
export type SendQueuedMessageResponse = z.infer<
  typeof sendQueuedMessageResponseSchema
>;

export const threadListResponseSchema = z.array(threadListEntrySchema);
export type ThreadListResponse = z.infer<typeof threadListResponseSchema>;

export const sidebarThreadPageQuerySchema = z.object({
  cursor: z
    .string()
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
  sectionId: z.string().min(1).optional(),
  unsectioned: z.literal("true").optional(),
  limit: z.string().regex(/^\d+$/).optional(),
});
export type SidebarThreadPageQuery = z.infer<
  typeof sidebarThreadPageQuerySchema
>;

export const sidebarThreadPageResponseSchema = z.object({
  threads: threadListResponseSchema,
  nextCursor: z.string().nullable(),
});
export type SidebarThreadPageResponse = z.infer<
  typeof sidebarThreadPageResponseSchema
>;

export const resolveThreadMentionsRequestSchema = z
  .object({
    threadIds: z.array(rawThreadIdSchema).max(THREAD_MENTION_RESOLVE_MAX_IDS),
  })
  .strict();
export type ResolveThreadMentionsRequest = z.infer<
  typeof resolveThreadMentionsRequestSchema
>;

export const threadMentionResolutionSchema = z
  .object({
    threadId: rawThreadIdSchema,
    projectId: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

export const resolveThreadMentionsResponseSchema = z.array(
  threadMentionResolutionSchema,
);
export type ResolveThreadMentionsResponse = z.infer<
  typeof resolveThreadMentionsResponseSchema
>;

export const threadSearchHighlightRangeSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine((range) => range.end > range.start, {
    message: "highlight range end must be greater than start",
  });

export const threadSearchMatchSchema = z
  .object({
    sourceKind: threadSearchSourceKindSchema,
    text: z.string(),
    highlightRanges: z.array(threadSearchHighlightRangeSchema),
    sourceSeq: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type ThreadSearchMatch = z.infer<typeof threadSearchMatchSchema>;

export const threadSearchResultSchema = z
  .object({
    thread: threadListEntrySchema,
    matches: z.array(threadSearchMatchSchema),
  })
  .strict();

export const threadSearchResultGroupSchema = z
  .object({
    total: z.number().int().nonnegative(),
    totalCapped: z.boolean(),
    results: z.array(threadSearchResultSchema),
  })
  .strict();

export const threadSearchResponseSchema = z
  .object({
    active: threadSearchResultGroupSchema,
    archived: threadSearchResultGroupSchema,
  })
  .strict();
export type ThreadSearchResponse = z.infer<typeof threadSearchResponseSchema>;

export const threadResponseSchema = threadWithRuntimeSchema.extend({
  activeBackgroundAgentCount: z.number().int().nonnegative(),
  /**
   * Whether `POST /threads/:id/restore-environment` would build this thread a
   * replacement workspace right now. True only for a live, settled thread whose
   * environment was destroyed while the provider that created it is still here
   * and restores environments, and the machine it stood on is still here — so a
   * surface can offer the action instead of discovering the refusal by making
   * the call.
   */
  canRestoreEnvironment: z.boolean(),
  canEditMessages: z.boolean(),
  canSpawnChild: z.boolean(),
  /**
   * The turn whose failure put this thread in `error`, when a retry can
   * re-submit it. Null for a thread that is not in error, is archived, failed
   * while setting up its environment, or failed before dispatching any turn.
   */
  failedTurn: threadFailedTurnSchema.nullable(),
  // How many messages are waiting on this thread's queue right now — waiting on
  // the clock, on the running turn, on provisioning, on an interaction, or on
  // a plugin. The count alone drives the pending-region and thread-row badges;
  // `GET /threads/:id/queued-messages` supplies the reasons once a surface
  // actually renders them.
  queuedMessageCount: z.number().int().nonnegative(),
  /**
   * The oldest interaction on this thread still waiting for an answer, or null.
   * A `user_question`, `approval` or `plugin_request` pauses the thread's
   * turn: messages sent to the thread wait until it is answered.
   */
  experimental_pendingInteraction: threadPendingInteractionRefSchema.nullable(),
  workEnvironmentIds: threadWorkEnvironmentIdsSchema,
});
export type ThreadResponse = z.infer<typeof threadResponseSchema>;

export const threadIncludeOptionSchema = z.enum(["environment", "host"]);
export type ThreadIncludeOption = z.infer<typeof threadIncludeOptionSchema>;

export const threadGetQuerySchema = z.object({
  include: z
    .string()
    .min(1)
    .refine(
      (value) =>
        isCommaSeparatedIncludeQueryValue({
          allowedValues: threadIncludeOptionSchema.options,
          value,
        }),
      { message: "Invalid include" },
    )
    .optional(),
});
export type ThreadGetQuery = z.infer<typeof threadGetQuerySchema>;

export type ThreadPluginMetadataResponse = z.infer<typeof pluginMetadataSchema>;
export const threadPluginMetadataQuerySchema = z
  .object({ pluginId: pluginIdSchema })
  .strict();
export type ThreadPluginMetadataQuery = z.infer<
  typeof threadPluginMetadataQuerySchema
>;

function threadIdListSchema(maxIds: number) {
  return z
    .array(z.string().min(1), {
      error: (issue) =>
        issue.input === undefined
          ? `threadIds is required: an array of 1 to ${maxIds} thread IDs, [id] for one thread`
          : undefined,
    })
    .min(1)
    .max(maxIds);
}

export const pluginThreadMetadataListRequestSchema = z
  .object({
    pluginId: pluginIdSchema,
    threadIds: threadIdListSchema(PLUGIN_THREAD_METADATA_LIST_MAX_IDS),
  })
  .strict();
export type PluginThreadMetadataListRequest = z.infer<
  typeof pluginThreadMetadataListRequestSchema
>;
export const pluginThreadMetadataListResponseSchema = z
  .object({
    threads: z.array(
      z
        .object({ threadId: z.string(), metadata: pluginMetadataSchema })
        .strict(),
    ),
  })
  .strict();
export type PluginThreadMetadataListResponse = z.infer<
  typeof pluginThreadMetadataListResponseSchema
>;

export const threadAncestorsListRequestSchema = z
  .object({
    threadIds: threadIdListSchema(THREAD_ANCESTORS_LIST_MAX_IDS),
  })
  .strict();
export type ThreadAncestorsListRequest = z.infer<
  typeof threadAncestorsListRequestSchema
>;
export const threadAncestorsListResponseSchema = z
  .object({
    threads: z.array(
      z
        .object({ threadId: z.string(), ancestorIds: z.array(z.string()) })
        .strict(),
    ),
  })
  .strict();
export type ThreadAncestorsListResponse = z.infer<
  typeof threadAncestorsListResponseSchema
>;

export const threadDescendantsListRequestSchema = z
  .object({
    threadIds: threadIdListSchema(THREAD_DESCENDANTS_LIST_MAX_IDS),
    includeArchived: z.boolean().optional(),
    includeHidden: z.boolean().optional(),
  })
  .strict();
export type ThreadDescendantsListRequest = z.infer<
  typeof threadDescendantsListRequestSchema
>;
export const threadDescendantsListResponseSchema = z
  .object({
    threads: z.array(
      z
        .object({ threadId: z.string(), descendantIds: z.array(z.string()) })
        .strict(),
    ),
  })
  .strict();
export type ThreadDescendantsListResponse = z.infer<
  typeof threadDescendantsListResponseSchema
>;
export const threadCascadeActionSchema = z.enum(["archive", "delete"]);
export type ThreadCascadeAction = z.infer<typeof threadCascadeActionSchema>;
export const threadCascadeListRequestSchema = z
  .object({
    threadIds: threadIdListSchema(THREAD_CASCADE_LIST_MAX_IDS),
    action: threadCascadeActionSchema,
  })
  .strict();
export type ThreadCascadeListRequest = z.infer<
  typeof threadCascadeListRequestSchema
>;
export const threadCascadeListResponseSchema = z
  .object({
    threads: z.array(
      z
        .object({ threadId: z.string(), cascadeThreadIds: z.array(z.string()) })
        .strict(),
    ),
  })
  .strict();
export type ThreadCascadeListResponse = z.infer<
  typeof threadCascadeListResponseSchema
>;
export const updateThreadPluginMetadataRequestSchema = z
  .object({
    pluginId: pluginIdSchema,
    set: pluginMetadataSchema.optional(),
    remove: z.array(z.string()).optional(),
  })
  .strict()
  .superRefine(({ set, remove }, ctx) => {
    if (remove && new Set(remove).size !== remove.length) {
      ctx.addIssue({
        code: "custom",
        message: "remove contains duplicate keys",
        path: ["remove"],
      });
    }
    if (set && remove?.some((key) => Object.hasOwn(set, key))) {
      ctx.addIssue({
        code: "custom",
        message: "set and remove overlap",
        path: ["remove"],
      });
    }
  });
export type UpdateThreadPluginMetadataRequest = z.infer<
  typeof updateThreadPluginMetadataRequestSchema
>;

export const threadWithIncludesResponseSchema = threadResponseSchema.extend({
  environment: environmentSchema.nullable().optional(),
  host: hostSchema.nullable().optional(),
  environmentHostName: z.string().nullable().optional(),
});
export type ThreadWithIncludesResponse = z.infer<
  typeof threadWithIncludesResponseSchema
>;

export const threadPendingInteractionsResponseSchema = z.array(
  pendingInteractionSchema,
);
export type ThreadPendingInteractionsResponse = z.infer<
  typeof threadPendingInteractionsResponseSchema
>;

export const resolvePendingInteractionRequestSchema =
  pendingInteractionResolutionSchema;
export type ResolvePendingInteractionRequest = z.infer<
  typeof resolvePendingInteractionRequestSchema
>;

export const respondPluginInteractionRequestSchema = z.object({
  value: jsonValueSchema,
});
export type RespondPluginInteractionRequest = z.infer<
  typeof respondPluginInteractionRequestSchema
>;

/**
 * Filters for the cross-thread queue list — the replacement for the hold
 * list, and cross-thread for the same reason it was: "what is queued right
 * now" is a whole-workspace question (`bb thread queue list` with no thread, a
 * limiter plugin's own bookkeeping, a router recovering its rows after a
 * restart) that no single thread's list can answer.
 *
 * `waitHolder` is the indexed one. It answers "every row this plugin is
 * holding", which is exactly what a plugin needs on restart and what the
 * orphan sweep needs per uninstalled plugin.
 */
export const queuedMessageListQuerySchema = z.object({
  threadId: z.string().min(1).optional(),
  waitHolder: queuedMessageWaitHolderSchema.optional(),
});
export type QueuedMessageListQuery = z.infer<
  typeof queuedMessageListQuerySchema
>;

export const threadQueuedMessageListResponseSchema = z.array(
  threadQueuedMessageSchema,
);
export type ThreadQueuedMessageListResponse = z.infer<
  typeof threadQueuedMessageListResponseSchema
>;

export const threadChildSummaryResponseSchema = z.object({
  nonDeletedChildCount: z.number().int().nonnegative(),
  unarchivedDescendantCount: z.number().int().nonnegative(),
});
export type ThreadChildSummaryResponse = z.infer<
  typeof threadChildSummaryResponseSchema
>;

export const deleteThreadRequestSchema = z.object({
  childThreadsConfirmed: z.boolean(),
});
export type DeleteThreadRequest = z.infer<typeof deleteThreadRequestSchema>;

export const updateThreadRequestSchema = z
  .object({
    title: z.string().min(1).nullable(),
    sectionId: z.string().min(1).nullable(),
    parentThreadId: z.string().min(1).nullable(),
    model: z.string().min(1).nullable(),
    reasoningLevel: reasoningLevelSchema.nullable(),
    sessionOptions: z.record(
      z.string().min(1),
      sessionOptionValueSchema.nullable(),
    ),
    visibility: threadVisibilitySchema,
    parentNotifications: threadParentNotificationsSchema,
  })
  .partial()
  .refine(
    (value) =>
      value.parentNotifications !== undefined ||
      value.title !== undefined ||
      value.sectionId !== undefined ||
      value.parentThreadId !== undefined ||
      value.model !== undefined ||
      value.reasoningLevel !== undefined ||
      value.sessionOptions !== undefined ||
      value.visibility !== undefined,
    "At least one field must be provided",
  );
export type UpdateThreadRequest = z.infer<typeof updateThreadRequestSchema>;

export const reorderPinnedThreadRequestSchema = z.object({
  previousThreadId: z.string().min(1).nullable(),
  nextThreadId: z.string().min(1).nullable(),
});
export type ReorderPinnedThreadRequest = z.infer<
  typeof reorderPinnedThreadRequestSchema
>;

export type PanelFileSource = z.infer<typeof panelFileSourceSchema>;

export type ThreadOpenSplit = z.infer<typeof threadOpenSplitSchema>;

export const threadOpenFileSchema = z
  .object({
    source: panelFileSourceSchema,
    path: z.string().min(1),
    lineNumber: z.number().int().positive().nullable(),
  })
  .strict();
export type ThreadOpenFile = z.infer<typeof threadOpenFileSchema>;

export const threadOpenSignalSchema = z
  .object({
    type: z.literal("thread-open"),
    projectId: z.string().min(1),
    threadId: z.string().min(1),
    split: threadOpenSplitSchema,
    file: threadOpenFileSchema.nullable(),
  })
  .strict();
export type ThreadOpenSignal = z.infer<typeof threadOpenSignalSchema>;

export const threadOpenRequestSchema = z
  .object({
    split: threadOpenSplitSchema.optional(),
    file: threadOpenFileSchema.nullable(),
  })
  .strict();
export type ThreadOpenRequest = z.infer<typeof threadOpenRequestSchema>;

export const threadOpenResponseSchema = z.object({
  delivered: z.number().int().nonnegative(),
});
export type ThreadOpenResponse = z.infer<typeof threadOpenResponseSchema>;

export type ThreadPaneAction = z.infer<typeof threadPaneActionSchema>;

export const threadPaneActionRequestSchema = z
  .object({ action: threadPaneActionSchema })
  .strict();
export type ThreadPaneActionRequest = z.infer<
  typeof threadPaneActionRequestSchema
>;

export const threadPaneActionSignalSchema = z
  .object({
    type: z.literal("thread-pane-action"),
    projectId: z.string().min(1),
    threadId: z.string().min(1),
    action: threadPaneActionSchema,
  })
  .strict();
export type ThreadPaneActionSignal = z.infer<
  typeof threadPaneActionSignalSchema
>;

export const threadPaneActionResponseSchema = z.object({
  delivered: z.number().int().nonnegative(),
});
export type ThreadPaneActionResponse = z.infer<
  typeof threadPaneActionResponseSchema
>;

export const threadArchiveAllResponseSchema = z.object({
  ok: z.literal(true),
  archivedThreadIds: z.array(z.string().min(1)),
});
export type ThreadArchiveAllResponse = z.infer<
  typeof threadArchiveAllResponseSchema
>;

/**
 * Reads the `threadIds` list filter. The empty string is the empty set, so a
 * caller with no IDs gets no threads instead of every thread.
 */

export const threadListQuerySchema = z.object({
  projectId: z.string().min(1).optional(),
  environmentId: z.string().min(1).optional(),
  hostId: z.string().min(1).optional(),
  parentThreadId: z.string().min(1).optional(),
  sourceThreadId: z.string().min(1).optional(),
  archived: z.enum(["true", "false"]).optional(),
  sectionId: z.string().min(1).optional(),
  unsectioned: z.enum(["true", "false"]).optional(),
  hasParent: z.enum(["true", "false"]).optional(),
  originKind: threadOriginKindSchema.optional(),
  originPluginId: z.string().min(1).optional(),
  includeHidden: z.enum(["true", "false"]).optional(),
  threadIds: z
    .string()
    .refine(
      (value) => {
        const ids = parseThreadListThreadIds(value);
        return (
          ids.length <= THREAD_LIST_MAX_IDS && ids.every((id) => id.length > 0)
        );
      },
      {
        message: `threadIds must be at most ${THREAD_LIST_MAX_IDS} comma-separated thread IDs`,
      },
    )
    .optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  offset: z.string().regex(/^\d+$/).optional(),
});
export type ThreadListQuery = z.infer<typeof threadListQuerySchema>;

/**
 * Grouping for `GET /threads/count`. Omitted, the route answers one total.
 * `host` groups by the host the thread's environment lives on; a thread with
 * no environment yet counts under the `null` key.
 */
export const threadCountGroupBySchema = z.enum(["host", "provider", "project"]);
export type ThreadCountGroupBy = z.infer<typeof threadCountGroupBySchema>;

/**
 * Filters for `GET /threads/count`. Every value is a string because this is a
 * query string; the route parses them once at the boundary.
 *
 * `parentThreadId` is deliberately three-valued and unambiguous: omitted means
 * "do not filter on parentage", the literal `"none"` means root threads only
 * (`parent_thread_id IS NULL`), and any other value is that parent's id. An
 * empty string would have been ambiguous with an omitted parameter, and a
 * thread id can never be `"none"` (ids are prefixed `thr_`).
 */

export const threadCountQuerySchema = z.object({
  status: threadStatusSchema.optional(),
  hostId: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
  parentThreadId: z.string().min(1).optional(),
  groupBy: threadCountGroupBySchema.optional(),
  /** Count archived threads too; omitted/false excludes them (deleted always are). */
  includeArchived: z.enum(["true", "false"]).optional(),
  /** Count hidden threads too; omitted/false counts visible threads only. */
  includeHidden: z.enum(["true", "false"]).optional(),
});
export type ThreadCountQuery = z.infer<typeof threadCountQuerySchema>;

/**
 * `total` is always the count of every matching thread. `groups` is present
 * exactly when `groupBy` was requested — an ungrouped count has no group list,
 * rather than one anonymous group.
 */
export const threadCountResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  groups: z
    .array(
      z.object({
        /** The host/provider/project id, or null for threads with none. */
        key: z.string().nullable(),
        count: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export type ThreadCountResponse = z.infer<typeof threadCountResponseSchema>;

/**
 * One thread currently occupying capacity — canonical status `starting` or
 * `active`. Archived and deleted threads are excluded (neither runs); hidden
 * ones are not, because a hidden thread burns a real slot on a real machine.
 *
 * The row is an id and the machine that id is occupying, and nothing else.
 * `hostId` is here because a per-host pool cannot be derived from an id
 * without a query per row; every other question a caller might ask is
 * answerable by fetching the thread it names.
 *
 * **Exact inside the `message.dispatch` hook, a snapshot everywhere else.**
 * Hook passes run one at a time under a server-wide lock, and a cleared first
 * attempt commits its `pending → starting` flip before that lock releases — so
 * the next handler in line sees the admission the previous one granted. Read
 * anywhere else (a background service, an HTTP client, a `turn.failed`
 * listener) it is an ordinary query that races with every concurrent dispatch,
 * exactly like `threads.count`.
 * See {@link threadRunningResponseSchema}'s consumers in the plugin authoring
 * guide for the one boundary case: a warm follow-up's `idle → active` flip
 * commits just after the lock, so admissions of already-live threads can be
 * momentarily invisible.
 */
export const threadRunningEntrySchema = z.object({
  id: z.string(),
  /** The machine it runs on; null while no environment has been chosen. */
  hostId: z.string().nullable(),
});

export const threadRunningResponseSchema = z.array(threadRunningEntrySchema);
export type ThreadRunningResponse = z.infer<typeof threadRunningResponseSchema>;

export const threadSearchQuerySchema = z.object({
  query: z.string().trim().min(2),
  limitPerGroup: z.string().regex(/^\d+$/).optional(),
});
export type ThreadSearchQuery = z.infer<typeof threadSearchQuerySchema>;

export const timelinePaginationCursorSchema = z
  .object({
    anchorSeq: z.number().int().nonnegative(),
    anchorId: z.string().min(1),
  })
  .strict();
export type TimelinePaginationCursor = z.infer<
  typeof timelinePaginationCursorSchema
>;

export const timelinePageMetadataSchema = z
  .object({
    returnedSegmentCount: z.number().int().nonnegative(),
    olderCursor: timelinePaginationCursorSchema.nullable(),
    historySnapshot: z.string(),
    olderRowsSourceSeqEnd: z.number().int().nonnegative().nullable(),
    olderRowUpdates: z.array(timelineRowSchema).optional(),
  })
  .strict();
export type TimelinePageMetadata = z.infer<typeof timelinePageMetadataSchema>;

export const THREAD_TIMELINE_ANCHOR_PAIR_MESSAGE =
  "beforeAnchorSeq and beforeAnchorId must be provided together: they are the anchorSeq and anchorId of the timelinePage.olderCursor of the page read before. Leave both out for the latest page";

export const threadTimelineQuerySchema = z
  .object({
    includeNestedRows: z.enum(["true", "false"]),
    segmentLimit: z.string().regex(/^\d+$/),
    beforeAnchorSeq: z.string().regex(/^(0|[1-9]\d*)$/),
    beforeAnchorId: z.string().min(1),
    afterTag: z.string().min(1),
    deferContent: z.enum(["true", "false"]),
  })
  .partial()
  .superRefine((query, context) => {
    const hasBeforeAnchorSeq = query.beforeAnchorSeq !== undefined;
    const hasBeforeAnchorId = query.beforeAnchorId !== undefined;

    if (hasBeforeAnchorSeq === hasBeforeAnchorId) {
      return;
    }

    context.addIssue({
      code: "custom",
      message: THREAD_TIMELINE_ANCHOR_PAIR_MESSAGE,
      path: hasBeforeAnchorSeq ? ["beforeAnchorId"] : ["beforeAnchorSeq"],
    });
  });
export type ThreadTimelineQuery = z.infer<typeof threadTimelineQuerySchema>;

export const timelineTurnSummaryDetailsQuerySchema = z.object({
  beforeCursor: z.string().min(1).optional(),
  deferContent: z.enum(["true", "false"]).optional(),
  itemId: z.string().min(1).optional(),
  turnId: z.string().min(1),
  sourceSeqStart: z.string().regex(/^\d+$/),
  sourceSeqEnd: z.string().regex(/^\d+$/),
});
export type TimelineTurnSummaryDetailsQuery = z.infer<
  typeof timelineTurnSummaryDetailsQuerySchema
>;

export const threadEventsQuerySchema = z
  .object({
    afterSeq: z.string().regex(/^\d+$/),
    beforeSeq: z.string().regex(/^\d+$/),
    limit: z
      .string()
      .regex(/^\d+$/)
      .refine(
        (value) => Number(value) <= THREAD_EVENT_LIST_PAGE_SIZE,
        `limit cannot exceed ${THREAD_EVENT_LIST_PAGE_SIZE} events per request: read further pages with afterSeq or beforeSeq`,
      ),
    order: z.enum(["asc", "desc"]),
    types: z.string().refine(
      (value) =>
        isCommaSeparatedIncludeQueryValue({
          allowedValues: threadEventTypeValues,
          value,
        }),
      "Invalid thread event types",
    ),
  })
  .partial();
export type ThreadEventsQuery = z.infer<typeof threadEventsQuerySchema>;

export const threadEventWaitQuerySchema = z.object({
  type: z.string().min(1),
  afterSeq: z.string().regex(/^\d+$/).optional(),
  waitMs: z.string().regex(/^\d+$/).optional(),
});
export type ThreadEventWaitQuery = z.infer<typeof threadEventWaitQuerySchema>;

export const threadStatusWaitQuerySchema = z.object({
  notStatus: threadStatusSchema,
  waitMs: z.string().regex(/^\d+$/),
});
export type ThreadStatusWaitQuery = z.infer<typeof threadStatusWaitQuerySchema>;

const threadMessageContextCountSchema = z
  .string()
  .regex(/^\d+$/)
  .refine(
    (value) => Number(value) <= THREAD_MESSAGE_CONTEXT_LIMIT,
    `Message context cannot exceed ${THREAD_MESSAGE_CONTEXT_LIMIT}`,
  );

export const threadMessageQuerySchema = z
  .object({
    before: threadMessageContextCountSchema,
    after: threadMessageContextCountSchema,
  })
  .partial();
export type ThreadMessageQuery = z.infer<typeof threadMessageQuerySchema>;

export const threadMessageResponseSchema = z.object({
  message: timelineConversationRowSchema,
  before: z.array(timelineConversationRowSchema),
  after: z.array(timelineConversationRowSchema),
});
export type ThreadMessageResponse = z.infer<typeof threadMessageResponseSchema>;

export const threadStorageFilesQuerySchema = z
  .object({
    query: z.string().min(1).max(FILE_LIST_QUERY_MAX_LENGTH),
    limit: z.string().regex(/^\d+$/),
  })
  .partial();
export type ThreadStorageFilesQuery = z.infer<
  typeof threadStorageFilesQuerySchema
>;

export const threadStoragePathsQuerySchema =
  threadStorageFilesQuerySchema.extend({
    includeFiles: pathListIncludeQueryValueSchema,
    includeDirectories: pathListIncludeQueryValueSchema,
  });
export type ThreadStoragePathsQuery = z.infer<
  typeof threadStoragePathsQuerySchema
>;

export const threadStorageLocationResponseSchema = z
  .object({
    hostId: z.string().min(1),
    storageRootPath: z.string().min(1),
  })
  .strict();
export type ThreadStorageLocationResponse = z.infer<
  typeof threadStorageLocationResponseSchema
>;

export const timelineTurnSummaryDetailsResponseSchema = z.object({
  olderCursor: z.string().nullable().optional(),
  historySnapshot: z.string().optional(),
  rows: z.array(timelineRowSchema),
});
export type TimelineTurnSummaryDetailsResponse = z.infer<
  typeof timelineTurnSummaryDetailsResponseSchema
>;

const threadTimelineSessionOptionBaseShape = {
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().nullable(),
  category: z.string().nullable(),
};

export const threadTimelineSessionOptionSchema = z.discriminatedUnion("type", [
  z.object({
    ...threadTimelineSessionOptionBaseShape,
    type: z.literal("select"),
    value: z.string(),
    pendingValue: z.string().nullable(),
    values: z.array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        description: z.string().nullable(),
        group: z.string().nullable(),
      }),
    ),
  }),
  z.object({
    ...threadTimelineSessionOptionBaseShape,
    type: z.literal("boolean"),
    value: z.boolean(),
    pendingValue: z.boolean().nullable(),
  }),
]);
export type ThreadTimelineSessionOption = z.infer<
  typeof threadTimelineSessionOptionSchema
>;

const threadTimelineWindowFieldsShape = {
  contextBoundarySeq: z.number().int().nonnegative().nullable(),
  completedTurnDisplay: completedTurnDisplaySchema,
  activePromptMode: threadTimelineActivePromptModeSchema.nullable(),
  activeThinking: activeThinkingSchema.nullable(),
  activeWorkflows: z.array(timelineWorkflowWorkRowSchema),
  activeBackgroundCommands: z.array(timelineWorkflowWorkRowSchema),
  pendingSteers: z.array(timelineUserConversationRowSchema),
  pendingTodos: threadTimelinePendingTodosSchema.nullable(),
  extensionStates: z.record(z.string(), jsonValueSchema),
  providerCommands: z
    .array(providerCommandSchema.omit({ pluginId: true }))
    .nullable(),
  sessionOptions: z.array(threadTimelineSessionOptionSchema).nullable(),
  modelFallback: threadTimelineModelFallbackSchema.nullable(),
  timelinePage: timelinePageMetadataSchema,
};

export const THREAD_TIMELINE_WINDOW_FIELD_KEYS = [
  "contextBoundarySeq",
  "completedTurnDisplay",
  "activePromptMode",
  "activeThinking",
  "activeWorkflows",
  "activeBackgroundCommands",
  "pendingSteers",
  "pendingTodos",
  "extensionStates",
  "providerCommands",
  "sessionOptions",
  "modelFallback",
] as const satisfies readonly (keyof typeof threadTimelineWindowFieldsShape)[];

const threadTimelineTagSchema = z.string().min(1);

export const threadTimelineResponseSchema = z.object({
  rows: z.array(timelineRowSchema),
  ...threadTimelineWindowFieldsShape,
  contextWindowUsage: threadContextWindowUsageSchema.optional(),
  maxSeq: z.number().int().nonnegative(),
  tag: threadTimelineTagSchema,
});
export type ThreadTimelineResponse = z.infer<
  typeof threadTimelineResponseSchema
>;

export const timelineRowOrderSchema = z.array(
  z.union([
    z.string().min(1),
    z.tuple([z.number().int().nonnegative(), z.number().int().positive()]),
  ]),
);
export type TimelineRowOrder = z.infer<typeof timelineRowOrderSchema>;

export const TIMELINE_PAGE_FIELD_KEYS = [
  "returnedSegmentCount",
  "olderCursor",
  "historySnapshot",
  "olderRowsSourceSeqEnd",
] as const satisfies readonly (keyof TimelinePageMetadata)[];

export const timelinePagePatchSchema = timelinePageMetadataSchema
  .extend({ olderRowUpdates: z.array(timelineRowSchema).nullable() })
  .partial();
export type TimelinePagePatch = z.infer<typeof timelinePagePatchSchema>;

export const timelineDeltaFieldsSchema = z
  .object({
    ...threadTimelineWindowFieldsShape,
    contextWindowUsage: threadContextWindowUsageSchema.nullable(),
    timelinePage: timelinePagePatchSchema,
  })
  .partial();
export type TimelineDeltaFields = z.infer<typeof timelineDeltaFieldsSchema>;

const timelineRowPatchPathSchema = z
  .array(z.union([z.string(), z.number().int().nonnegative()]))
  .min(1);

export const timelineRowPatchOperationSchema = z.union([
  z.tuple([z.literal("append"), timelineRowPatchPathSchema, z.string()]),
  z.tuple([z.literal("set"), timelineRowPatchPathSchema, z.unknown()]),
  z.tuple([z.literal("delete"), timelineRowPatchPathSchema]),
]);
export type TimelineRowPatchOperation = z.infer<
  typeof timelineRowPatchOperationSchema
>;

export const timelineRowPatchSchema = z.object({
  id: z.string().min(1),
  ops: z.array(timelineRowPatchOperationSchema).min(1),
});
export type TimelineRowPatch = z.infer<typeof timelineRowPatchSchema>;

export const timelineDeltaSchema = z.object({
  afterTag: threadTimelineTagSchema,
  upsertRows: z.array(timelineRowSchema),
  patchRows: z.array(timelineRowPatchSchema).optional(),
  rowOrder: timelineRowOrderSchema.optional(),
  fields: timelineDeltaFieldsSchema,
});
export type TimelineDelta = z.infer<typeof timelineDeltaSchema>;

export const threadTimelineDeltaResponseSchema = z.object({
  maxSeq: z.number().int().nonnegative(),
  tag: threadTimelineTagSchema,
  delta: timelineDeltaSchema,
});
export type ThreadTimelineDeltaResponse = z.infer<
  typeof threadTimelineDeltaResponseSchema
>;

export const threadTimelineReadResponseSchema = z.union([
  threadTimelineDeltaResponseSchema,
  threadTimelineResponseSchema,
]);
export type ThreadTimelineReadResponse = z.infer<
  typeof threadTimelineReadResponseSchema
>;

export const threadHeadStateResponseSchema = z.object({
  activePromptMode: threadTimelineWindowFieldsShape.activePromptMode,
  contextWindowUsage: threadContextWindowUsageSchema.nullable(),
  extensionStates: threadTimelineWindowFieldsShape.extensionStates,
  modelFallback: threadTimelineWindowFieldsShape.modelFallback,
  pendingTodos: threadTimelineWindowFieldsShape.pendingTodos,
  providerCommands: threadTimelineWindowFieldsShape.providerCommands,
  sessionOptions: threadTimelineWindowFieldsShape.sessionOptions,
});
export type ThreadHeadStateResponse = z.infer<
  typeof threadHeadStateResponseSchema
>;

export const threadTimelineSignalSchema = z
  .object({
    type: z.literal("thread-timeline"),
    target: threadTimelineSubscriptionTargetSchema,
    afterSequence: z.null(),
    timeline: threadTimelineReadResponseSchema,
  })
  .strict();
export type ThreadTimelineSignal = z.infer<typeof threadTimelineSignalSchema>;

export const threadConversationOutlineAttachmentSummarySchema = z
  .object({
    imageCount: z.number().int().nonnegative(),
    fileCount: z.number().int().nonnegative(),
  })
  .strict();
export type ThreadConversationOutlineAttachmentSummary = z.infer<
  typeof threadConversationOutlineAttachmentSummarySchema
>;

export const threadConversationOutlineItemSchema = z
  .object({
    id: z.string().min(1),
    messageSeq: z.number().int(),
    role: z.enum(["user", "assistant"]),
    preview: z.string(),
    attachmentSummary:
      threadConversationOutlineAttachmentSummarySchema.nullable(),
  })
  .strict();
export type ThreadConversationOutlineItem = z.infer<
  typeof threadConversationOutlineItemSchema
>;

export const threadConversationOutlineQuerySchema = z
  .object({
    role: z.enum(["user", "assistant"]),
  })
  .partial();
export type ThreadConversationOutlineQuery = z.infer<
  typeof threadConversationOutlineQuerySchema
>;

export const threadConversationOutlineResponseSchema = z
  .object({
    items: z.array(threadConversationOutlineItemSchema),
    maxSeq: z.number().int().nonnegative(),
  })
  .strict();
export type ThreadConversationOutlineResponse = z.infer<
  typeof threadConversationOutlineResponseSchema
>;

export const threadStorageFileListResponseSchema =
  workspaceFileListResponseSchema.extend({
    storageRootPath: z.string(),
  });
export type ThreadStorageFileListResponse = z.infer<
  typeof threadStorageFileListResponseSchema
>;

export const threadStoragePathListResponseSchema =
  workspacePathListResponseSchema.extend({
    storageRootPath: z.string(),
  });
export type ThreadStoragePathListResponse = z.infer<
  typeof threadStoragePathListResponseSchema
>;
