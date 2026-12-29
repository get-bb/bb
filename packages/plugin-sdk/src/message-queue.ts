import type {
  CallerExecutionInputSource,
  ChildThreadOutcome,
  PermissionMode,
  PromptInput,
  QueuedMessageDeliveryMode,
  QueuedMessagePayload,
  QueuedMessageSystemNotice,
  QueuedMessageWaitHolder,
  QueuedMessageWaitingOn,
  QueuedMessageWaitingOnKind,
  StartedOnBehalfOf,
  ThreadCreateOrigin,
  ThreadEventTurnStatus,
  ThreadQueuedMessage,
} from "@bb/domain";

/** Which of a message's options its sender chose. */
export type QueuedExecutionSources = Partial<
  Record<
    | "providerId"
    | "model"
    | "reasoningLevel"
    | "serviceTier"
    | "permissionMode",
    CallerExecutionInputSource
  >
>;

export interface QueuedExecution {
  readonly model: string;
  readonly reasoningLevel: string;
  readonly permissionMode: PermissionMode;
  readonly serviceTier: string;
}

export interface QueuedMessageDraft {
  readonly threadId: string;
  readonly content: PromptInput[];
  readonly senderThreadId: string | null;
  readonly senderUserId: string | null;
  readonly origin?: ThreadCreateOrigin | null;
  readonly originPluginId?: string | null;
  readonly requestedBy?: StartedOnBehalfOf | null;
  readonly execution: QueuedExecution;
  readonly executionSources?: QueuedExecutionSources;
  readonly payload: QueuedMessagePayload;
  readonly systemNotice: QueuedMessageSystemNotice | null;
  readonly deliveryMode: QueuedMessageDeliveryMode;
  readonly compactFirst?: boolean;
  /** What it waits for. Null: it can go at once. Left out: the turn that runs now. */
  readonly waitingOn?: QueuedMessageWaitingOn | null;
  readonly sendAt: number | null;
  readonly recheckAt?: number | null;
  /** Ahead of everything else that waits. */
  readonly first?: boolean;
}

/** A message that is being sent. Only the holder of the claim can take it out of the queue. */
export interface ClaimedMessage {
  readonly id: string;
  readonly claimToken: string;
  readonly message: ThreadQueuedMessage;
  readonly executionSources: QueuedExecutionSources;
}

export interface QueuedMessageRef {
  readonly id: string;
  readonly threadId: string;
}

export interface QueuedMessageCounts {
  readonly threadId: string;
  readonly all: number;
  readonly failed: number;
  /** Without bb's own notices. */
  readonly fromPeople: number;
}

export type QueueChange =
  | {
      readonly kind: "changed" | "unchanged";
      readonly messages: readonly ThreadQueuedMessage[];
    }
  | {
      readonly kind:
        | "not_found"
        | "claimed"
        | "stale_neighbor"
        | "invalid_neighbor_order"
        | "invalid_sender"
        | "invalid_execution_options";
    };

/** Something happened that may let messages go. */
export type QueueWake =
  | { readonly kind: "thread-ready"; readonly threadId: string }
  | { readonly kind: "turn-started"; readonly threadId: string }
  | { readonly kind: "workspace-ready"; readonly threadId: string }
  | { readonly kind: "interaction-settled"; readonly threadId: string }
  | {
      readonly kind: "message-ready" | "edit-released";
      readonly queuedMessageId: string;
      readonly threadId: string;
    }
  | { readonly kind: "host-connected"; readonly hostId: string }
  | { readonly kind: "app-update-released" }
  | { readonly kind: "plugin-recheck" }
  | { readonly kind: "plugin-unregistered"; readonly pluginId: string }
  | {
      /** bb runs these every few seconds. */
      readonly kind:
        | "release-claims"
        | "idle-recovery"
        | "time-reached"
        | "failed-retry"
        | "orphaned-plugin-recovery";
      readonly now: number;
    };

export interface ChildThreadName {
  readonly id: string;
  readonly projectId: string;
  readonly title: string | null;
}

