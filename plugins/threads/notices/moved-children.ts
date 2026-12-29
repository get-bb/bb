import type { PromptInput, QueuedMessageSystemNotice } from "@bb/domain";
import { renderTemplate } from "@bb/templates";
import type { Client } from "@get-bb/plugin";
import type { MessageQueue, QueuedExecution } from "@get-bb/plugin/bb-only";
import { z } from "zod";
import type { QueueContext } from "../queue/context.js";
import { postNotice } from "../queue/notices.js";
import {
  buildParentSystemInputFromTemplateSlot,
  buildParentSystemThreadMention,
  parentSystemThreadLabel,
  type ParentSystemInputSegment,
} from "./words.js";

const threadOwnershipNoticeChildSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string().nullable(),
});
const threadOwnershipNoticeEntrySchema = z.discriminatedUnion("change", [
  z.object({
    change: z.literal("assigned"),
    childThread: threadOwnershipNoticeChildSchema,
    previousParentThreadId: z.string().nullable(),
  }),
  z.object({
    change: z.literal("removed"),
    childThread: threadOwnershipNoticeChildSchema,
  }),
]);
const threadOwnershipNoticeStateSchema = z.array(
  threadOwnershipNoticeEntrySchema,
);
type ThreadOwnershipNoticeEntry = z.infer<
  typeof threadOwnershipNoticeEntrySchema
>;
type ThreadOwnershipNoticeChild = z.infer<
  typeof threadOwnershipNoticeChildSchema
>;
type ThreadOwnershipChange = ThreadOwnershipNoticeEntry["change"];

type ThreadOwnershipTemplateId =
  | "systemMessageThreadOwnershipAssigned"
  | "systemMessageThreadOwnershipRemoved";

const THREAD_OWNERSHIP_NOTICE_WINDOW_MS = 2_000;
const THREAD_OWNERSHIP_NOTICE_COALESCE_KEY = "thread-ownership";
const THREAD_OWNERSHIP_MENTION_SLOT = "__BB_THREAD_OWNERSHIP_MENTION__";
const THREAD_OWNERSHIP_BATCH_UPDATES_SLOT =
  "__BB_THREAD_OWNERSHIP_BATCH_UPDATES__";
const THREAD_OWNERSHIP_BATCH_HEADINGS: ReadonlyArray<{
  change: ThreadOwnershipChange;
  heading: string;
}> = [
  {
    change: "assigned",
    heading: "These threads are now children of this thread:",
  },
  {
    change: "removed",
    heading: "These threads are no longer children of this thread:",
  },
];

function ownershipTemplateId(
  change: ThreadOwnershipChange,
): ThreadOwnershipTemplateId {
  return change === "assigned"
    ? "systemMessageThreadOwnershipAssigned"
    : "systemMessageThreadOwnershipRemoved";
}

function buildThreadOwnershipSystemInput(
  templateId: ThreadOwnershipTemplateId,
  thread: ThreadOwnershipNoticeChild,
): PromptInput[] {
  const mention = buildParentSystemThreadMention({ thread });
  const renderedText = renderTemplate(templateId, {
    threadMention: THREAD_OWNERSHIP_MENTION_SLOT,
  });
  return buildParentSystemInputFromTemplateSlot({
    renderedText,
    slot: THREAD_OWNERSHIP_MENTION_SLOT,
    segments: [{ kind: "mention", mention }],
  });
}

function buildThreadOwnershipBatchInput(
  entries: readonly ThreadOwnershipNoticeEntry[],
): PromptInput[] {
  const segments: ParentSystemInputSegment[] = [];
  for (const { change, heading } of THREAD_OWNERSHIP_BATCH_HEADINGS) {
    const group = entries.filter((entry) => entry.change === change);
    if (group.length === 0) continue;
    segments.push({
      kind: "text",
      text: `${segments.length === 0 ? "" : "\n\n"}${heading}\n`,
    });
    for (const entry of group) {
      segments.push({ kind: "text", text: "\n- " });
      segments.push({
        kind: "mention",
        mention: buildParentSystemThreadMention({ thread: entry.childThread }),
      });
    }
  }
  return buildParentSystemInputFromTemplateSlot({
    renderedText: renderTemplate("systemMessageThreadOwnershipBatch", {
      updates: THREAD_OWNERSHIP_BATCH_UPDATES_SLOT,
    }),
    slot: THREAD_OWNERSHIP_BATCH_UPDATES_SLOT,
    segments,
  });
}

