import {
  childThreadOutcomeSchema,
  threadEventTurnStatusSchema,
  type PromptInput,
  type SystemMessageSubject,
  type ThreadEventTurnStatus,
  type ChildThreadOutcome,
} from "@bb/domain";
import {
  afterCommit,
  getThread,
  listActiveBackgroundTaskCountsByThreadIds,
} from "@bb/db";
import { renderTemplate } from "@bb/templates";
import { z } from "zod";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { requestQueuedMessageDispatchAt } from "./queued-message-dispatch.js";
import { resolveExistingThreadExecutionPlanSync } from "./thread-execution-plan.js";
import {
  postCoalescedSystemNotice,
  type CoalescedNotice,
} from "./coalesced-system-notices.js";
import {
  buildParentSystemInputFromTemplateSlot,
  buildParentSystemThreadMention,
  parentSystemThreadLabel,
  queueParentSystemMessage,
  type ParentSystemInputSegment,
  type ParentSystemMessageTaxonomy,
  type ParentSystemRenderedMention,
  type ParentSystemThreadMentionSource,
} from "./parent-system-messages.js";
import {
  childOutcomeSystemMessageKind,
  systemMessageKindForTemplate,
} from "./system-message-kind.js";
import {
  getLastThreadErrorMessage,
  getTurnFinalOutput,
} from "./thread-data.js";
import { sliceUtf16Head } from "@bb/text-utils";

export type ChildThreadNotificationSource = ParentSystemThreadMentionSource;

const childThreadTurnNotificationBatchItemSchema = z.object({
  activeWorkflowCount: z.number().int().nonnegative(),
  childThread: z.object({
    id: z.string(),
    projectId: z.string(),
    title: z.string().nullable(),
  }),
  terminalOutput: z.string().nullable(),
  turnStatus: threadEventTurnStatusSchema,
  failureContext: z.string().optional(),
  failureReason: z.string().optional(),
  interruption: childThreadOutcomeSchema.shape.interruption,
  recordedAt: z.number().int().nonnegative().optional(),
});
const childThreadTurnNotificationBatchSchema = z.array(
  childThreadTurnNotificationBatchItemSchema,
);
export type ChildThreadTurnNotificationBatchItem = z.infer<
  typeof childThreadTurnNotificationBatchItemSchema
>;

interface ChildThreadTurnStatusBatchLine {
  item: ChildThreadTurnNotificationBatchItem;
  mention: ParentSystemRenderedMention;
}

interface RenderChildThreadTurnStatusBatchTextArgs {
  lines: ChildThreadTurnStatusBatchLine[];
}

interface FormatChildThreadTurnStatusLineArgs {
  line: ChildThreadTurnStatusBatchLine;
}

interface BuildChildThreadTurnStatusBatchInputArgs {
  items: ChildThreadTurnNotificationBatchItem[];
}

interface BuildChildThreadNeedsAttentionInputArgs {
  blockerSummary: string | null;
  childThread: ChildThreadNotificationSource;
}

interface QueueChildThreadTurnNotificationArgs {
  childThread: ChildThreadNotificationSource;
  parentThreadId: string;
  turnStatus: ThreadEventTurnStatus;
  turnId: string | null;
  failureContext?: string;
  interruption?: ChildThreadOutcome["interruption"];
}

interface QueueChildThreadNeedsAttentionNotificationArgs {
  blockerSummary: string | null;
  childThread: ChildThreadNotificationSource;
  parentThreadId: string;
}

const CHILD_THREAD_TURN_NOTIFICATION_BATCH_DELAY_MS = 2_000;
export const CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY = "child-outcomes";
let lastChildThreadNotificationRecordedAt = 0;

function nextChildThreadNotificationRecordedAt(minExclusive = 0): number {
  const next = Math.max(
    Date.now(),
    lastChildThreadNotificationRecordedAt + 1,
    minExclusive + 1,
  );
  lastChildThreadNotificationRecordedAt = next;
  return next;
}
const CHILD_THREAD_OUTCOME_BATCH_UPDATES_SLOT =
  "__BB_CHILD_THREAD_OUTCOME_BATCH_UPDATES__";
