import type {
  ChatHistoryPage,
  PendingRequest,
  Resource,
  Invitation,
  InvitationPreview,
  AppSettings,
  InviteResult,
  ModelOption,
  Presence,
  SentInvitation,
  StoredPlan,
  ThreadPanel,
  ThreadPause,
  ThreadPart,
  ThreadState,
  ThreadSummary,
  TranscriptPage,
  WorkspaceSettings,
  WorkspacesState,
  WorkspaceSummary,
  WhereHint,
} from "@do-code/protocol"
import { Type } from "typebox"
import { contract, event, op, slot } from "./contract.ts"
import type { Context } from "@earendil-works/chord/context"
import type { Credential } from "@earendil-works/pi-ai"
import type { Provider } from "@earendil-works/pi-ai/models"
import type { ExecutionEnv } from "@earendil-works/pi-durable/env"
import { service } from "./contract.ts"
import type { AuditRecord, KernelInspection } from "./kernel.ts"
import type { Manifest } from "./manifest.ts"

/**
 * What core offers. Core has no private API: the gateway, the workspace's actor and the thread's
 * actor implement these with the same verbs a plugin has, and a plugin may hook any of them.
 */

/** An output our own code produces, whose shape the types already hold it to. */
const shaped = <T>() => Type.Unsafe<T>(Type.Any())

const Ok = Type.Object({ ok: Type.Literal(true) })
const InteractionModeSchema = Type.Union([Type.Literal("default"), Type.Literal("plan")])
const Thinking = Type.Union([
  Type.Literal("off"),
  Type.Literal("minimal"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("xhigh"),
  Type.Literal("max"),
])
const Role = Type.Union([Type.Literal("admin"), Type.Literal("member")])
const WorkspaceId = Type.Object({ workspaceId: Type.String() })
const ThreadId = Type.Object({ threadId: Type.String() })
/**
 * An id the caller chose: for a thread, for a message. A client that mints its own ids (UUIDs,
 * say) has them kept as they are, so it is held to what is safe in a path and a file name.
 */
const ClientId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_.:-]+$" })

export const workspaces = contract("workspaces", {
  list: op({
    scope: "app",
    input: Type.Object({}),
    output: shaped<WorkspacesState>(),
    description: "Every workspace the caller is in, and the invitations waiting for them",
    doors: { http: { method: "GET", path: "/workspaces" } },
  }),
  create: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ name: Type.String(), color: Type.Optional(Type.String()) }),
    output: shaped<WorkspaceSummary>(),
    doors: { http: { method: "POST", path: "/workspaces", status: 201 } },
  }),
  update: op({
    scope: "app",
    kind: "write",
    allow: "admin",
    input: Type.Object({
      workspaceId: Type.String(),
      name: Type.Optional(Type.String()),
      color: Type.Optional(Type.String()),
    }),
    output: shaped<WorkspaceSummary>(),
    doors: { http: { method: "PATCH", path: "/workspaces/:workspaceId" } },
  }),
  delete: op({
    scope: "app",
    kind: "write",
    allow: "owner",
    input: WorkspaceId,
    output: Ok,
    doors: { http: { method: "DELETE", path: "/workspaces/:workspaceId" } },
  }),
  setRole: op({
    scope: "app",
    kind: "write",
    allow: "owner",
    input: Type.Object({
      workspaceId: Type.String(),
      userId: Type.String(),
      role: Type.Union([Role, Type.Literal("owner")]),
    }),
    output: Ok,
    doors: { http: { method: "PATCH", path: "/workspaces/:workspaceId/members/:userId" } },
  }),
  removeMember: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ workspaceId: Type.String(), userId: Type.String() }),
    output: Ok,
    description: "Remove someone from a team, or leave it",
    doors: { http: { method: "DELETE", path: "/workspaces/:workspaceId/members/:userId" } },
  }),
  invitations: op({
    scope: "app",
    input: WorkspaceId,
    output: shaped<{ invitations: Invitation[] }>(),
    doors: { http: { method: "GET", path: "/workspaces/:workspaceId/invitations" } },
  }),
  invite: op({
    scope: "app",
    kind: "write",
    allow: "admin",
    input: Type.Object({
      workspaceId: Type.String(),
      who: Type.Array(Type.String()),
      role: Type.Optional(Role),
      note: Type.Optional(Type.String()),
    }),
    output: shaped<InviteResult>(),
    doors: { http: { method: "POST", path: "/workspaces/:workspaceId/invitations", status: 201 } },
  }),
  renewInvitation: op({
    scope: "app",
    kind: "write",
    allow: "admin",
    input: Type.Object({ workspaceId: Type.String(), invitationId: Type.String() }),
    output: shaped<SentInvitation>(),
    doors: {
      http: { method: "POST", path: "/workspaces/:workspaceId/invitations/:invitationId/renew" },
    },
  }),
  withdrawInvitation: op({
    scope: "app",
    kind: "write",
    allow: "admin",
    input: Type.Object({ workspaceId: Type.String(), invitationId: Type.String() }),
    output: Ok,
    doors: {
      http: { method: "DELETE", path: "/workspaces/:workspaceId/invitations/:invitationId" },
    },
  }),
  invitation: op({
    scope: "app",
    input: Type.Object({ key: Type.String() }),
    output: shaped<InvitationPreview>(),
    description: "What someone holding an invitation sees before they answer it",
    doors: { http: { method: "GET", path: "/workspaces/invitation/:key" } },
  }),
  acceptInvitation: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ key: Type.String() }),
    output: shaped<{ workspaceId: string }>(),
    doors: { http: { method: "POST", path: "/workspaces/invitation/:key/accept" } },
  }),
  declineInvitation: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ key: Type.String() }),
    output: Ok,
    doors: { http: { method: "POST", path: "/workspaces/invitation/:key/decline" } },
  }),
  presence: op({
    scope: "workspace",
    input: WorkspaceId,
    output: shaped<{ here: Presence[] }>(),
    doors: { http: { method: "GET", path: "/workspaces/:workspaceId/presence" } },
  }),
  settings: op({
    scope: "app",
    input: WorkspaceId,
    output: shaped<WorkspaceSettings>(),
    description: "What the workspace has chosen for all its threads",
    doors: { http: { method: "GET", path: "/workspaces/:workspaceId/settings" } },
  }),
  setSettings: op({
    scope: "app",
    kind: "write",
    allow: "admin",
    input: Type.Object({
      workspaceId: Type.String(),
      /** Days without a person writing after which a thread settles by itself. Null: never. */
      autoSettleAfterDays: Type.Optional(
        Type.Union([Type.Number({ exclusiveMinimum: 0, maximum: 365 }), Type.Null()]),
      ),
      autoSettleOnMerge: Type.Optional(Type.Boolean()),
    }),
    output: shaped<WorkspaceSettings>(),
    doors: { http: { method: "PATCH", path: "/workspaces/:workspaceId/settings" } },
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
})