interface ThreadOwnershipNotice {
  content: PromptInput[];
  notice: QueuedMessageSystemNotice;
  state: ThreadOwnershipNoticeEntry[];
}

function buildThreadOwnershipNotice(
  entries: ThreadOwnershipNoticeEntry[],
): ThreadOwnershipNotice | null {
  const [single, ...rest] = entries;
  if (!single) return null;
  if (rest.length === 0) {
    const templateId = ownershipTemplateId(single.change);
    return {
      content: buildThreadOwnershipSystemInput(templateId, single.childThread),
      notice: {
        kind:
          single.change === "assigned"
            ? "ownership-assigned"
            : "ownership-removed",
        subject: {
          kind: "thread",
          threadId: single.childThread.id,
          threadName: parentSystemThreadLabel(single.childThread),
        },
      },
      state: entries,
    };
  }
  return {
    content: buildThreadOwnershipBatchInput(entries),
    notice: {
      kind: "ownership-batch",
      subject: { kind: "thread-batch", count: entries.length },
    },
    state: entries,
  };
}

function withoutChild(
  entries: readonly ThreadOwnershipNoticeEntry[],
  childThreadId: string,
): ThreadOwnershipNoticeEntry[] {
  return entries.filter((entry) => entry.childThread.id !== childThreadId);
}

function findChildEntry(
  entries: readonly ThreadOwnershipNoticeEntry[],
  childThreadId: string,
): ThreadOwnershipNoticeEntry | undefined {
  return entries.find((entry) => entry.childThread.id === childThreadId);
}

type ChildMoved = Parameters<Client<typeof MessageQueue>["childMoved"]>[0];

function tellParent(
  ctx: QueueContext,
  { threadId, execution }: { threadId: string; execution: QueuedExecution },
  update: (
    entries: readonly ThreadOwnershipNoticeEntry[],
  ) => ThreadOwnershipNoticeEntry[],
): void {
  postNotice<ThreadOwnershipNoticeEntry[]>(ctx, {
    threadId,
    key: THREAD_OWNERSHIP_NOTICE_COALESCE_KEY,
    windowMs: THREAD_OWNERSHIP_NOTICE_WINDOW_MS,
    execution,
    parse: (stored) => threadOwnershipNoticeStateSchema.parse(stored),
    merge: (earlier) => buildThreadOwnershipNotice(update(earlier ?? [])),
  });
}

export function tellChildMoved(
  ctx: QueueContext,
  {
    childThread,
    previousParentThreadId,
    from,
    to,
    notifiesRemoval,
  }: ChildMoved,
): void {
  const childThreadId = childThread.id;
  let baselineParentThreadId = previousParentThreadId;
  if (from !== null)
    tellParent(ctx, from, (entries) => {
      const pending = findChildEntry(entries, childThreadId);
      if (pending?.change === "assigned") {
        baselineParentThreadId = pending.previousParentThreadId;
        return withoutChild(entries, childThreadId);
      }
      if (!notifiesRemoval) return [...entries];
      return [
        ...withoutChild(entries, childThreadId),
        { change: "removed", childThread },
      ];
    });
  if (to !== null)
    tellParent(ctx, to, (entries) => {
      const pending = findChildEntry(entries, childThreadId);
      if (pending?.change === "removed")
        return withoutChild(entries, childThreadId);
      if (to.threadId === baselineParentThreadId && !notifiesRemoval)
        return [...entries];
      return [
        ...withoutChild(entries, childThreadId),
        {
          change: "assigned",
          childThread,
          previousParentThreadId: baselineParentThreadId,
        },
      ];
    });
}