export interface ChildThreadEnding {
  readonly childThread: ChildThreadName;
  readonly turnStatus: ThreadEventTurnStatus;
  /** What the agent said last. */
  readonly terminalOutput: string | null;
  /** Workflows that still run after the turn. */
  readonly activeWorkflowCount: number;
  /** Says what failed, in place of the status. */
  readonly failureContext?: string;
  readonly failureReason?: string;
  readonly interruption?: ChildThreadOutcome["interruption"];
}

export interface NoticeRecipient {
  readonly threadId: string;
  readonly execution: QueuedExecution;
}

/**
 * The messages that wait for a thread: which there are, their order, what each
 * waits for, and which goes next. bb asks it, and sends what it hands over with
 * `MessageDelivery.send`.
 *
 * Everything but `run` and `sendNow` is synchronous, so bb can call it while it
 * saves something, and both are saved together.
 */
export interface MessageQueue {
  /** What waits for one thread, in the order it goes. */
  ofThread(threadId: string): ThreadQueuedMessage[];
  /** Everything that waits, oldest first. */
  list(filter: {
    readonly threadId?: string;
    readonly waitHolder?: QueuedMessageWaitHolder;
  }): ThreadQueuedMessage[];
  get(id: string): ThreadQueuedMessage | null;
  /** The person whose words these are, also when an agent sent them. */
  writerOf(id: string): string | null;
  /** Threads with an empty queue are left out. */
  counts(threadIds: readonly string[]): QueuedMessageCounts[];
  /** The message that will start this thread. */
  opening(threadId: string): ThreadQueuedMessage | null;
  /** Whether a message is on its way right now. */
  isSending(threadId: string): boolean;
  /** Threads with a message that waits for this machine, or for a workspace with this provider. */
  threadsWaitingFor(
    what: { readonly hostId: string } | { readonly providerId: string },
  ): string[];

  add(draft: QueuedMessageDraft): ThreadQueuedMessage;
  /** Put messages back that could not go. Empty when they are no longer in the queue. */
  putBack(input: {
    readonly threadId: string;
    readonly claims: readonly ClaimedMessage[];
    readonly waitingOn: QueuedMessageWaitingOn;
    readonly recheckAt: number | null;
    /** Keep a send time that is still ahead. */
    readonly keepTime: boolean;
    readonly compacted: boolean;
  }): ThreadQueuedMessage[];
  /** Take messages out for good, as part of saving the turn that they start. */
  take(input: {
    readonly threadId: string;
    readonly claims: readonly ClaimedMessage[];
    /** Refuse when someone stopped the thread in the meantime. */
    readonly unlessStopped: boolean;
  }): "taken" | "lost" | "stopped";

  update(
    input: QueuedMessageRef & {
      readonly content: PromptInput[] | null;
      readonly execution: QueuedExecution | null;
      readonly reschedule: { readonly sendAt: number | null } | null;
      readonly expectedUpdatedAt: number;
    },
  ):
    | { readonly kind: "updated"; readonly message: ThreadQueuedMessage }
    | {
        readonly kind:
          | "not_found"
          | "claimed"
          | "stale"
          | "invalid_execution_options";
      };
  /** Someone is editing it, so it stays. Ask again within `leaseMs`. */
  hold(
    message: QueuedMessageRef,
  ):
    | { readonly kind: "held"; readonly leaseMs: number }
    | { readonly kind: "not_found" | "claimed" };
  release(message: QueuedMessageRef): void;
  move(
    input: QueuedMessageRef & {
      readonly after: string | null;
      readonly before: string | null;
      /** Send everything up to this one together. */
      readonly groupUpTo?: string;
    },
  ): QueueChange;
  group(input: {
    readonly threadId: string;
    readonly upTo: string;
    readonly expected: readonly string[];
  }): QueueChange;
  remove(message: QueuedMessageRef): boolean;
  sendNow(
    input: QueuedMessageRef & { readonly mode: "auto" | "steer" },
  ): Promise<
    | { readonly kind: "sent" }
    | { readonly kind: "queued"; readonly message: ThreadQueuedMessage }
    | { readonly kind: "not_found" | "claimed" }
    /** bb has to finish something first. `reason` completes "it can't be sent yet:". */
    | { readonly kind: "waiting"; readonly reason: string }
  >;

  hasRetryOf(input: {
    readonly threadId: string;
    readonly turnRequestId: string;
  }): boolean;
  hasRetry(threadId: string): boolean;
  /** Give the retry that waits another time. Null when there is none to move. */
  moveRetry(input: {
    readonly threadId: string;
    readonly sendAt: number;
  }): ThreadQueuedMessage | null;