/** A place in a hand-made order: a key the client works out, kept as given. */
const OrderKey = Type.String({ pattern: "^[a-z]{1,64}$" })

const Image = Type.Object({ mimeType: Type.String(), data: Type.String() })
/** A file uploaded for a message: see the protocol's `MessageFile`. */
const AttachedFile = Type.Object({
  id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,64}$" }),
  name: Type.String({ minLength: 1, maxLength: 255 }),
  mimeType: Type.String({ maxLength: 100 }),
  size: Type.Number({ minimum: 0 }),
})

/**
 * A thread's unfinished work and how its latest tasks ended, as its store has them. For finding
 * out why a run stopped moving: which task waits, on what, and what the ones before it came
 * to. It holds kinds, states and error sentences, and nothing a person or a model wrote.
 */
export type ThreadFlight = {
  /** Whether the thread's scheduler is taking tasks up. */
  scheduling: string
  /** Whether there is unfinished work, and whether any of it is running in the thread now. */
  live: boolean
  running: boolean
  /** Each unfinished task, as one line: its id, kind and state. */
  tasks: string[]
  /** Inputs that are queued or in a run. */
  submissions: { id: number; status: string; type: string }[]
  /** What the watchdog has noted of a stall that is being waited out, if any. */
  stall: { mark: string; since: number; resumedAt: number | null } | null
  /** The newest tasks, newest first, finished ones included. */
  recent: {
    id: number
    kind: string
    status: string
    abortRequested: boolean
    background: boolean
    /** The checkpoint's phase, for a task that has phases. */
    phase: string | null
    /** The ids it waits on. */
    on: number[]
    /** How it ended, with the error's sentence where it failed. */
    outcome: string | null
    error: string | null
  }[]
  /** The newest inputs, newest first, settled ones included. */
  inputs: { id: number; status: string; type: string; reason: string | null; placed: boolean }[]
  /** The newest stalls the watchdog ended, with what was stuck then. */
  stalls: { at: number; tasks: string[]; submissions: number[] }[]
  /**
   * The newest compactions whose summary was asked for from the provider's cache, newest last:
   * of the thread at rest (`idle`) or at pi-durable's own threshold (`threshold`).
   */
  compactions: CompactionFact[]
  now: number
}

/** One compaction whose summary was asked for from the provider's cache, as it was recorded. */
export type CompactionFact = {
  /** The compaction task, which a record is kept once for. */
  taskId: string
  /**
   * What started it: a thread that was at rest a while holding a large context (`idle`), or
   * pi-durable's own compaction of a thread whose next request would come near the model's
   * window (`threshold`).
   */
  reason: "idle" | "threshold"
  at: number
  /** `provider/model` that wrote the summary. */
  model: string
  /** The input of the thread's last request before it, in tokens. */
  before: number
  /**
   * An estimate of the thread's context after it, in tokens: its system messages, the summary,
   * and what was kept word for word. Null where no summary came of the request.
   */
  after: number | null
  /** The summary request's tokens: input not cached, read from the cache, written to it, output. */
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** The part of the summary request's input read from the cache, from 0 to 1. */
  cacheReadShare: number
  /** What the summary request cost, in dollars; each time it was asked, where that was more than once. */
  cost: number
  /**
   * Whether it gave a summary. An idle compaction that got none was left undone; a threshold one
   * was left to pi-durable's own summarizer.
   */
  summarized: boolean
  /** Why it gave none, where it did not. */
  failure?: string
  /**
   * The thread's first request after it: how long after the summary was asked for it came, and
   * what it read from and wrote to the cache. Absent until there is one.
   */
  next?: { afterMs: number; input: number; cacheRead: number; cacheWrite: number }
}

/** Where a new thread is started. `workspaceId` null: the person's own workspace. */
export type NewThreadHome = { workspaceId: string | null; private: boolean }
const HomeInput = Type.Object({
  workspaceId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** Only means something in a team. */
  private: Type.Optional(Type.Boolean()),
})

