import {
  childThreadOutcomeSchema,
  threadEventTurnStatusSchema,
  type ChildThreadOutcome,
  type PromptInput,
  type QueuedMessageSystemNotice,
  type SystemMessageKind,
  type ThreadEventTurnStatus,
} from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import { sliceUtf16Head } from "@bb/text-utils";
import type { Client } from "@get-bb/plugin";
import type { MessageQueue } from "@get-bb/plugin/bb-only";
import { z } from "zod";
import type { QueueContext } from "../queue/context.js";
import { postNotice } from "../queue/notices.js";
import {
  buildParentSystemInputFromTemplateSlot,
  buildParentSystemThreadMention,
  parentSystemThreadLabel,
  type ParentSystemInputSegment,
  type ParentSystemRenderedMention,
  type ParentSystemThreadMentionSource,
} from "./words.js";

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

const CHILD_THREAD_TURN_NOTIFICATION_BATCH_DELAY_MS = 2_000;
const CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY = "child-outcomes";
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

function childOutcomeSystemMessageKind(
  turnStatus: ThreadEventTurnStatus,
): SystemMessageKind {
  switch (turnStatus) {
    case "completed":
      return "child-completed";
    case "failed":
      return "child-failed";
    case "interrupted":
      return "child-interrupted";
    default: {
      const exhaustiveCheck: never = turnStatus;
      return exhaustiveCheck;
    }
  }
}

function childThreadTurnStatusBatchNotice(
  items: ChildThreadTurnNotificationBatchItem[],
): QueuedMessageSystemNotice {
  const outcomes: ChildThreadOutcome[] = items.map((item) => ({
    threadId: item.childThread.id,
    status: item.turnStatus,
    ...(item.interruption ? { interruption: item.interruption } : {}),
  }));
  const single = items.length === 1 ? items[0] : undefined;
  if (single) {
    return {
      kind: childOutcomeSystemMessageKind(single.turnStatus),
      subject: {
        kind: "thread",
        threadId: single.childThread.id,
        threadName: parentSystemThreadLabel(single.childThread),
        outcomes,
      },
    };
  }
  return {
    kind: "child-outcome-batch",
    subject: {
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

function mergeChildThreadTurnNotificationItem(
  items: readonly ChildThreadTurnNotificationBatchItem[],
  item: ChildThreadTurnNotificationBatchItem,
): ChildThreadTurnNotificationBatchItem[] {
  const existingIndex = items.findIndex(
    (entry) =>
      entry.childThread.id === item.childThread.id &&
      entry.failureContext === item.failureContext,
  );
  if (existingIndex === -1) {
    return [...items, item];
  }
  const previous = items[existingIndex];
  const merged =
    item.turnStatus === "interrupted" &&
    !item.interruption &&
    previous?.turnStatus === "interrupted" &&
    previous.interruption
      ? { ...item, interruption: previous.interruption }
      : item;
  return items.map((entry, index) =>
    index === existingIndex ? merged : entry,
  );
}

type ChildEnded = Parameters<Client<typeof MessageQueue>["childEnded"]>[0];
type ChildBlocked = Parameters<Client<typeof MessageQueue>["childBlocked"]>[0];

export function tellChildEnded(
  ctx: QueueContext,
  { parentThreadId, execution, ending }: ChildEnded,
): void {
  const { failureReason, ...rest } = ending;
  const reason = failureReason?.trim();
  const item: ChildThreadTurnNotificationBatchItem = {
    ...rest,
    ...(reason ? { failureReason: shortFailureReason(reason) } : {}),
  };
  postNotice<ChildThreadTurnNotificationBatchItem[]>(ctx, {
    threadId: parentThreadId,
    key: CHILD_THREAD_TURN_NOTIFICATION_COALESCE_KEY,
    windowMs: CHILD_THREAD_TURN_NOTIFICATION_BATCH_DELAY_MS,
    execution,
    parse: (stored) => childThreadTurnNotificationBatchSchema.parse(stored),
    merge(earlier) {
      const items = mergeChildThreadTurnNotificationItem(earlier ?? [], item);
      return {
        content: buildChildThreadTurnStatusBatchInput({ items }),
        notice: childThreadTurnStatusBatchNotice(items),
        state: items,
      };
    },
  });
}

function shortFailureReason(message: string): string {
  return message.length <= CHILD_THREAD_FAILURE_REASON_CHAR_LIMIT
    ? message
    : `${sliceUtf16Head(message, CHILD_THREAD_FAILURE_REASON_CHAR_LIMIT).trimEnd()}…`;
}

export const describeBlockedChild = ({
  childThread,
  summary,
}: ChildBlocked) => ({
  content: buildChildThreadNeedsAttentionInput({
    blockerSummary: summary,
    childThread,
  }),
  notice: {
    kind: "child-needs-attention" as const,
    subject: {
      kind: "thread" as const,
      threadId: childThread.id,
      threadName: parentSystemThreadLabel(childThread),
    },
  },
});