  /** Tell a thread how the turn of a child thread ended. What ends at about the same time makes one message. */
  childEnded(input: {
    readonly parentThreadId: string;
    readonly execution: QueuedExecution;
    readonly ending: ChildThreadEnding;
  }): void;
  /** Words for a thread whose child waits for an answer. bb sends them. */
  childBlocked(input: {
    readonly childThread: ChildThreadName;
    /** What it waits for. Null when bb can't tell. */
    readonly summary: string | null;
  }): {
    readonly content: PromptInput[];
    readonly notice: QueuedMessageSystemNotice;
  };
  /** Tell the threads that lost and got a child. Moving it back before they hear of it takes the message away. */
  childMoved(input: {
    readonly childThread: ChildThreadName;
    readonly previousParentThreadId: string | null;
    /** Null when there is nobody to tell. */
    readonly from: NoticeRecipient | null;
    readonly to: NoticeRecipient | null;
    readonly notifiesRemoval: boolean;
  }): void;

  /** What messages waited for is over, and nothing may go yet. */
  endWait(threadId: string, wait: QueuedMessageWaitingOnKind): void;
  run(wake: QueueWake): Promise<void>;
}

/** How a send went wrong. */
export interface DeliveryFailure {
  readonly kind:
    | "claim-lost"
    | "stopped"
    | "clearing-context"
    /** The machine may still do it. */
    | "timeout"
    | "failed";
  /** For the person who wrote the message. */
  readonly message: string;
  /** For the log. */
  readonly detail: string;
}

/** What bb does for the plugin that provides `MessageQueue`. */
export interface MessageDelivery {
  /** Start a turn with these messages, join the turn that runs, or put them back. */
  send(input: {
    readonly threadId: string;
    readonly claims: readonly ClaimedMessage[];
    readonly content: PromptInput[];
    readonly groups: PromptInput[][];
    readonly mode: "auto" | "steer" | "steer-if-supported" | "queue-if-active";
    /** The person who wrote them. */
    readonly senderUserId: string | null;
    /** The thread that sent them. */
    readonly senderThreadId: string | null;
    readonly requestedBy: StartedOnBehalfOf | null;
    readonly sendAt: number | null;
    readonly compactFirst: boolean;
    readonly unlessStopped: boolean;
    /** Someone wants it now, so no plugin and no send time holds it. */
    readonly now: boolean;
  }): Promise<
    | { readonly kind: "sent" }
    | {
        readonly kind: "queued";
        readonly waitingOn: QueuedMessageWaitingOn | null;
      }
  >;
  explain(error: unknown): DeliveryFailure;
  /** Whether what a message waits for is over. */
  isOver(threadId: string, wait: QueuedMessageWaitingOnKind): boolean;
  /** Whether someone has asked to shorten the thread's context. */
  isCompacting(threadId: string): boolean;
  /** The name of the thread's machine when it isn't connected. */
  offlineHost(threadId: string): string | null;
  /** The machines that can take work. */
  readyHosts(): readonly string[];
  /** Whether a plugin held this thread's messages a moment ago. */
  heldRecently(threadId: string, pluginId?: string): boolean;
  willRun(pluginId: string): boolean;
  /** Keep the files of a message for as long as its thread. */
  keepAttachments(threadId: string, content: readonly PromptInput[]): void;
  /** Tells windows and plugins, once everything is saved. */
  changed(
    threadId: string,
    messages?: {
      readonly queued?: readonly ThreadQueuedMessage[];
      readonly cancelled?: readonly ThreadQueuedMessage[];
    },
  ): void;
  /** No more attempts are left for a message. */
  gaveUp(threadId: string): void;
  /** Calls `MessageQueue.run` once bb has answered the request it works on, or at `at`. */
  wake(wake: QueueWake, at?: number): void;
  /** Does `each` for every item. One that fails is tried again later, and shows in `bb server sweeps`. */
  sweep<T>(input: {
    readonly name: string;
    readonly now: number;
    list(): readonly T[];
    key(item: T): string;
    each(item: T): void | Promise<void>;
  }): Promise<void>;
}