export const threads = contract("threads", {
  list: op({
    scope: "app",
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      archived: Type.Optional(Type.Boolean()),
      /**
       * `workspace` (the default): every thread of one workspace the caller may read, which is
       * the Team page. `inbox`: the threads the caller owns, watches or has written in, across
       * all their workspaces, or in the one named.
       */
      scope: Type.Optional(Type.Union([Type.Literal("inbox"), Type.Literal("workspace")])),
      /**
       * Instead: the threads installed plugins started out of sight (`hiddenBy`), which no
       * other list shows, in every workspace of the caller's or the one named.
       */
      hidden: Type.Optional(Type.Boolean()),
    }),
    output: shaped<{ threads: ThreadSummary[] }>(),
    description:
      "The threads of a workspace that the caller may read, or the caller's own inbox, newest first",
    doors: {
      http: { method: "GET", path: "/threads" },
      cli: { path: "thread list", summary: "List threads" },
    },
  }),
  create: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      /**
       * The thread's id, where the caller chooses it. Refused with `conflict` if a thread has
       * it already, unless this is the request that made that thread, sent again.
       */
      id: Type.Optional(ClientId),
      workspaceId: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      /** The id of the first message, where the caller chooses it: see `threads.send`. */
      messageId: Type.Optional(ClientId),
      model: Type.Optional(Type.String()),
      thinking: Type.Optional(Thinking),
      /** `plan` starts it planning rather than doing. */
      interactionMode: Type.Optional(InteractionModeSchema),
      private: Type.Optional(Type.Boolean()),
      requestId: Type.Optional(Type.String({ maxLength: 100 })),
      /** The thread that is starting this one, which it reports back to. */
      parentId: Type.Optional(Type.String()),
      /**
       * For the host alone: a run that an automation started, or a thread an installed plugin
       * started. Neither is written in by anyone.
       */
      kind: Type.Optional(Type.Union([Type.Literal("schedule"), Type.Literal("plugin")])),
      /**
       * For the host alone: whose thread it is, where nobody is calling, and whose sign-in it
       * runs on. A schedule's run is the person's who made the schedule, under the thread that
       * asked for it too. Any other thread with a parent is its parent's owner's.
       */
      ownerId: Type.Optional(Type.String()),
      /**
       * For the host alone: the place's message whose session it will be, for a scheduled run
       * that reports at a place's top level. The place says who may reach it, as for a session
       * a mention started; its words are written under that message once it is there.
       */
      place: Type.Optional(
        Type.Object({
          channelId: Type.String(),
          kind: Type.Union([Type.Literal("channel"), Type.Literal("direct")]),
          name: Type.String(),
          private: Type.Boolean(),
          messageId: Type.String(),
        }),
      ),
      /**
       * For the host alone: the installed plugin starting it to work out of sight. No list
       * shows it and no tab is told of it; it is in nobody's inbox.
       */
      hiddenBy: Type.Optional(Type.String({ maxLength: 100 })),
    }),
    output: shaped<ThreadSummary>(),
    description:
      "Start a thread with a model, a reasoning level and a message. Where it works is its own choice.",
    doors: {
      http: { method: "POST", path: "/threads", status: 201 },
      cli: { path: "thread create", summary: "Start a thread", positionals: ["text"] },
    },
  }),
  /**
   * Say where a thread the caller is about to start lives, before it exists: for the start
   * that carries this first message (`messageId`), or for one made by a command (`command`).
   * `threads.create` is then given what was said, by whoever starts it for the caller; the
   * statement is dropped once a thread of that id is made. A client that starts its thread by
   * other means than `threads.create` says it here.
   */
  setDestination: op({
    scope: "app",
    kind: "write",
    audit: false,
    input: Type.Object({
      id: ClientId,
      messageId: Type.Optional(ClientId),
      command: Type.Optional(Type.Boolean()),
      ...HomeInput.properties,
    }),
    output: shaped<{ home: NewThreadHome }>(),
    description: "Say where a thread the caller is about to start lives",
    doors: { http: { method: "PUT", path: "/threads/:id/destination" } },
  }),
  /** What the caller said with `setDestination`: their own workspace when nothing was. */
  destination: op({
    scope: "app",
    input: Type.Object({
      id: ClientId,
      messageId: Type.Optional(ClientId),
      command: Type.Optional(Type.Boolean()),
    }),
    output: shaped<{ home: NewThreadHome }>(),
    description: "Where the caller said a thread they are about to start lives",
    doors: { http: { method: "GET", path: "/threads/:id/destination" } },
  }),
  get: op({
    scope: "app",
    input: ThreadId,
    output: shaped<ThreadSummary>(),
    doors: {
      http: { method: "GET", path: "/threads/:threadId" },
      cli: { path: "thread show", summary: "Show a thread", positionals: ["threadId"] },
    },
  }),
  /** What the caller is in a thread: whether they may type in it. Refused where they may not read it. */
  access: op({
    scope: "app",
    audit: false,
    input: ThreadId,
    output: Type.Object({ writes: Type.Boolean() }),
    description: "Whether the caller may write in a thread they can read",
    doors: { http: { method: "GET", path: "/threads/:threadId/access" } },
  }),
  /**
   * Become the payer of a session on a place that is paused for want of one ("Continue on
   * mine"): it is the caller's from then on, runs on their sign-in with a model and effort they
   * can run (default: its model where they have it, else their own default), and carries on the
   * run that was cut short. Anyone who may write in the place may. Refused for a solo session,
   * one that is not paused, and a model the caller cannot pay for.
   */
  takeOver: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({
      threadId: Type.String(),
      model: Type.Optional(Type.String()),
      thinking: Type.Optional(Thinking),
    }),
    output: shaped<ThreadSummary>(),
    description: "Become the payer of a paused session on a place and carry it on",
    doors: { http: { method: "POST", path: "/threads/:threadId/take-over" } },
  }),
  update: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      title: Type.Optional(Type.String()),
      /** Have a small model write the title again, from what was said in the thread so far. */
      retitle: Type.Optional(Type.Boolean()),
      private: Type.Optional(Type.Boolean()),
      /** The place the thread mainly works in, by name, which groups the thread list. */
      place: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
    }),
    output: shaped<ThreadSummary>(),
    doors: { http: { method: "PATCH", path: "/threads/:threadId" } },
  }),
  archive: op({
    scope: "app",
    kind: "write",
    thread: "manage",
    input: ThreadId,
    output: shaped<ThreadSummary>(),
    doors: { http: { method: "POST", path: "/threads/:threadId/archive" } },
  }),
  unarchive: op({
    scope: "app",
    kind: "write",
    thread: "manage",
    input: ThreadId,
    output: shaped<ThreadSummary>(),
    doors: { http: { method: "POST", path: "/threads/:threadId/unarchive" } },
  }),
  delete: op({
    scope: "app",
    kind: "write",
    thread: "manage",
    input: ThreadId,
    output: Ok,
    doors: { http: { method: "DELETE", path: "/threads/:threadId" } },
  }),
  // What follows is the caller's own row for the thread: anyone who may read it may call it,
  // and it changes their list and nobody else's.
  visit: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({ threadId: Type.String(), at: Type.Number() }),
    output: shaped<ThreadSummary>(),
    description:
      "Say the caller has seen the thread as of a time. An earlier time changes nothing.",
    doors: { http: { method: "POST", path: "/threads/:threadId/visit" } },
  }),
  /** `visit` as of now. */
  markRead: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: ThreadId,
    output: Ok,
    doors: { http: { method: "POST", path: "/threads/:threadId/read" } },
  }),
  // The opposite: the thread shows as new to this person again until they open it.
  markUnread: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: ThreadId,
    output: Ok,
    doors: { http: { method: "POST", path: "/threads/:threadId/unread" } },
  }),
  pin: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      pinned: Type.Boolean(),
      orderKey: Type.Optional(OrderKey),
    }),
    output: shaped<ThreadSummary>(),
    description:
      "Pin a thread in the caller's inbox, which brings it back if it was settled or snoozed",
    doors: { http: { method: "POST", path: "/threads/:threadId/pin" } },
  }),
  reorder: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      shelf: Type.Union([Type.Literal("pinned"), Type.Literal("active")]),
      orderKey: OrderKey,
    }),
    output: shaped<ThreadSummary>(),
    description: "Place a thread among the caller's pinned or active threads",
    doors: { http: { method: "POST", path: "/threads/:threadId/reorder" } },
  }),
  snooze: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({
      threadId: Type.String(),
      /** When it comes back. Null wakes it now. */
      until: Type.Union([Type.Number(), Type.Null()]),
    }),
    output: shaped<ThreadSummary>(),
    doors: { http: { method: "POST", path: "/threads/:threadId/snooze" } },
  }),
  settle: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({ threadId: Type.String(), settled: Type.Boolean() }),
    output: shaped<ThreadSummary>(),
    description:
      "Settle a thread in the caller's inbox, or bring it back. Its owner's settles the thread " +
      "itself, for everyone.",
    doors: { http: { method: "POST", path: "/threads/:threadId/settle" } },
  }),
  watch: op({
    scope: "app",
    kind: "write",
    thread: "read",
    input: Type.Object({ threadId: Type.String(), watching: Type.Boolean() }),
    output: shaped<ThreadSummary>(),
    description: "Put a thread the caller may read in their inbox, or take it out",
    doors: { http: { method: "POST", path: "/threads/:threadId/watch" } },
  }),
  setAutoSettle: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), enabled: Type.Boolean() }),
    output: shaped<ThreadSummary>(),
    description: "Whether the thread may settle by itself",
    doors: { http: { method: "POST", path: "/threads/:threadId/auto-settle" } },
  }),
  collaborators: op({
    scope: "app",
    input: ThreadId,
    output: shaped<{
      people: { userId: string; name: string; role: Exclude<ThreadPart, "watcher"> }[]
    }>(),
    description: "The thread's owner and the people invited to write in it",
    doors: { http: { method: "GET", path: "/threads/:threadId/collaborators" } },
  }),
  // The owner alone invites, which the implementation checks: a collaborator writes, and does
  // not decide who else does.
  addCollaborator: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), userId: Type.String() }),
    output: Ok,
    description: "Invite a member of the thread's workspace to write in it",
    doors: { http: { method: "POST", path: "/threads/:threadId/collaborators" } },
  }),
  removeCollaborator: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), userId: Type.String() }),
    output: Ok,
    doors: { http: { method: "DELETE", path: "/threads/:threadId/collaborators/:userId" } },
  }),
  /**
   * Told by a thread when a person wrote in it themselves: their row and the thread come back
   * from settled, and settling by itself counts from here. Answers when the thread would next
   * settle by itself. Not callable from outside.
   */
  wrote: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), userId: Type.String(), at: Type.Number() }),
    output: Type.Object({ settleAt: Type.Union([Type.Number(), Type.Null()]) }),
  }),
  /**
   * Asked by a thread at rest: when it would settle by itself, and with `settle`, to settle it
   * if that time has come. Not callable from outside.
   */
  /**
   * Delete the threads installed plugins started out of sight in a workspace that nothing has
   * happened in for `idleMs` and that are not at work. Answers how many went, and when the next
   * of those left will have been idle that long. Not callable from outside.
   */
  sweepHidden: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ workspaceId: Type.String(), idleMs: Type.Number({ minimum: 0 }) }),
    output: Type.Object({
      deleted: Type.Number(),
      nextAt: Type.Union([Type.Number(), Type.Null()]),
    }),
  }),
  settleDue: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), settle: Type.Boolean() }),
    output: Type.Object({
      settled: Type.Boolean(),
      settleAt: Type.Union([Type.Number(), Type.Null()]),
      /** The thread is settled now, by its owner or by itself (after this call, with `settle`). */
      threadSettled: Type.Boolean(),
    }),
  }),
  state: op({
    scope: "thread",
    input: ThreadId,
    output: shaped<ThreadState>(),
    description: "Everything a client needs to draw the thread, as of now",
    doors: { http: { method: "GET", path: "/threads/:threadId/state" } },
  }),
  flight: op({
    scope: "thread",
    input: ThreadId,
    output: shaped<ThreadFlight>(),
    description:
      "What is unfinished in the thread and what its last tasks came to, for telling why a run stopped moving. Nothing of what was said is in it.",
    doors: { http: { method: "GET", path: "/threads/:threadId/flight" } },
  }),
  send: op({
    scope: "thread",
    kind: "write",
    hooks: "answer",
    input: Type.Object({
      threadId: Type.String(),
      text: Type.String({ minLength: 1, maxLength: 200_000 }),
      images: Type.Optional(Type.Array(Image, { maxItems: 4 })),
      /**
       * Files that are not pictures, by the ids their uploads were given. The sender uploaded
       * them before; the thread takes them into its own keeping with the message. The model is
       * told their names and puts one on a machine when it wants to open it.
       */
      files: Type.Optional(Type.Array(AttachedFile, { maxItems: 10 })),
      /** Identifies this message, so that sending it twice submits it once. */
      requestId: Type.String({ minLength: 1, maxLength: 100 }),
      /**
       * The message's id, where its sender chooses it. It is the id of the queued input while
       * the message waits and the `clientId` of the message in the transcript. One that was
       * taken before is not taken again: the first answer is given.
       */
      messageId: Type.Optional(ClientId),
      /**
       * What becomes of it when a run is going. `auto` (the default) does as `whenBusy` says.
       * `steer` joins the run. `queue` waits in the thread's queue and starts the next run, and
       * also waits when no run is going but others wait ahead of it. On a thread at rest with
       * nothing ahead, any of them starts a run.
       */
      delivery: Type.Optional(
        Type.Union([Type.Literal("auto"), Type.Literal("steer"), Type.Literal("queue")]),
      ),
      /** A message sent while the agent works joins the work, unless it is told to wait. */
      whenBusy: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
      timezone: Type.Optional(Type.String()),
      /**
       * Carry out a proposed plan: the plan is marked completed, the thread leaves plan mode,
       * and the plan is put in front of the model with the message. Refused with `conflict`
       * unless it is the thread's active proposed plan.
       */
      planId: Type.Optional(Type.String({ maxLength: 100 })),
      /**
       * Where its sender would have the thread work: a repository and a machine picked before
       * writing (the protocol's `WhereHint`). A hint: it is told to the model with the message
       * and shown under it, and starts or sets nothing. Read leniently; one that says nothing
       * is dropped. A message that waits in the queue does not carry one.
       */
      where: Type.Optional(Type.Unsafe<WhereHint>(Type.Any())),
      /**
       * The installed plugin a person's message was sent through (a button on its page), which
       * is shown with it and told to the model. A message that waits in the queue does not
       * carry it.
       */
      via: Type.Optional(
        Type.Object({ id: Type.String({ maxLength: 100 }), name: Type.String({ maxLength: 80 }) }),
      ),
    }),
    output: Type.Object({
      /** The harness's submission, or `queued:<id>` for a message that waits in the queue. */
      submissionId: Type.String(),
      /** The id the message is known by: the one given, or the one made up for the queue. */
      messageId: Type.Optional(Type.String()),
      /** Whether it waits in the queue. */
      queued: Type.Optional(Type.Boolean()),
    }),
    description: "Write a message in a thread",
    doors: {
      http: { method: "POST", path: "/threads/:threadId/messages", status: 202 },
      cli: {
        path: "thread tell",
        summary: "Write a message in a thread",
        positionals: ["threadId", "text"],
      },
    },
  }),
  stop: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      /** Hold what waits in the queue, so that stopping does not start the next message. */
      holdQueue: Type.Optional(Type.Boolean()),
    }),
    output: Ok,
    description:
      "Stop the run that is going. Without holdQueue the next queued message then starts. " +
      "With holdQueue the queue is held: every queued message shows held, one queued later is " +
      "held too, and nothing in it starts until threads.queueResume, or until it is empty. A " +
      "message sent while it is held with a delivery other than queue starts its own run and " +
      "leaves the held ones held.",
    doors: {
      http: { method: "POST", path: "/threads/:threadId/stop" },
      cli: { path: "thread stop", summary: "Stop a thread's work", positionals: ["threadId"] },
    },
  }),
  /**
   * Work out again what a thread is doing and what a list says of it. For a plugin whose
   * requests came or went outside a run, with nobody watching the thread: a sub-thread's
   * request, listed on the thread that started it.
   */
  refresh: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: ThreadId,
    output: Ok,
  }),
  queueEdit: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      queuedId: Type.String(),
      text: Type.String({ minLength: 1, maxLength: 200_000 }),
    }),
    output: Ok,
    description: "Change the words of a message that waits in the queue",
    doors: { http: { method: "PATCH", path: "/threads/:threadId/queue/:queuedId" } },
  }),
  queueRemove: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), queuedId: Type.String() }),
    output: Ok,
    description: "Take a message out of the queue unsent",
    doors: { http: { method: "DELETE", path: "/threads/:threadId/queue/:queuedId" } },
  }),
  queueReorder: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      queuedId: Type.String(),
      /** The queued message it goes just before. Null: last. */
      beforeId: Type.Union([Type.String(), Type.Null()]),
    }),
    output: Ok,
    description: "Move a queued message to just before another, or to the end",
    doors: { http: { method: "POST", path: "/threads/:threadId/queue/:queuedId/move" } },
  }),
  queuePromote: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({ threadId: Type.String(), queuedId: Type.String() }),
    output: Ok,
    description:
      "Send a queued message now, held or not: as a steer into the run that is going, or as a new run if none is",
    doors: { http: { method: "POST", path: "/threads/:threadId/queue/:queuedId/promote" } },
  }),
  queueResume: op({
    scope: "thread",
    kind: "write",
    input: ThreadId,
    output: Ok,
    description: "Let a held queue go again, and start its first message if no run is going",
    doors: { http: { method: "POST", path: "/threads/:threadId/queue/resume" } },
  }),
  configure: op({
    scope: "thread",
    kind: "write",
    input: Type.Object({
      threadId: Type.String(),
      model: Type.Optional(Type.String()),
      thinking: Type.Optional(Thinking),
      interactionMode: Type.Optional(InteractionModeSchema),
    }),
    output: Ok,
    description:
      "Change the model or the reasoning level, from the next request on, or whether the thread plans or does, from the next tool call on. " +
      "In the `plan` interaction mode the agent may call only the tools that read, and ends with a proposed plan.",
    doors: { http: { method: "PATCH", path: "/threads/:threadId/agent" } },
  }),
  /**
   * Pause a session on a place for want of a payer: nothing it is sent runs (it waits, held, in
   * its queue) until someone takes it over. `stop`: stop the run that is going first. Answers
   * whether it is paused: a solo session never is. Not callable from outside.
   */
  pause: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      pause: Type.Unsafe<Omit<ThreadPause, "at" | "payerId">>(Type.Any()),
      stop: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({ paused: Type.Boolean() }),
  }),
  /**
   * Told by the gateway once a session has a new payer (`threads.takeOver`): it is theirs from
   * now on, on this model and effort; it is no longer paused, and the run that was cut short is
   * carried on. Not callable from outside.
   */
  payerChanged: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      ownerId: Type.String(),
      previous: Type.Union([Type.String(), Type.Null()]),
      model: Type.String(),
      thinking: Thinking,
    }),
    output: Ok,
  }),
  /**
   * Told by the gateway after `payerChanged`, once the thread is loaded again with its new
   * payer's plugins: a row says who took it over, and what was cut short or held is carried on.
   * Not callable from outside.
   */
  carryOn: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), by: Type.String() }),
    output: Ok,
  }),
  reset: op({
    scope: "thread",
    kind: "write",
    input: ThreadId,
    output: Ok,
    description: "Start the thread's context over. What was said stays readable.",
    doors: { http: { method: "POST", path: "/threads/:threadId/reset" } },
  }),
  history: op({
    scope: "thread",
    input: Type.Object({
      threadId: Type.String(),
      before: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    output: shaped<ChatHistoryPage>(),
    doors: { http: { method: "GET", path: "/threads/:threadId/history" } },
  }),
  /**
   * Everything the thread's transcript holds, in pi's own format: each entry with the model
   * messages it contributed (pi-ai `Message`s) and its data. Read it backwards a page at a time
   * from the newest (`before`), or forwards from an entry already seen (`after`, exclusive).
   */
  transcript: op({
    scope: "thread",
    input: Type.Object({
      threadId: Type.String(),
      before: Type.Optional(Type.String()),
      after: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    output: shaped<TranscriptPage>(),
    description:
      "The thread's transcript as pi keeps it: entries with their pi-ai messages, oldest first",
    doors: { http: { method: "GET", path: "/threads/:threadId/transcript" } },
  }),
  /**
   * Told by the gateway when what the directory says of a thread was changed there (a new
   * title, private or shared), so that the thread's own copy, which its open tabs follow,
   * says the same. Not callable from outside.
   */
  sync: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      title: Type.Optional(Type.String()),
      private: Type.Optional(Type.Boolean()),
    }),
    output: Ok,
  }),
  /**
   * Asked by the gateway when someone wants a thread's title written again: a small model reads
   * what was said so far and the thread takes its title, a moment after this answers. Not
   * callable from outside.
   */
  retitle: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: ThreadId,
    output: Ok,
  }),
  /** Made by the gateway when a thread is created; not callable from outside. */
  init: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      workspaceId: Type.String(),
      kind: Type.Union([
        Type.Literal("chat"),
        Type.Literal("sub"),
        Type.Literal("schedule"),
        Type.Literal("plugin"),
      ]),
      createdBy: Type.Union([Type.String(), Type.Null()]),
      parentId: Type.Union([Type.String(), Type.Null()]),
      private: Type.Boolean(),
      model: Type.String(),
      thinking: Thinking,
      interactionMode: Type.Optional(InteractionModeSchema),
      /**
       * The place's thread a session is on (`channels.startSession`): what the agent says is
       * written there as replies under the message.
       */
      channel: Type.Optional(Type.Object({ channelId: Type.String(), messageId: Type.String() })),
    }),
    output: Ok,
  }),
  destroy: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: ThreadId,
    output: Ok,
  }),
  created: event(Type.Object({ threadId: Type.String(), workspaceId: Type.String() })),
  /** A run began. */
  active: event(Type.Object({ threadId: Type.String() })),
  /** A run came to rest. */
  idle: event(Type.Object({ threadId: Type.String() })),
  archived: event(Type.Object({ threadId: Type.String() })),
  /** The thread itself was settled: by its owner, or by itself. Not one person's own row. */
  settled: event(
    Type.Object({
      threadId: Type.String(),
      workspaceId: Type.String(),
      by: Type.Union([Type.Literal("owner"), Type.Literal("auto")]),
    }),
  ),
  /** The thread itself came back: its owner brought it back, or a person wrote in it. */
  unsettled: event(
    Type.Object({
      threadId: Type.String(),
      workspaceId: Type.String(),
      by: Type.Union([Type.Literal("owner"), Type.Literal("message")]),
    }),
  ),
  deleted: event(Type.Object({ threadId: Type.String(), workspaceId: Type.String() })),
  /**
   * A thread has a new owner, who pays for it (`threads.takeOver`), and so do the threads it
   * started. What the one before had given it of theirs alone is theirs again.
   */
  owned: event(
    Type.Object({
      threadId: Type.String(),
      workspaceId: Type.String(),
      ownerId: Type.String(),
      previous: Type.Union([Type.String(), Type.Null()]),
    }),
  ),
})

