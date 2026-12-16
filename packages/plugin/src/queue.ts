import { defineService, local } from "./contract.js";
import type { PromptInput } from "./history.js";

export type QueueWait =
  | {
      kind:
        | "time"
        | "thread-busy"
        | "stopping"
        | "turn-starting"
        | "provisioning"
        | "interaction"
        | "app-update"
        | "superseded";
    }
  | { kind: "host-offline"; hostName: string }
  | { kind: "plugin"; pluginId: string; reason: string };
type ChildOutcome = {
  threadId: string;
  status: "completed" | "failed" | "interrupted";
  interruption?: {
    reason:
      | "manual-stop"
      | "host-daemon-restarted"
      | "host-removed"
      | "provider-turn-idle"
      | "server-restarted";
    cause?: "host-connection-lost";
  };
};
type Subject =
  | {
      kind: "thread";
      threadId: string;
      threadName: string;
      outcomes?: ChildOutcome[];
    }
  | { kind: "thread-batch"; count: number; outcomes?: ChildOutcome[] }
  | { kind: "tool-call"; toolName: string; suppress: boolean }
  | { kind: "directory"; path: string };
export interface TurnExecution {
  model: string;
  reasoningLevel: string;
  permissionMode: "accept-edits" | "auto" | "full";
  serviceTier: string;
}
export interface QueuedMessage extends TurnExecution {
  id: string;
  threadId: string;
  content: PromptInput[];
  initiator: "user" | "agent" | "system";
  origin: "app" | "cli" | "sdk" | "plugin" | null;
  originPluginId: string | null;
  senderThreadId: string | null;
  groupWithNext: boolean;
  sendAt: number | null;
  state:
    | "queued"
    | "scheduled"
    | "waiting"
    | "failed_retrying"
    | "failed_exhausted"
    | "claimed";
  waitingOn: QueueWait | null;
  failureReason: string | null;
  payload:
    | { kind: "inline" }
    | {
        kind: "retry";
        retryOfTurnRequestId: string;
        attempt: number;
        reason: string;
      };
  systemNotice: {
    kind:
      | "ownership-assigned"
      | "ownership-removed"
      | "ownership-batch"
      | "child-needs-attention"
      | "child-completed"
      | "child-failed"
      | "child-interrupted"
      | "child-outcome-batch"
      | "tool-result-delivered"
      | "environment-directory-updated"
      | "unlabeled";
    subject: Subject | null;
  } | null;
  editable: boolean;
  createdAt: number;
  updatedAt: number;
}
type Parts = (
  | Exclude<PromptInput, { type: "text" }>
  | (Omit<Extract<PromptInput, { type: "text" }>, "mentions"> &
      Partial<Pick<Extract<PromptInput, { type: "text" }>, "mentions">>)
)[];
export type TurnInput = Partial<TurnExecution> & {
  input: Parts;
  senderThreadId?: string;
  executionInputSources?: Partial<
    Record<keyof TurnExecution, "explicit" | "client-preference">
  >;
};
type Update = Partial<TurnExecution> & {
  expectedUpdatedAt: number;
  input?: Parts;
  sendAt?: number | null;
};
type Position = {
  previousQueuedMessageId: string | null;
  nextQueuedMessageId: string | null;
  groupBoundaryQueuedMessageId?: string;
};
type Boundary = {
  expectedGroupedPrefixQueuedMessageIds: string[];
  groupBoundaryQueuedMessageId: string;
};
type Receipt =
  | { ok: true; delivery: "sent" }
  | { ok: true; delivery: "queued"; queuedMessage: QueuedMessage };
type Target<T> = (threadId: string, queuedMessageId: string) => Promise<T>;
type Operation = { ok: true; progress: "complete" | "in-progress" };

export const WorkspaceQueue = defineService("threads/queue", {
  list: local<
    (
      filter?: { threadId?: string; waitHolder?: `plugin:${string}` },
      signal?: AbortSignal,
    ) => Promise<QueuedMessage[]>
  >(),
});

export const QueuedMessages = defineService("threads/queued-messages", {
  list: local<
    (threadId: string, signal?: AbortSignal) => Promise<QueuedMessage[]>
  >(),
  create:
    local<(threadId: string, input: TurnInput) => Promise<QueuedMessage>>(),
  update:
    local<
      (
        threadId: string,
        queuedMessageId: string,
        input: Update,
      ) => Promise<QueuedMessage>
    >(),
  holdForEdit: local<Target<{ leaseMs: number }>>(),
  releaseEditHold: local<Target<Operation>>(),
  reorder:
    local<
      (
        threadId: string,
        queuedMessageId: string,
        input: Position,
      ) => Promise<QueuedMessage[]>
    >(),
  setGroupBoundary:
    local<(threadId: string, input: Boundary) => Promise<QueuedMessage[]>>(),
  send: local<
    (
      threadId: string,
      queuedMessageId: string,
      mode: "auto" | "steer",
    ) => Promise<Receipt>
  >(),
  delete: local<Target<Operation>>(),
});