const CHILD_THREAD_MENTION_SLOT = "__BB_CHILD_THREAD_MENTION__";
const CHILD_THREAD_TERMINAL_OUTPUT_EXCERPT_CHAR_LIMIT = 12_000;
const CHILD_THREAD_FAILURE_REASON_CHAR_LIMIT = 1_000;
const CHILD_THREAD_INSPECTION_GUIDANCE =
  "Review the thread before deciding next steps.";
const CHILD_THREAD_NEEDS_ATTENTION_FALLBACK_SUMMARY =
  "It is blocked on a pending interaction.";
const CHILD_THREAD_RUNNING_WORKFLOW_GUIDANCE =
  "A workflow it started is still running, so this output is not its final result. The thread will report again when the workflow finishes.";
const CHILD_THREAD_BATCH_RUNNING_WORKFLOW_GUIDANCE =
  "Threads with a workflow still running have not finished; they will report again when their workflow does.";

function childThreadTurnStatusLabel(
  item: ChildThreadTurnNotificationBatchItem,
): string {
  if (item.failureContext) return item.failureContext;
  const { turnStatus } = item;
  switch (turnStatus) {
    case "completed":
      return "completed";
    case "failed":
      return item.failureReason ? `failed: ${item.failureReason}` : "failed";
    case "interrupted":
      return `was interrupted${childThreadInterruptionCauseText(item.interruption)}`;
    default: {
      const exhaustiveCheck: never = turnStatus;
      return exhaustiveCheck;
    }
  }
}

function childThreadInterruptionCauseText(
  interruption: ChildThreadOutcome["interruption"],
): string {
  if (!interruption) return "";
  if (interruption.cause === "host-connection-lost")
    return " because its host connection was lost";
  switch (interruption.reason) {
    case "host-daemon-restarted":
      return " because its host daemon restarted";
    case "host-removed":
      return " because its host was removed";
    case "provider-turn-idle":
      return " because its provider turn went idle";
    case "server-restarted":
      return " because the bb server restarted";
    case "manual-stop":
      return "";
  }
}

function childThreadOutputTruncationMarker(args: {
  omittedLength: number;
  threadId: string;
}): string {
  const count = args.omittedLength.toLocaleString("en-US");
  const unit = args.omittedLength === 1 ? "character" : "characters";
  return `\n\n[... output truncated: ${count} more ${unit}. The whole report: \`bb thread output ${args.threadId}\`, or \`threads.output\` in the SDK ...]`;
}

function truncateChildThreadOutput(args: {
  limit: number;
  text: string;
  threadId: string;
}): string {
  const { limit, text, threadId } = args;
  if (text.length <= limit) {
    return text;
  }

  const longestMarkerLength = childThreadOutputTruncationMarker({
    omittedLength: text.length,
    threadId,
  }).length;
  const retained = sliceUtf16Head(
    text,
    Math.max(0, limit - longestMarkerLength),
  ).trimEnd();
  const marker = childThreadOutputTruncationMarker({
    omittedLength: text.length - retained.length,
    threadId,
  });
  return retained === "" ? marker.trimStart() : `${retained}${marker}`;
}

function formatChildThreadCompletionOutputExcerpt(args: {
  output: string | null;
  threadId: string;
}): string {
  const trimmedOutput = args.output?.trim();
  if (!trimmedOutput) {
    return "No final output was recorded.";
  }
  return truncateChildThreadOutput({
    limit: CHILD_THREAD_TERMINAL_OUTPUT_EXCERPT_CHAR_LIMIT,
    text: trimmedOutput,
    threadId: args.threadId,
  });
}

function formatChildThreadNeedsAttentionSummary(
  summary: string | null,
): string {
  const trimmedSummary = summary?.trim();
  if (!trimmedSummary) {
    return CHILD_THREAD_NEEDS_ATTENTION_FALLBACK_SUMMARY;
  }
  return trimmedSummary;
}

function formatChildThreadRunningWorkflowClause(count: number): string {
  if (count < 1) {
    return "";
  }
  return count === 1
    ? ", with 1 workflow still running"
    : `, with ${count} workflows still running`;
}