export const models = contract("models", {
  list: op({
    scope: "app",
    input: Type.Object({
      // The workspace whose sign-ins are offered beside the caller's own. Default: the caller's.
      workspaceId: Type.Optional(Type.String()),
      /**
       * Instead: what the owner of this thread can run, for a picker of someone else's session,
       * asked by anyone who may write in it. Nothing else of their sign-ins is said: no
       * `source`, no `subscription`.
       */
      threadId: Type.Optional(Type.String()),
    }),
    output: shaped<{ models: ModelOption[]; default: string }>(),
    doors: { http: { method: "GET", path: "/models" } },
  }),
  /**
   * Who pays for a thread's requests to a model's provider now: its owner's own sign-in, the
   * workspace's, the deployment's key, or nobody; with the provider's and the owner's names, for
   * saying so. `ownerId`/`workspaceId` instead of `threadId`: for a thread that is not there yet.
   * Not callable from outside.
   */
  payer: op({
    scope: "app",
    internal: true,
    audit: false,
    input: Type.Object({
      model: Type.String(),
      threadId: Type.Optional(Type.String()),
      ownerId: Type.Optional(Type.String()),
      workspaceId: Type.Optional(Type.String()),
    }),
    output: shaped<ModelPayer>(),
  }),
})

/** Who pays for requests to a provider, as `models.payer` says it. */
export type ModelPayer = {
  source: "personal" | "workspace" | "deployment" | null
  providerName: string
  ownerId: string | null
  ownerName: string | null
}

