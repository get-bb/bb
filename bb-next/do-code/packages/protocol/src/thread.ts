import type { ThinkingLevel } from "./agent.ts";
import { type ChatEvent, type ChatState, type Json, reduceChat } from "./chat.ts";
import type { ThreadFacts } from "./facts.ts";
import type { InteractionMode, Plan } from "./modes.ts";
import type { Presence } from "./workspace.ts";

/**
 * What a thread is doing, as the sidebar says it. `waiting` is for a person: an approval, a
 * question, a secret. `error` is a run that ended in a failure nobody has answered yet.
 */
export type ThreadStatus = "idle" | "working" | "waiting" | "error";

/**
 * `chat` is one people write in. `sub` was started by another thread and reports back to it.
 * `schedule` is a run that an automation started. Only a `chat` is written in by people.
 */
export type ThreadKind = "chat" | "sub" | "schedule";

/** A thread as a list shows it. The last two fields are the signed-in person's own. */
/** What a person is in a thread, beyond a member of its workspace who may read it. */
export type ThreadPart = "owner" | "collaborator" | "watcher";

/**
 * What one person keeps about one thread: what they are in it, and where it sits in their own
 * inbox. Changing it changes their list and nobody else's.
 */
export type ThreadViewer = {
  /** Null for a member who is only reading. */
  role: ThreadPart | null;
  /** When it came into their inbox: they started it, pressed Watch, or wrote in it. */
  inboxAt: number | null;
  pinnedAt: number | null;
  /** Where it sits among their pinned threads, and among their active ones. Opaque keys. */
  pinOrderKey: string | null;
  activeOrderKey: string | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  lastSnoozeWakeAt: number | null;
  /** When they settled it for themselves, and when they last brought it back. */
  settledAt: number | null;
  unsettledAt: number | null;
  /** When they last looked. Null if they never have, or marked it unread. */
  visitedAt: number | null;
};

/** The row of someone who has none. */
export const NO_VIEWER: ThreadViewer = {
  role: null,
  inboxAt: null,
  pinnedAt: null,
  pinOrderKey: null,
  activeOrderKey: null,
  snoozedUntil: null,
  snoozedAt: null,
  lastSnoozeWakeAt: null,
  settledAt: null,
  unsettledAt: null,
  visitedAt: null,
};

/** What a workspace has chosen for all its threads. */
export type WorkspaceSettings = {
  /** A thread nobody has written in for this many days settles by itself. Null: never. */
  autoSettleAfterDays: number | null;
  /** Settle a thread when its pull request is merged. */
  autoSettleOnMerge: boolean;
};

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  autoSettleAfterDays: 3,
  autoSettleOnMerge: true,
};

export type ThreadSummary = {
  id: string;
  workspaceId: string;
  title: string;
  kind: ThreadKind;
  status: ThreadStatus;
  /** Only the person who started it can see it. */
  private: boolean;
  /** The person who started it. Null for one a schedule or another thread started. */
  createdBy: string | null;
  /**
   * Whose thread it is: whoever started it, or for one a thread started, its parent's owner.
   * Null for one that nobody stands behind.
   */
  ownerId: string | null;
  /** The owner's name, for a list that says whose each thread is. */
  ownerName?: string | null;
  /**
   * When the thread itself was settled, which everyone sees: its owner settled it, or it
   * settled by itself. What one person settled for themselves is in `viewer`.
   */
  settledAt: number | null;
  settledBy: "owner" | "auto" | null;
  /** When it was set never to settle by itself, if it was. */
  autoSettleDisabledAt: number | null;
  /**
   * The signed-in person's own row for the thread. Absent where the answer is not about one
   * person: an event told to everyone, a call the host made.
   */
  viewer?: ThreadViewer;
  /** The person it is answering: whoever wrote last. */
  answering: string | null;
  /** The thread that started this one. */
  parentId: string | null;
  /** The place it mainly works in, by name. Null until it has settled on one. */
  place: string | null;
  /** `provider/model` it runs on. */
  model: string;
  thinking: ThinkingLevel;
  /** Whether its agent is planning or doing. */
  interactionMode: InteractionMode;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  /**
   * What the thread last said of itself: its latest run, what it waits on, its latest message,
   * its queue. Absent until the thread has told the directory anything.
   */
  facts?: ThreadFacts;
  /** Whether something happened here since this person last looked. */
  unread: boolean;
  /**
   * When this person last looked, null if they never have. A thread view draws its "new" line
   * above what arrived after this. Left out where the answer is not about one person.
   */
  lastReadAt?: number | null;
  /** When this person pinned it, if they did. */
  pinnedAt: number | null;
};