function buildSingleChildThreadTurnStatusSegments(
  args: FormatChildThreadTurnStatusLineArgs,
): ParentSystemInputSegment[] {
  const { line } = args;
  switch (line.item.turnStatus) {
    case "completed": {
      const workflowClause = formatChildThreadRunningWorkflowClause(
        line.item.activeWorkflowCount,
      );
      const workflowGuidance =
        workflowClause === ""
          ? ""
          : `\n\n${CHILD_THREAD_RUNNING_WORKFLOW_GUIDANCE}`;
      return [
        { kind: "mention", mention: line.mention },
        {
          kind: "text",
          text: ` completed${workflowClause}:\n\n${formatChildThreadCompletionOutputExcerpt({ output: line.item.terminalOutput, threadId: line.item.childThread.id })}${workflowGuidance}`,
        },
      ];
    }
    case "failed":
      return [
        { kind: "mention", mention: line.mention },
        {
          kind: "text",
          text: ` ${childThreadTurnStatusLabel(line.item)}.\n\n${CHILD_THREAD_INSPECTION_GUIDANCE}`,
        },
      ];
    case "interrupted":
      return [
        { kind: "mention", mention: line.mention },
        {
          kind: "text",
          text: ` ${childThreadTurnStatusLabel(line.item)}.\n\n${CHILD_THREAD_INSPECTION_GUIDANCE}`,
        },
      ];
    default: {
      const exhaustiveCheck: never = line.item.turnStatus;
      return exhaustiveCheck;
    }
  }
}

function buildChildThreadBatchStatusLineSegments(
  args: FormatChildThreadTurnStatusLineArgs,
): ParentSystemInputSegment[] {
  const { line } = args;
  const workflowClause = formatChildThreadRunningWorkflowClause(
    line.item.activeWorkflowCount,
  );
  return [
    { kind: "mention", mention: line.mention },
    {
      kind: "text",
      text: ` ${childThreadTurnStatusLabel(line.item)}${workflowClause}.`,
    },
  ];
}

function getChildThreadCompletionOutput(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): string | null {
  if (args.turnStatus !== "completed" || args.turnId === null) {
    return null;
  }
  return getTurnFinalOutput(deps.db, {
    threadId: args.childThread.id,
    turnId: args.turnId,
  });
}

function getChildThreadFailureReason(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): string | null {
  if (args.turnStatus !== "failed" || args.failureContext !== undefined) {
    return null;
  }
  const message = getLastThreadErrorMessage(
    deps.db,
    args.childThread.id,
  )?.trim();
  if (!message) {
    return null;
  }
  return message.length <= CHILD_THREAD_FAILURE_REASON_CHAR_LIMIT
    ? message
    : `${sliceUtf16Head(message, CHILD_THREAD_FAILURE_REASON_CHAR_LIMIT).trimEnd()}…`;
}

function getChildThreadActiveWorkflowCount(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): number {
  const [activity] = listActiveBackgroundTaskCountsByThreadIds(deps.db, {
    threadIds: [args.childThread.id],
  });
  return activity?.activeWorkflowCount ?? 0;
}

function buildChildThreadTurnStatusBatchSegments(
  args: RenderChildThreadTurnStatusBatchTextArgs,
): ParentSystemInputSegment[] {
  if (args.lines.length === 1 && args.lines[0]) {
    return buildSingleChildThreadTurnStatusSegments({
      line: args.lines[0],
    });
  }

  const segments: ParentSystemInputSegment[] = [];
  segments.push({ kind: "text", text: "Child thread updates:" });
  args.lines.forEach((line, index) => {
    segments.push({ kind: "text", text: index === 0 ? "\n\n- " : "\n- " });
    segments.push(...buildChildThreadBatchStatusLineSegments({ line }));
  });
  if (args.lines.some((line) => line.item.activeWorkflowCount > 0)) {
    segments.push({
      kind: "text",
      text: `\n\n${CHILD_THREAD_BATCH_RUNNING_WORKFLOW_GUIDANCE}`,
    });
  }
  return segments;
}

function buildChildThreadTurnStatusBatchLines(
  args: BuildChildThreadTurnStatusBatchInputArgs,
): ChildThreadTurnStatusBatchLine[] {
  return args.items.map((item) => ({
    item,
    mention: buildParentSystemThreadMention({
      thread: item.childThread,
    }),
  }));
}

function childThreadSubject(
  thread: ChildThreadNotificationSource,
): SystemMessageSubject {
  return {
    kind: "thread",
    threadId: thread.id,
    threadName: parentSystemThreadLabel(thread),
  };
}