export type CurrentUser = {
  id: string
  name: string
  email: string
  /** Their picture's address: their own, their GitHub account's, or null for none. */
  image: string | null
  /** Their linked GitHub account's picture, which `setPicture` can go back to; null with none. */
  githubImage: string | null
  /** What this person chose for threads they start. */
  defaults: { model: string | null; thinking: string | null }
  /**
   * Whether replies by other people in a place's thread reach the sessions this person pays
   * for ("People in a channel can steer sessions I pay for"). On unless they turned it off.
   */
  othersSteer: boolean
}

/**
 * How many messages a person wrote themselves, by the hour they wrote them in: `[hour, count]`,
 * `hour` the start of a UTC hour in milliseconds, oldest first. Hours with none are left out.
 * Counted from when the count began; nothing before it is known.
 */
export type UserActivity = {
  since: number
  hours: Array<[number, number]>
}

export const users = contract("users", {
  current: op({
    scope: "app",
    input: Type.Object({}),
    output: shaped<CurrentUser>(),
    doors: { http: { method: "GET", path: "/users/me" } },
  }),
  updateDefaults: op({
    scope: "app",
    kind: "write",
    input: Type.Object({
      model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
      thinking: Type.Optional(Type.Union([Thinking, Type.Null()])),
    }),
    output: shaped<CurrentUser>(),
    doors: { http: { method: "PATCH", path: "/users/me/defaults" } },
  }),
  /** Whether people in a place can steer the sessions the caller pays for (`othersSteer`). */
  setOthersSteer: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({ othersSteer: Type.Boolean() }),
    output: shaped<CurrentUser>(),
    description: "Whether replies by others in a channel reach the sessions the caller pays for",
    doors: { http: { method: "PUT", path: "/users/me/others-steer" } },
  }),
  /**
   * The caller's picture: `own` with an image of theirs (base64 `data` of `mimeType`, at most
   * 256 kB), `github` for their linked GitHub account's (the default), or `none`.
   */
  setPicture: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({
      picture: Type.Union([Type.Literal("own"), Type.Literal("github"), Type.Literal("none")]),
      mimeType: Type.Optional(
        Type.Union([
          Type.Literal("image/webp"),
          Type.Literal("image/jpeg"),
          Type.Literal("image/png"),
        ]),
      ),
      data: Type.Optional(Type.String({ maxLength: 360_000 })),
    }),
    output: shaped<CurrentUser>(),
    description: "Set the caller's picture: an image of their own, their GitHub account's, or none",
    doors: { http: { method: "PUT", path: "/users/me/picture" } },
  }),
  /** Where this person's next thread is started, as they last chose it in the app. */
  home: op({
    scope: "app",
    input: Type.Object({}),
    output: shaped<{ home: NewThreadHome }>(),
    description: "Where the caller's next thread is started: a workspace of theirs, and whether it is private",
    doors: { http: { method: "GET", path: "/users/me/home" } },
  }),
  setHome: op({
    scope: "app",
    kind: "write",
    input: HomeInput,
    output: shaped<{ home: NewThreadHome }>(),
    description: "Choose where the caller's next thread is started",
    doors: { http: { method: "PUT", path: "/users/me/home" } },
  }),
  /**
   * The web app's own settings for the caller (`AppSettings`), as it last saved them: a value
   * the server keeps and does not read. Null where it never saved any.
   */
  appSettings: op({
    scope: "app",
    audit: false,
    input: Type.Object({}),
    output: Type.Object({ settings: Type.Unsafe<AppSettings | null>(Type.Any()) }),
    description: "The web app's settings for the caller",
    doors: { http: { method: "GET", path: "/users/me/app-settings" } },
  }),
  saveAppSettings: op({
    scope: "app",
    kind: "write",
    person: true,
    audit: false,
    input: Type.Object({ settings: Type.Unsafe<AppSettings>(Type.Any()) }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Keep the web app's settings for the caller",
    doors: { http: { method: "PUT", path: "/users/me/app-settings" } },
  }),
  /** The messages the caller wrote, counted by the hour, from `since` (default: 35 days ago). */
  activity: op({
    scope: "app",
    input: Type.Object({ since: Type.Optional(Type.Number()) }),
    output: shaped<UserActivity>(),
    description: "How many messages the caller wrote themselves, counted by the hour",
    doors: { http: { method: "GET", path: "/users/me/activity" } },
  }),
})

