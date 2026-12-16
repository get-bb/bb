import { defineService, local } from "./contract.js";
import type { ThreadDetail, ThreadStatus } from "./thread-directory.js";
import type { QueuedMessage } from "./queue.js";
import type { PromptInput } from "./history.js";

export type EventType =
  | "client/thread/start"
  | "client/turn/requested"
  | "client/turn/rejected"
  | "client/turn/start"
  | "system/error"
  | "system/manager/user_message"
  | "system/thread/interrupted"
  | "system/operation"
  | "system/interaction/lifecycle"
  | "system/permissionGrant/lifecycle"
  | "system/userQuestion/lifecycle"
  | "system/thread-provisioning"
  | "system/provider-turn-watchdog"
  | "thread/started"
  | "thread/identity"
  | "turn/started"
  | "turn/completed"
  | "turn/input/accepted"
  | "thread/name/updated"
  | "thread/compacted"
  | "thread/context/cleared"
  | "thread/goal/updated"
  | "thread/goal/cleared"
  | "item/started"
  | "item/completed"
  | "item/agentMessage/delta"
  | "item/commandExecution/outputDelta"
  | "item/fileChange/outputDelta"
  | "item/reasoning/summaryTextDelta"
  | "item/reasoning/textDelta"
  | "item/plan/delta"
  | "item/mcpToolCall/progress"
  | "item/toolCall/progress"
  | "item/backgroundTask/progress"
  | "item/backgroundTask/completed"
  | "item/delegation/progress"
  | "item/delegation/completed"
  | "thread/tokenUsage/updated"
  | "thread/contextWindowUsage/updated"
  | "turn/plan/updated"
  | "turn/mainRun/updated"
  | "turn/diff/updated"
  | "provider/error"
  | "provider/rateLimits/updated"
  | "provider.env-resolved"
  | "thread/extensionState/updated"
  | "provider/warning"
  | "provider/modelFallback"
  | "provider/unhandled";
export interface EventRow {
  id: string;
  threadId: string;
  seq: number;
  createdAt: number;
  scope: { kind: "thread" } | { kind: "turn"; turnId: string };
  type: EventType;
  data: Record<string, unknown>;
}
type Events = {
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
  order?: "asc" | "desc";
  types?: readonly [EventType, ...EventType[]];
};
type EventFilter = { type: EventType; afterSeq?: number; waitMs: number };
type Until = { timeoutMs?: number } & (
  | { event: EventType; status?: never }
  | { status?: ThreadStatus; event?: never }
);
export type Match = { matched: true; threadId: string } & (
  | { target: { kind: "status"; status: ThreadStatus }; thread: ThreadDetail }
  | { target: { kind: "event"; eventType: string }; event: EventRow }
);
export const ThreadEvents = defineService("threads/events", {
  list: local<
    (
      threadId: string,
      input?: Events,
      signal?: AbortSignal,
    ) => Promise<EventRow[]>
  >(),
  next: local<
    (
      threadId: string,
      input: EventFilter,
      signal?: AbortSignal,
    ) => Promise<EventRow | null>
  >(),
  wait: local<
    (threadId: string, input?: Until, signal?: AbortSignal) => Promise<Match>
  >(),
});
type UsageEntry = { id: string; label: string; tokens: number };
interface Snapshot {
  capturedAt: string;
  providerSessionId: string;
  providerTurnId: string | null;
  model: string;
  usedTokens: number;
  contextWindowTokens: number;
  autoCompactAtTokens: number | null;
  estimated: boolean;
  categories: (UsageEntry & {
    kind: "used" | "free" | "reserved" | "deferred";
    entries: UsageEntry[];
  })[];
}
export interface ContextUsage {
  usedTokens: number;
  modelContextWindow: number;
  estimated: boolean;
  snapshot?: Snapshot;
  cost?: { currency: string; amount: number };
  compactionOfferAt?: string;
}
type Role = "user" | "assistant";
export interface OutlineItem {
  id: string;
  messageSeq: number;
  role: Role;
  preview: string;
  attachmentSummary: { imageCount: number; fileCount: number } | null;
}
export const ThreadSummary = defineService("threads/summary", {
  context:
    local<
      (
        threadId: string,
        signal?: AbortSignal,
      ) => Promise<{ usage: ContextUsage | null }>
    >(),
  outline:
    local<
      (
        threadId: string,
        input?: { role?: Role },
        signal?: AbortSignal,
      ) => Promise<{ items: OutlineItem[]; maxSeq: number }>
    >(),
});

type Notice = NonNullable<QueuedMessage["systemNotice"]>;
export interface RowAnchor {
  id: string;
  threadId: string;
  turnId: string | null;
  sourceSeqStart: number;
  sourceSeqEnd: number;
  startedAt: number;
  createdAt: number;
}
export type ConversationRow = RowAnchor & {
  kind: "conversation";
  messageSeq: number;
  text: string;
  attachments: {
    webImages: number;
    localImages: number;
    localFiles: number;
    imageUrls: string[];
    localImagePaths: string[];
    localFilePaths: string[];
    localFileDetails: {
      path: string;
      name: string;
      sizeBytes: number | null;
    }[];
  } | null;
} & (
    | { role: "assistant"; turnRequest: null }
    | {
        role: "user";
        initiator: QueuedMessage["initiator"];
        senderThreadId: string | null;
        systemMessageKind: Notice["kind"];
        systemMessageSubject: Notice["subject"];
        turnRequest: {
          isGrouped: boolean;
          kind: "message" | "steer";
          status: "pending" | "accepted" | "rejected";
        };
        mentions: Extract<PromptInput, { type: "text" }>["mentions"];
      }
  );
export interface Neighborhood {
  message: ConversationRow;
  before: ConversationRow[];
  after: ConversationRow[];
}
export const ThreadMessages = defineService("threads/messages", {
  message:
    local<
      (
        threadId: string,
        seq: number,
        input?: { before?: number; after?: number },
        signal?: AbortSignal,
      ) => Promise<Neighborhood>
    >(),
});