function childThreadTurnStatusBatchTaxonomy(
  items: ChildThreadTurnNotificationBatchItem[],
): ParentSystemMessageTaxonomy {
  const outcomes: ChildThreadOutcome[] = items.map((item) => ({
    threadId: item.childThread.id,
    status: item.turnStatus,
    ...(item.interruption ? { interruption: item.interruption } : {}),
  }));
  const single = items.length === 1 ? items[0] : undefined;
  if (single) {
    return {
      systemMessageKind: childOutcomeSystemMessageKind(single.turnStatus),
      systemMessageSubject: {
        kind: "thread",
        threadId: single.childThread.id,
        threadName: parentSystemThreadLabel(single.childThread),
        outcomes,
      },
    };
  }
  return {
    systemMessageKind: "child-outcome-batch",
    systemMessageSubject: {
      kind: "thread-batch",
      count: items.length,
      outcomes,
    },
  };
}

export function buildChildThreadTurnStatusBatchInput(
  args: BuildChildThreadTurnStatusBatchInputArgs,
): PromptInput[] {
  const lines = buildChildThreadTurnStatusBatchLines(args);
  const renderedText = renderTemplate("systemMessageChildThreadOutcomeBatch", {
    updates: CHILD_THREAD_OUTCOME_BATCH_UPDATES_SLOT,
  });
  return buildParentSystemInputFromTemplateSlot({
    renderedText,
    slot: CHILD_THREAD_OUTCOME_BATCH_UPDATES_SLOT,
    segments: buildChildThreadTurnStatusBatchSegments({ lines }),
  });
}

export function buildChildThreadNeedsAttentionInput(
  args: BuildChildThreadNeedsAttentionInputArgs,
): PromptInput[] {
  const mention = buildParentSystemThreadMention({
    thread: args.childThread,
  });
  const renderedText = renderTemplate(
    "systemMessageChildThreadNeedsAttention",
    {
      blockerSummary: formatChildThreadNeedsAttentionSummary(
        args.blockerSummary,
      ),
      threadMention: CHILD_THREAD_MENTION_SLOT,
    },
  );
  return buildParentSystemInputFromTemplateSlot({
    renderedText,
    slot: CHILD_THREAD_MENTION_SLOT,
    segments: [{ kind: "mention", mention }],
  });
}

function childThreadTurnNotificationLogMessage(
  turnStatus: ThreadEventTurnStatus,
): string {
  switch (turnStatus) {
    case "completed":
      return "Failed to queue parent completed-thread notification";
    case "failed":
      return "Failed to queue parent failed-thread notification";
    case "interrupted":
      return "Failed to queue parent interrupted-thread notification";
    default: {
      const exhaustiveCheck: never = turnStatus;
      return exhaustiveCheck;
    }
  }
}

function mergeChildThreadTurnNotificationItem(
  items: readonly ChildThreadTurnNotificationBatchItem[],
  item: ChildThreadTurnNotificationBatchItem,
  options?: { incomingWins?: boolean },
): ChildThreadTurnNotificationBatchItem[] {
  const existingIndex = items.findIndex(
    (entry) =>
      entry.childThread.id === item.childThread.id &&
      entry.failureContext === item.failureContext,
  );
  if (existingIndex === -1) {
    return [...items, item];
  }
  const previous = items[existingIndex]!;
  let winner: ChildThreadTurnNotificationBatchItem;
  let loser: ChildThreadTurnNotificationBatchItem;
  if (options?.incomingWins === true) {
    const recordedAt = nextChildThreadNotificationRecordedAt(
      previous.recordedAt ?? 0,
    );
    winner = { ...item, recordedAt };
    loser = previous;
  } else {
    const previousIsNewer =
      previous.recordedAt !== undefined &&
      item.recordedAt !== undefined &&
      previous.recordedAt > item.recordedAt;
    winner = previousIsNewer ? previous : item;
    loser = previousIsNewer ? item : previous;
  }
  const merged =
    winner.turnStatus === "interrupted" &&
    !winner.interruption &&
    loser.turnStatus === "interrupted" &&
    loser.interruption
      ? { ...winner, interruption: loser.interruption }
      : winner;
  return items.map((entry, index) =>
    index === existingIndex ? merged : entry,
  );
}