/** A panel as an app is told of it: with a link to its page, good until `expiresAt`. */
export type PanelRow = ThreadPanel & {
  /** Its page on this origin (`/api/v1/pages/panel/...`); null where no link could be signed. */
  url: string | null
  expiresAt: number
}

/** One page of an installed plugin, as its manifest states it, with a link as a panel has. */
export type PluginPageRow = {
  /** The workspace the plugin is installed in: a team's, or the person's own. */
  workspaceId: string
  pluginId: string
  /** The plugin's name, and the entry's id and label in its manifest. */
  plugin: string
  id: string
  title: string
  icon: string | null
  /** The page's file among the plugin's frames. */
  file: string
  /** The installed plugin's hash: the page is loaded again when it moves. */
  hash: string
  /** Whether the plugin has a server part for the page to ask. */
  hasCode: boolean
  /**
   * A `nav.item`'s `badge`: the name of the plugin's own `read` operation, beside the
   * workspace, that answers `{ count: number }`. The app asks it with `installed.query`.
   */
  badge?: string
  url: string | null
  expiresAt: number
}

/** A preview a thread tracked, with the address a browser loads it at, or why there is none. */
export type PreviewRow = {
  id: string
  title: string
  port: number
  machine: string
  url: string | null
  problem: string | null
}