/**
 * Something a thread is working on: a machine, a folder, a git worktree, a command left
 * running, a pull request, or whatever else a plugin defines a kind for. The list is the
 * thread's own, the same for everyone in it, and what a person can see of the work comes from it.
 */
export type Resource = {
  id: string;
  /** The kind, which says how it is shown, what is derived from it and what can be done to it. */
  kind: string;
  /**
   * `owned` was made by this thread and is cleaned up when the thread is archived, after asking.
   * `referenced` was found and is left alone.
   */
  ownership: "owned" | "referenced";
  title: string;
  /** A line under the title: a path, a branch, a command. */
  detail?: string;
  /** What the kind needs to find it again: a machine's id, a path, a branch and its base. */
  data: Json;
  /** What its kind last derived from it: up or asleep, ahead and behind, running or ended. */
  state?: Json;
  /** Who put it on the list. */
  addedBy: { type: "agent" | "tool" | "user"; id?: string };
  addedAt: number;
};

/**
 * A page the agent pinned beside the thread: a table that fills in, a checklist, a small tool
 * for the work at hand. The set is the thread's own, the same for everyone in it. The page
 * itself is not here: it is fetched by id, and fetched again when `updatedAt` moves.
 */
export type ThreadPanel = {
  /** The agent's own name for it, which it updates and closes it by. */
  id: string;
  title: string;
  /** How large the page is, in bytes. */
  bytes: number;
  openedAt: number;
  updatedAt: number;
  /** The tool call that last wrote it, which is a row of the thread's timeline. */
  by: { type: "agent"; toolCallId: string };
};

/** Something a thread is waiting on a person for, drawn above the message box. */
export type PendingRequest = {
  id: string;
  /** The plugin that asked. */
  plugin: string;
  /** What kind of request it is, which says how it is drawn: `approval`, `question`, `secret`. */
  kind: string;
  title: string;
  detail?: string;
  /** What the form needs, by its kind. */
  data?: Json;
  /** The choices a person has, drawn as buttons. */
  actions?: { id: string; label: string; tone?: "primary" | "danger" }[];
  /**
   * A page of another site the person opens to answer it, such as a service's sign-in, drawn as
   * the main button. The request is settled by the plugin once they have finished there.
   */
  link?: { url: string; label: string };
  /**
   * The operation that takes the answer, by name. It is called with the thread's id, the
   * request's id and the id of the action chosen: `{ threadId, requestId, action }`.
   */
  answer?: string;
  /**
   * The thread that asked, where that is a sub-thread of the one this is listed on. A
   * sub-thread's requests are listed on the thread that started it, where the people are, and
   * answered in the sub-thread: the operation is called with this as its `threadId`.
   */
  threadId?: string;
  /** The title of the sub-thread that asked, to say whose request it is. */
  from?: string;
  createdAt: number;
};

/** What a thread's info sidebar shows above its resources. */
export type ThreadInfo = {
  id: string;
  workspaceId: string;
  title: string;
  kind: ThreadKind;
  private: boolean;
  createdBy: string | null;
  answering: string | null;
  parentId: string | null;
  model: string;
  thinking: ThinkingLevel;
  interactionMode: InteractionMode;
  createdAt: number;
  /** The plugins this thread's agent runs with, by id. */
  plugins: string[];
};

/** Everything a client needs to draw one thread. */
export type ThreadState = ChatState & {
  info: ThreadInfo;
  status: ThreadStatus;
  resources: Resource[];
  requests: PendingRequest[];
  /** What its agent has planned, oldest first: proposed plans and to-do lists. */
  plans: Plan[];
  /** The pages pinned beside the thread, in the order they were opened. */
  panels: ThreadPanel[];
};