export function mergeReturnedChildThreadTurnNotifications(args: {
  returnedStoredState: string;
  existingStoredState: string;
}): CoalescedNotice<ChildThreadTurnNotificationBatchItem[]> | null {
  try {
    const returnedParsed = childThreadTurnNotificationBatchSchema.safeParse(
      JSON.parse(args.returnedStoredState),
    );
    const existingParsed = childThreadTurnNotificationBatchSchema.safeParse(
      JSON.parse(args.existingStoredState),
    );
    if (!returnedParsed.success || !existingParsed.success) {
      return null;
    }
    const items = existingParsed.data.reduce(
      (acc, item) => mergeChildThreadTurnNotificationItem(acc, item),
      returnedParsed.data,
    );
    const taxonomy = childThreadTurnStatusBatchTaxonomy(items);
    return {
      input: buildChildThreadTurnStatusBatchInput({ items }),
      notice: {
        kind: taxonomy.systemMessageKind,
        subject: taxonomy.systemMessageSubject,
      },
      state: items,
    };
  } catch {
    return null;
  }
}

export function queueChildThreadTurnNotificationBatchItem(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): void {
  const parentThread = getThread(deps.db, args.parentThreadId);
  if (
    !parentThread ||
    parentThread.archivedAt !== null ||
    parentThread.deletedAt !== null
  ) {
    return;
  }
  const failureReason = getChildThreadFailureReason(deps, args);
  const item: ChildThreadTurnNotificationBatchItem = {
    activeWorkflowCount: getChildThreadActiveWorkflowCount(deps, args),
    childThread: args.childThread,
    terminalOutput: getChildThreadCompletionOutput(deps, args),
    turnStatus: args.turnStatus,
    ...(args.failureContext ? { failureContext: args.failureContext } : {}),
    ...(failureReason === null ? {} : { failureReason }),
    ...(args.interruption ? { interruption: args.interruption } : {}),
    recordedAt: nextChildThreadNotificationRecordedAt(),
  };
  const { resolvedExecution: execution } =
    resolveExistingThreadExecutionPlanSync(deps, {
      executionSource: "client/turn/requested",
      input: {},
      threadId: parentThread.id,
    });
  const row = postCoalescedSystemNotice<ChildThreadTurnNotificationBatchItem[]>(
    deps,
    {
      coalesceKey: CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY,
      execution,
      merge: (previous) => {
        const items = mergeChildThreadTurnNotificationItem(
          previous ?? [],
          item,
          { incomingWins: true },
        );
        const taxonomy = childThreadTurnStatusBatchTaxonomy(items);
        return {
          input: buildChildThreadTurnStatusBatchInput({ items }),
          notice: {
            kind: taxonomy.systemMessageKind,
            subject: taxonomy.systemMessageSubject,
          },
          state: items,
        };
      },
      parseState: (stored) =>
        childThreadTurnNotificationBatchSchema.parse(JSON.parse(stored)),
      threadId: parentThread.id,
      windowMs: CHILD_THREAD_TURN_NOTIFICATION_BATCH_DELAY_MS,
    },
  );
  if (row !== null && row.state === "scheduled" && row.sendAt !== null) {
    const { sendAt } = row;
    afterCommit(deps.db, () => requestQueuedMessageDispatchAt(deps, sendAt));
  }
}

export async function queueChildThreadTurnNotificationBestEffort(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadTurnNotificationArgs,
): Promise<void> {
  try {
    queueChildThreadTurnNotificationBatchItem(deps, args);
  } catch (error) {
    deps.logger.error(
      {
        childThreadId: args.childThread.id,
        parentThreadId: args.parentThreadId,
        turnStatus: args.turnStatus,
        err: error,
      },
      childThreadTurnNotificationLogMessage(args.turnStatus),
    );
  }
}

export async function queueChildThreadNeedsAttentionNotificationBestEffort(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueChildThreadNeedsAttentionNotificationArgs,
): Promise<void> {
  try {
    await queueParentSystemMessage(deps, {
      input: buildChildThreadNeedsAttentionInput({
        blockerSummary: args.blockerSummary,
        childThread: args.childThread,
      }),
      parentThreadId: args.parentThreadId,
      systemMessageKind: systemMessageKindForTemplate(
        "systemMessageChildThreadNeedsAttention",
      ),
      systemMessageSubject: childThreadSubject(args.childThread),
    });
  } catch (error) {
    deps.logger.error(
      {
        childThreadId: args.childThread.id,
        parentThreadId: args.parentThreadId,
        err: error,
      },
      "Failed to queue parent needs-attention notification",
    );
  }
}