/**
 * What an app frames: the panels beside a thread, the pages installed plugins add, and a
 * thread's previews. Each page comes with a link signed for the caller, which serves it with no
 * cookie at `GET /api/v1/pages/<kind>/<thread or workspace>/<id>?u=&e=&s=` for fifteen minutes,
 * read again as the caller each time (see docs/plugin-api.md, "Pages under a link").
 */
export const pages = contract("pages", {
  panels: op({
    scope: "app",
    audit: false,
    input: ThreadId,
    output: shaped<{ panels: PanelRow[] }>(),
    description: "The pages pinned beside a thread, each with a link to its page",
    doors: { http: { method: "GET", path: "/pages/panels/:threadId" } },
  }),
  /**
   * With a thread, the `sidePanel.tab` pages of the plugins that run in it whose `when` holds
   * for it; with none, the `nav.item` pages of every workspace the caller is in and of their own.
   * Beside a thread, `followsThread` says whether some tab there has a `when`: where none has,
   * every thread of the same workspaces (and the same starter) has the same list.
   */
  plugins: op({
    scope: "app",
    audit: false,
    input: Type.Object({ threadId: Type.Optional(Type.String()) }),
    output: shaped<{ pages: PluginPageRow[]; followsThread?: boolean }>(),
    description: "The pages installed plugins add beside a thread, or to the sidebar",
    doors: { http: { method: "GET", path: "/pages/plugins" } },
  }),
  /** Each preview the thread tracked, opened (or the one open used again) so it can be loaded. */
  previews: op({
    scope: "app",
    audit: false,
    input: ThreadId,
    output: shaped<{ previews: PreviewRow[] }>(),
    description: "The previews a thread tracked, each with an address a browser can load",
    doors: { http: { method: "GET", path: "/pages/previews/:threadId" } },
  }),
  /**
   * A link signed for the caller to one thing of a thread's that the app shows: a message's
   * picture (`image`), a file a thread keeps (`file`), an agent's visual (`visual`), a picture
   * on a machine (`media`, `id` its path), or an upload of the caller's waiting for its message
   * (`upload`, with no thread). Served like the lists' links, read as the caller each time.
   */
  link: op({
    scope: "app",
    audit: false,
    input: Type.Object({
      kind: Type.Union([
        Type.Literal("image"),
        Type.Literal("file"),
        Type.Literal("visual"),
        Type.Literal("media"),
        Type.Literal("upload"),
      ]),
      threadId: Type.Optional(Type.String()),
      id: Type.String({ minLength: 1, maxLength: 4096 }),
    }),
    output: Type.Object({ url: Type.String(), expiresAt: Type.Number() }),
    description: "A link signed for the caller to a picture, a file or a visual of a thread",
  }),
})

/**
 * Push notifications to a person's own devices: a browser, or the app on a phone's home
 * screen, in which they turned them on. A device is told when a thread of its person's
 * finishes, fails, or waits on them, with the app closed too.
 */
export const push = contract("push", {
  key: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Object({ publicKey: Type.String() }),
    audit: false,
    description: "The deployment's public key, which a browser subscribes to notifications with",
    doors: { http: { method: "GET", path: "/push/key" } },
  }),
  /**
   * Keep a browser's subscription for the person signed in to it: what its `PushManager`
   * gave it (`endpoint`, `keys.p256dh`, `keys.auth`). The address is one the server will post
   * to, so it is held to the rule for any address a person gives. A person's own to do: an
   * agent has no device.
   */
  register: op({
    scope: "app",
    kind: "write",
    person: true,
    secret: ["subscription"],
    input: Type.Object({ subscription: Type.Unsafe<unknown>(Type.Any()) }),
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Turn notifications on for a browser",
    doors: { http: { method: "POST", path: "/push/devices" } },
  }),
  forget: op({
    scope: "app",
    kind: "write",
    person: true,
    secret: ["endpoint"],
    input: Type.Object({ endpoint: Type.String({ maxLength: 2048 }) }),
    output: Type.Object({ ok: Type.Boolean() }),
    description: "Turn notifications off for a browser",
    doors: { http: { method: "POST", path: "/push/devices/forget" } },
  }),
  test: op({
    scope: "app",
    kind: "write",
    person: true,
    secret: ["endpoint"],
    input: Type.Object({ endpoint: Type.String({ maxLength: 2048 }) }),
    output: Type.Object({ sent: Type.Boolean() }),
    description: "Send a browser of one's own a notification that says they work",
    doors: { http: { method: "POST", path: "/push/test" } },
  }),
  /**
   * Whether one of the caller's tabs (`holder`, a name the tab makes up) is in front of them:
   * shown and focused. While one says so (for 45 seconds after it last did) their threads push
   * nothing to their devices. Nothing is kept for someone with no device: `devices` says so.
   */
  attention: op({
    scope: "app",
    kind: "write",
    person: true,
    audit: false,
    input: Type.Object({ looking: Type.Boolean(), holder: Type.String({ minLength: 1, maxLength: 64 }) }),
    output: Type.Object({ devices: Type.Boolean() }),
    description: "Say whether a tab of the caller's is in front of them",
    doors: { http: { method: "POST", path: "/push/attention" } },
  }),
})

/** An upload of a person's waiting for its message, as it is kept. */
export type UploadAbout = { size: number; contentType: string | null; uploadedAt: number }

/**
 * What a person attaches, uploaded before the message that carries it: a place to post the
 * bytes to (`POST /api/v1/uploads/<id>?...`, signed for that one upload), and the caller's own
 * uploads by id until the message goes. Each is the caller's alone.
 */