/**
 * One change to a thread. A stream starts with `snapshot`; a client that reconnects gets a fresh
 * one, so events never need replaying.
 */
export type ThreadEvent =
  /** The whole thread; or, where messages went (a compaction, a reset), its chat alone. */
  | { type: "snapshot"; state: ThreadState | ChatState }
  | Exclude<ChatEvent, { type: "snapshot" }>
  | { type: "info"; info: ThreadInfo }
  | { type: "status"; status: ThreadStatus }
  | { type: "resources"; resources: Resource[] }
  | { type: "requests"; requests: PendingRequest[] }
  | { type: "plans"; plans: Plan[] }
  /** A panel was opened, closed, or its page or title changed. */
  | { type: "panels"; panels: ThreadPanel[] }
  /**
   * The last frame of a stream that ends because the person following may no longer read the
   * thread: it was made private, or they were taken out of it or of its workspace. Asking again
   * is answered as for a thread that is not there.
   */
  | { type: "closed"; reason: "access" };

/**
 * What `alive` promises. While a thread is busy, its backend sends something on the thread's
 * topic at least every `THREAD_ALIVE_MS`: an item of the thread, or `alive` when it has sent
 * nothing else for that long. It does so whatever else is on its way: an item the platform is
 * slow to take does not hold `alive` back. Each `alive` is given `THREAD_ALIVE_MS` to be taken,
 * and the next goes anyway. The one time a busy thread says nothing longer is while who may read
 * it is changing: from before the change until the platform has ended the subscriptions of those
 * who lost it (a moment; as long as the platform refuses, if it does). A private thread goes
 * quiet rather than tell someone it is busy who may no longer know.
 *
 * The platform does not tell a page that an app's backend stopped. So a page that hears nothing
 * at all from a busy thread for `THREAD_AWAY_MS` takes its backend to be away.
 */
export const THREAD_ALIVE_MS = 1_000;

/**
 * The longest a busy thread's topic is quiet while its backend is well, as its backend sends: an
 * `alive` is due `THREAD_ALIVE_MS` after the last thing sent, and the backend looks whether one
 * is due every quarter of that.
 */
export const THREAD_QUIET_MS = THREAD_ALIVE_MS * 1.25;

/**
 * How long a page lets a busy thread be quiet before it says the backend is away: three times
 * the longest a well backend is quiet, for the platform to carry what was sent and for a page's
 * timers to be late. Above `THREAD_QUIET_MS` by construction; a page takes it from here.
 */
export const THREAD_AWAY_MS = THREAD_QUIET_MS * 3;

/**
 * What a thread's `thread` topic carries (bb next): its events, and `reread` where an event was
 * too large to publish, could not be, or a new view of the thread began. A page that hears
 * `reread` reads `threads.state` again. `alive` changes nothing: a busy thread's backend says it
 * is there (`THREAD_ALIVE_MS`). It is not numbered: it carries the mark of the last item
 * numbered, which may still be on its way, and is never placed (`placeThreadItem` skips it).
 */
export type ThreadTopicEvent =
  | Exclude<ThreadEvent, { type: "closed" }>
  | { type: "reread" }
  | { type: "alive" };

/**
 * Where an item of a thread's `thread` topic stands, numbered by the backend, not by the
 * platform. `generation` names the publisher that said it: a new one each time the thread's
 * actor is loaded. `seq` counts that publisher's items from 1, each one more than the one before,
 * whether or not it reached the platform.
 */
export type ThreadMark = { generation: string; seq: number };

/**
 * What a thread's `thread` topic carries: each event with where it stands, in the event itself
 * (bb next wants every item of a topic to be an object with its own `type`). `reduceThread`
 * applies an item as the event it is: it does not look at `at`.
 */
export type ThreadTopicItem = ThreadTopicEvent & { at: ThreadMark };

