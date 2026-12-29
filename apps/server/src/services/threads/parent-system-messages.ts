import { getThread } from "@bb/db";
import type {
  PromptInput,
  PromptMentionResource,
  PromptTextMention,
  SystemMessageKind,
  Thread,
  ThreadQueuedMessage,
  SystemMessageSubject,
} from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { buildExecutionOptions } from "./thread-commands.js";
import { queueOf, queueReady } from "./message-queue.js";
import { runQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { sendNoticeWithoutQueue } from "./unqueued-notice.js";

export interface ParentSystemMessageTaxonomy {
  systemMessageKind: SystemMessageKind;
  systemMessageSubject: SystemMessageSubject | null;
}

interface QueueParentSystemMessageArgs extends ParentSystemMessageTaxonomy {
  input: PromptInput[];
  parentThreadId: string;
}

export interface ParentSystemRenderedMention {
  resource: PromptMentionResource;
  serializedText: string;
}

export interface ParentSystemThreadMentionSource {
  id: string;
  projectId: string;
  title: string | null;
}

interface ParentSystemTextSegment {
  kind: "text";
  text: string;
}

interface ParentSystemMentionSegment {
  kind: "mention";
  mention: ParentSystemRenderedMention;
}

export type ParentSystemInputSegment =
  | ParentSystemTextSegment
  | ParentSystemMentionSegment;

interface BuildParentSystemInputFromSegmentsArgs {
  segments: readonly ParentSystemInputSegment[];
}

interface BuildParentSystemInputFromTemplateSlotArgs {
  renderedText: string;
  segments: readonly ParentSystemInputSegment[];
  slot: string;
}

interface BuildParentSystemThreadMentionArgs {
  thread: ParentSystemThreadMentionSource;
}

interface RenderedParentSystemSlotParts {
  prefix: string;
  suffix: string;
}

function splitRenderedParentSystemSlot(
  args: BuildParentSystemInputFromTemplateSlotArgs,
): RenderedParentSystemSlotParts {
  const start = args.renderedText.indexOf(args.slot);
  if (start === -1) {
    throw new Error("Parent system template slot was not found in message");
  }
  const next = args.renderedText.indexOf(args.slot, start + args.slot.length);
  if (next !== -1) {
    throw new Error("Parent system template slot must be unique in message");
  }

  return {
    prefix: args.renderedText.slice(0, start),
    suffix: args.renderedText.slice(start + args.slot.length),
  };
}

function buildParentSystemInputFromSegments(
  args: BuildParentSystemInputFromSegmentsArgs,
): PromptInput[] {
  let text = "";
  const mentions: PromptTextMention[] = [];

  for (const segment of args.segments) {
    if (segment.kind === "text") {
      text += segment.text;
      continue;
    }

    if (segment.mention.serializedText.length === 0) {
      throw new Error("Parent system mention text must not be empty");
    }
    const start = text.length;
    text += segment.mention.serializedText;
    mentions.push({
      start,
      end: text.length,
      resource: segment.mention.resource,
    });
  }

  return [{ type: "text", text, mentions }];
}

export function buildParentSystemInputFromTemplateSlot(
  args: BuildParentSystemInputFromTemplateSlotArgs,
): PromptInput[] {
  const parts = splitRenderedParentSystemSlot(args);
  return buildParentSystemInputFromSegments({
    segments: [
      { kind: "text", text: parts.prefix },
      ...args.segments,
      { kind: "text", text: parts.suffix },
    ],
  });
}

export function parentSystemThreadLabel(thread: {
  id: string;
  title: string | null;
}): string {
  return thread.title?.trim() || thread.id;
}

export function buildParentSystemThreadMention(
  args: BuildParentSystemThreadMentionArgs,
): ParentSystemRenderedMention {
  return {
    serializedText: `@thread:${args.thread.id}`,
    resource: {
      kind: "thread",
      label: parentSystemThreadLabel(args.thread),
      projectId: args.thread.projectId,
      threadId: args.thread.id,
    },
  };
}

export async function queueParentSystemMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<boolean> {
  const message = await insertParentSystemMessage(deps, args);
  if (message === null) return false;
  if (message !== "sent") {
    await runQueuedMessageDispatch(deps, {
      kind: "message-ready",
      queuedMessageId: message.id,
      threadId: message.threadId,
    });
  }
  return true;
}

export async function queueParentSystemMessageWithoutDispatch(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<boolean> {
  return (await insertParentSystemMessage(deps, args)) !== null;
}

async function insertParentSystemMessage(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: QueueParentSystemMessageArgs,
): Promise<ThreadQueuedMessage | "sent" | null> {
  const threadId = args.parentThreadId;
  if (!isWritableParent(getThread(deps.db, threadId))) {
    return null;
  }
  const { model, reasoningLevel, permissionMode, serviceTier } =
    await buildExecutionOptions(deps, {}, { threadId });
  await queueReady(deps.db);
  const systemNotice = {
    kind: args.systemMessageKind,
    subject: args.systemMessageSubject,
  };
  const queue = queueOf(deps.db);
  if (queue === undefined) {
    const sent = await sendNoticeWithoutQueue(deps, {
      input: args.input,
      notice: systemNotice,
      threadId,
    });
    return sent ? "sent" : null;
  }
  return deps.db.transaction(
    (tx) =>
      isWritableParent(getThread(tx, threadId))
        ? queue.add({
            threadId,
            content: args.input,
            senderThreadId: null,
            senderUserId: null,
            execution: { model, reasoningLevel, permissionMode, serviceTier },
            waitingOn: null,
            sendAt: null,
            payload: { kind: "inline" },
            systemNotice,
            deliveryMode: "steer-if-supported",
          })
        : null,
    { behavior: "immediate" },
  );
}

function isWritableParent(thread: Thread | null): thread is Thread {
  return (
    thread !== null && thread.archivedAt === null && thread.deletedAt === null
  );
}