export const uploads = contract("uploads", {
  /** A place to post one upload of at most `size` bytes to, good for ten minutes. */
  place: op({
    scope: "app",
    kind: "write",
    person: true,
    audit: false,
    input: Type.Object({ size: Type.Integer({ minimum: 1 }) }),
    output: Type.Object({ id: Type.String(), url: Type.String(), expiresAt: Type.Number() }),
    description: "A place to upload a file to before the message that carries it",
  }),
  about: op({
    scope: "app",
    audit: false,
    input: Type.Object({ id: Type.String() }),
    output: Type.Object({ upload: Type.Union([Type.Unsafe<UploadAbout>(Type.Any()), Type.Null()]) }),
    description: "An upload of the caller's, or null",
  }),
  /** An upload with its bytes in base64: for a picture, which a message carries whole. */
  read: op({
    scope: "app",
    audit: false,
    input: Type.Object({ id: Type.String() }),
    output: Type.Object({
      upload: Type.Union([Type.Unsafe<UploadAbout & { data: string }>(Type.Any()), Type.Null()]),
    }),
    description: "An upload of the caller's with its bytes, or null",
  }),
  delete: op({
    scope: "app",
    kind: "write",
    audit: false,
    input: Type.Object({ id: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Forget an upload of the caller's",
  }),
})

export type StoredAuditRecord = AuditRecord & { id: number }

export const audit = contract("audit", {
  list: op({
    scope: "workspace",
    allow: "admin",
    input: Type.Object({
      workspaceId: Type.String(),
      before: Type.Optional(Type.Number()),
      limit: Type.Optional(Type.Number()),
      threadId: Type.Optional(Type.String()),
    }),
    output: shaped<{ records: StoredAuditRecord[] }>(),
    description: "Who did what in this workspace, through which door and which plugins",
    doors: { http: { method: "GET", path: "/audit" } },
  }),
  /**
   * What takes stored values out of a line before it is kept: asked for a masker, which is
   * then given the line's input and its detail. Whatever keeps credentials provides it, in a
   * thread for all that the thread could come to hold and in a workspace for the workspace's
   * own store. Fields a contract marks `secret` never get this far: the kernel has already
   * written "[secret]" in their place, for an operation of any scope.
   */
  mask: service<() => Promise<(text: string) => string>>({
    description: "Replaces stored values in a line of the audit log with their names",
  }),
})

export type InstalledPlugin = {
  manifest: Manifest
  /** Where it came from: compiled into the deployment, or installed by the workspace. */
  source: "builtin" | "workspace" | "repository"
  /** Whether it runs here, all things considered. */
  enabled: boolean
  /** A core plugin cannot be switched off. */
  core: boolean
  /** Whether it is on where nobody has said. */
  default: boolean
  /** What was chosen at this level, or null where nothing was. */
  setting: boolean | null
}

export const plugins = contract("plugins", {
  list: op({
    scope: "workspace",
    input: Type.Object({ workspaceId: Type.Optional(Type.String()) }),
    output: shaped<{ plugins: InstalledPlugin[] }>(),
    description: "The deployment's plugins, and which of them run in this workspace",
    doors: { http: { method: "GET", path: "/plugins" } },
  }),
  setEnabled: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({
      workspaceId: Type.Optional(Type.String()),
      pluginId: Type.String(),
      /** On, off, or null to go back to the plugin's own default. */
      enabled: Type.Union([Type.Boolean(), Type.Null()]),
    }),
    output: shaped<{ plugins: InstalledPlugin[] }>(),
    description:
      "Switch a plugin on or off: for a team by its admins, and in a personal workspace for the threads that person starts anywhere",
    doors: { http: { method: "PUT", path: "/plugins/:pluginId/enabled" } },
  }),
  inspect: op({
    scope: "workspace",
    input: WorkspaceId,
    output: shaped<KernelInspection>(),
    description: "Every operation, hook, slot and live value of a workspace's kernel, and whose",
    doors: { http: { method: "GET", path: "/plugins/kernel" } },
  }),
})

/**
 * A row a plugin's entry becomes in a thread's timeline: a template the host draws. Keyed by
 * the entry's kind, `<plugin id>.<kind>`.
 */
export type TimelineRow = {
  kind: string
  render(data: unknown): {
    title: string
    detail?: string
    status?: "pending" | "done" | "error"
    fields?: { label: string; value: string }[]
  }
}

export const timeline = contract("timeline", {
  row: slot<TimelineRow>({ key: "kind", description: "How a plugin's own entries are shown" }),
})

type Stop = () => void

/**
 * What a thread's host asks its plugins for. Each is a slot in the thread's own kernel, so the
 * thread itself knows no feature: where its tools run, what it is working on and what it is
 * waiting on a person for are each some plugin's to say.
 */
export const threadHost = contract("threadHost", {
  /** Builds the place a tool call runs: files and a shell on some machine. */
  environment: service<
    (
      target: { threadId: string; cwd: string | undefined },
      context: Context,
    ) => ExecutionEnv | undefined | Promise<ExecutionEnv | undefined>
  >({ description: "Where a thread's tools run" }),
  /**
   * What the thread's runs sign in to a model provider with, beyond the deployment's own key.
   * Asked before every request to a model, so a sign-in that changed is felt by the next one.
   */
  modelAccess: service<{
    /** The providers a sign-in can make available, for the thread's model catalog. */
    providers(): readonly Provider[]
    /**
     * The credential a request to this provider is made with now, or none: then the
     * deployment's key is used if it has one for the provider, and otherwise the request fails
     * with `missing`, which says in the thread whose sign-in is not there.
     */
    resolve(
      providerId: string,
      signal?: AbortSignal,
    ): Promise<{ credential?: Credential; missing: string }>
  }>({ description: "What a thread's runs sign in to model providers with" }),
  /** The thread's list of resources, and word when it changes. */
  resources: service<{
    list(): Promise<Resource[]>
    watch(listener: () => void): Promise<Stop>
  }>({ description: "What a thread is working on" }),
  /** What the thread's agent has planned, and what becomes of it as the thread goes on. */
  plans: service<{
    list(): Promise<StoredPlan[]>
    watch(listener: () => void): Promise<Stop>
    /** Mark an active proposed plan completed and return it. Null if it is not one. */
    implement(planId: string): Promise<(StoredPlan & { kind: "proposed" }) | null>
  }>({ description: "The thread's proposed plans and to-do lists" }),
  /** The pages pinned beside the thread, and word when they change. */
  panels: service<{
    list(): Promise<ThreadPanel[]>
    watch(listener: () => void): Promise<Stop>
  }>({ description: "The pages an agent pinned beside a thread" }),
  /**
   * The tools that are not to be offered to the model, by name. Asked before each message is
   * handed to the agent, so a rule that changed holds from the next one.
   */
  withheld: slot<{ list(): Promise<string[]> }>({
    description: "The tools a thread's model is not offered",
  }),
  /** Requests that wait for a person, and word when they change. */
  requests: slot<{
    id: string
    list(): Promise<PendingRequest[]>
    watch(listener: () => void): Promise<Stop>
  }>({ key: "id", description: "What a thread is waiting on a person for" }),
})
