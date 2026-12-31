import { formatPendingInteractionSubjectDetailLines } from "@bb/core-ui";
import {
  isApprovalPendingInteractionPayload,
  isPluginExtensionInteractionRequestPayload,
  isPluginPendingInteraction,
  isUserQuestionPendingInteractionPayload,
  parseExtensionKind,
  type PendingInteraction,
  type ProviderPendingInteraction,
  type Thread,
} from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import { sliceUtf16Head } from "@bb/text-utils";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { deferAfterResponse } from "../lib/response-deferral.js";
import { queueChildThreadNeedsAttentionNotificationBestEffort } from "../threads/child-thread-notifications.js";
import {
  buildParentSystemInputFromTemplateSlot,
  buildParentSystemThreadMention,
  parentSystemThreadLabel,
  queueParentSystemMessage,
} from "../threads/parent-system-messages.js";
import { systemMessageKindForTemplate } from "../threads/system-message-kind.js";
import { isParentNotifiableChildThread } from "../threads/thread-parent.js";

const CHILD_THREAD_MENTION_SLOT = "__BB_CHILD_THREAD_MENTION__";
const CHILD_THREAD_BLOCKER_SUMMARY_MAX_LINES = 4;
const CHILD_THREAD_BLOCKER_SUMMARY_MAX_CHARS = 700;
const CHILD_THREAD_BLOCKER_SUMMARY_TRUNCATION_MARKER =
  "\n[... summary truncated ...]";

function pendingInteractionBlockerLabel(
  interaction: ProviderPendingInteraction,
): string {
  if (isUserQuestionPendingInteractionPayload(interaction.payload)) {
    return "user question";
  }
  if (isPluginExtensionInteractionRequestPayload(interaction.payload)) {
    return `${parseExtensionKind(interaction.payload.kind).pluginId} request`;
  }
  switch (interaction.payload.subject.kind) {
    case "command":
      return "command approval";
    case "file_change":
      return "file-change approval";
    case "permission_grant":
      return "permission grant";
    case "plan":
      return "plan review";
    case "tool_use":
      return "tool-use approval";
    default: {
      const exhaustiveCheck: never = interaction.payload.subject;
      return exhaustiveCheck;
    }
  }
}

function truncateChildThreadBlockerSummary(summary: string): string {
  if (summary.length <= CHILD_THREAD_BLOCKER_SUMMARY_MAX_CHARS) {
    return summary;
  }
  const retainedLength = Math.max(
    0,
    CHILD_THREAD_BLOCKER_SUMMARY_MAX_CHARS -
      CHILD_THREAD_BLOCKER_SUMMARY_TRUNCATION_MARKER.length,
  );
  return `${sliceUtf16Head(summary, retainedLength).trimEnd()}${CHILD_THREAD_BLOCKER_SUMMARY_TRUNCATION_MARKER}`;
}

function pluginFormTitleLines(interaction: PendingInteraction): string[] {
  const { payload } = interaction;
  return isApprovalPendingInteractionPayload(payload) ||
    isUserQuestionPendingInteractionPayload(payload)
    ? []
    : [payload.title];
}

export function buildChildThreadBlockerSummary(
  interaction: PendingInteraction,
): string | null {
  if (isPluginPendingInteraction(interaction)) {
    return truncateChildThreadBlockerSummary(
      `Pending plugin request: ${interaction.payload.title}\nInteraction: ${interaction.id}`,
    );
  }
  const detailLines = formatPendingInteractionSubjectDetailLines(interaction);
  const details = (
    detailLines.length > 0 ? detailLines : pluginFormTitleLines(interaction)
  )
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (details.length === 0) {
    return null;
  }
  const summary = [
    `Blocked on ${pendingInteractionBlockerLabel(interaction)}:`,
    ...details.slice(0, CHILD_THREAD_BLOCKER_SUMMARY_MAX_LINES),
  ].join("\n");
  const { payload } = interaction;
  const hasFileDetails =
    isApprovalPendingInteractionPayload(payload) &&
    (payload.subject.kind === "file_change" ||
      payload.subject.kind === "permission_grant" ||
      (payload.subject.kind === "command" &&
        payload.subject.sessionGrant?.fileSystem));
  return truncateChildThreadBlockerSummary(
    hasFileDetails && details.length > CHILD_THREAD_BLOCKER_SUMMARY_MAX_LINES
      ? summary + CHILD_THREAD_BLOCKER_SUMMARY_TRUNCATION_MARKER
      : summary,
  );
}

export function requestPendingInteractionParentNotice(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
  interaction: PendingInteraction,
): void {
  if (!isParentNotifiableChildThread(thread, "needs-attention")) {
    return;
  }
  const parentThreadId = thread.parentThreadId;
  deferAfterResponse({
    config: deps.config,
    context: {
      childThreadId: thread.id,
      interactionId: interaction.id,
      parentThreadId,
    },
    logger: deps.logger,
    name: "Child thread needs-attention notification",
    work: async () => {
      const blockerSummary = buildChildThreadBlockerSummary(interaction);
      if (!blockerSummary?.includes(CHILD_THREAD_MENTION_SLOT)) {
        return queueChildThreadNeedsAttentionNotificationBestEffort(deps, {
          blockerSummary,
          childThread: thread,
          parentThreadId,
        });
      }
      let slot = CHILD_THREAD_MENTION_SLOT;
      while (blockerSummary.includes(slot)) {
        slot += "_";
      }
      const template = "systemMessageChildThreadNeedsAttention";
      const mention = buildParentSystemThreadMention({ thread });
      await queueParentSystemMessage(deps, {
        input: buildParentSystemInputFromTemplateSlot({
          renderedText: renderTemplate(template, {
            blockerSummary,
            threadMention: slot,
          }),
          slot,
          segments: [{ kind: "mention", mention }],
        }),
        parentThreadId,
        systemMessageKind: systemMessageKindForTemplate(template),
        systemMessageSubject: {
          kind: "thread",
          threadId: thread.id,
          threadName: parentSystemThreadLabel(thread),
        },
      });
    },
  });
}
