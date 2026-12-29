import { getStoredTurnRequestEventById, getThread } from "@bb/db";
import type { PromptInput } from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import { sliceUtf16Head } from "@bb/text-utils";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import {
  buildParentSystemInputFromTemplateSlot,
  buildParentSystemThreadMention,
  parentSystemThreadLabel,
  queueParentSystemMessage,
} from "./parent-system-messages.js";
import { systemMessageKindForTemplate } from "./system-message-kind.js";
import { parseStoredTurnRequestEvent } from "./thread-events.js";
import { agentThreadMessagePrefix } from "./thread-send.js";

const THREAD_MENTION_SLOT = "__BB_REJECTED_MESSAGE_THREAD_MENTION__";
const MESSAGE_EXCERPT_CHARS = 200;

export async function tellSenderMessageWasRejected(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: {
    alreadyToldThreadId: string | null;
    reason: string;
    requestId: string;
    threadId: string;
  },
): Promise<void> {
  const thread = getThread(deps.db, args.threadId);
  const row = getStoredTurnRequestEventById(deps.db, {
    requestId: args.requestId,
    threadId: args.threadId,
  });
  if (thread === null || row === null) return;
  const request = parseStoredTurnRequestEvent(row);
  if (
    request.initiator !== "agent" ||
    request.senderThreadId === null ||
    request.senderThreadId === args.alreadyToldThreadId
  ) {
    return;
  }
  await queueParentSystemMessage(deps, {
    input: buildParentSystemInputFromTemplateSlot({
      renderedText: renderTemplate("systemMessageSentMessageRejected", {
        messageExcerpt: messageExcerpt(
          request.input,
          agentThreadMessagePrefix(request.senderThreadId),
        ),
        reason: args.reason,
        threadMention: THREAD_MENTION_SLOT,
      }),
      segments: [
        {
          kind: "mention",
          mention: buildParentSystemThreadMention({ thread }),
        },
      ],
      slot: THREAD_MENTION_SLOT,
    }),
    parentThreadId: request.senderThreadId,
    systemMessageKind: systemMessageKindForTemplate(
      "systemMessageSentMessageRejected",
    ),
    systemMessageSubject: {
      kind: "thread",
      threadId: thread.id,
      threadName: parentSystemThreadLabel(thread),
    },
  });
}

function messageExcerpt(
  input: readonly PromptInput[],
  senderPrefix: string,
): string {
  const line = input
    .flatMap((block) =>
      block.type === "text" && block.visibility !== "agent-only"
        ? [block.text.replace(senderPrefix, "")]
        : [],
    )
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length > MESSAGE_EXCERPT_CHARS
    ? `${sliceUtf16Head(line, MESSAGE_EXCERPT_CHARS)}…`
    : line;
}