/**
 * What `threads.state` answers: the thread as of the topic's item `at` (everything up to it
 * included, nothing after it). A person's page is always given `at`, or the error `Unavailable`
 * while the thread's publisher is starting (read again in a moment). `at` is null only for a
 * thread's own code, which reads the thread as it is now.
 */
export type ThreadStateAt = ThreadState & { at: ThreadMark | null };

/**
 * What a page does with an item of a thread's topic, given where the state it holds stands:
 * `skip` it (the state has it already), `apply` it with `reduceThread` (it is the next one), or
 * `reread` the state, for a `reread` item, an item of another generation (the thread's actor was
 * loaded again) or one after a gap (an item that never reached the page).
 */
export function placeThreadItem(
  held: ThreadMark,
  item: ThreadTopicItem,
): "skip" | "apply" | "reread" {
  // Not an item of the thread's: it neither reads again nor opens a gap.
  if (item.type === "alive") return "skip";
  if (item.at.generation !== held.generation) return "reread";
  if (item.at.seq <= held.seq) return "skip";
  if (item.at.seq !== held.seq + 1 || item.type === "reread") return "reread";
  return "apply";
}

/** What a workspace's socket tells every open tab. */
export type WorkspaceEvent =
  /** Everyone who is here, one entry for each thread a person has open. */
  | { type: "presence"; here: Presence[] }
  /** A thread was made or changed, as far as a list shows it. Without per-person fields. */
  | {
      type: "thread";
      thread: Omit<ThreadSummary, "unread" | "pinnedAt" | "lastReadAt" | "viewer">;
    }
  /**
   * The person's own row for a thread changed. Told to that person's tabs alone, in the
   * thread's workspace.
   */
  | { type: "thread.viewer"; threadId: string; viewer: ThreadViewer }
  | { type: "thread.deleted"; threadId: string }
  /** What an operation returns, or a live value, has changed. Whoever shows it asks again. */
  | { type: "changed"; name: string }
  /** A live value, pushed. */
  | { type: "live"; name: string; value: Json }
  /** An event a plugin emitted. */
  | { type: "event"; name: string; payload: Json }
  /**
   * Events were lost on the way (the platform was slow and too many waited): read every list
   * again, as after a reconnect. Only on bb next's `member` topic.
   */
  | { type: "reread" };

export type CreateThreadRequest = {
  /** The thread's id, where the client mints it: 1 to 128 characters of `A-Z a-z 0-9 _ . -`. */
  id?: string;
  /** The workspace to start it in. Absent: the person's own. */
  workspaceId?: string;
  /** The first message. Absent: an empty thread. */
  text?: string;
  /** `provider/model`. Absent: the person's default, else the deployment's. */
  model?: string;
  thinking?: ThinkingLevel;
  /** Absent: doing rather than planning. */
  interactionMode?: InteractionMode;
  private?: boolean;
  /** Identifies this request, so that sending it twice starts one thread. */
  requestId?: string;
};

/**
 * Apply one event of a thread's stream. Returns a new state and never mutates `state`, so it
 * works as a React reducer. Before the first snapshot there is no state, and events are ignored.
 *
 * A thread's own snapshot replaces the state. A snapshot of its chat alone (`diffChat` sends one
 * where messages went: a compaction, a reset) replaces what the chat holds and keeps the rest.
 */
export function reduceThread(
  state: ThreadState | undefined,
  event: ThreadEvent,
): ThreadState | undefined {
  if (event.type === "snapshot") {
    if ("info" in event.state) return event.state;
    return state === undefined ? undefined : { ...state, ...(event.state as ChatState) };
  }
  if (state === undefined) return undefined;
  switch (event.type) {
    case "info":
      return { ...state, info: event.info };
    case "status":
      return { ...state, status: event.status };
    case "resources":
      return { ...state, resources: event.resources };
    case "requests":
      return { ...state, requests: event.requests };
    case "plans":
      return { ...state, plans: event.plans };
    case "panels":
      return { ...state, panels: event.panels };
    // The stream is over; what was last known of the thread is not changed by that.
    case "closed":
      return state;
    default:
      return { ...state, ...reduceChat(state, event) };
  }
}
