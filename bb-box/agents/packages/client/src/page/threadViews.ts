// A thread's view as the web app draws it: the thread the page follows itself (`@bb-box/agents-client`'s
// `createThreads`, its `ThreadState` from the thread's socket) with what the page remembers of it
// (the ids a live message was first seen under, the queued messages it showed, the requests it
// saw answered), its runs and the order it heard of its messages in, drawn once per change at
// most every 60 ms while text streams (DESIGN.md, "Translating a thread").
import type {
  ThreadEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import type { ThreadRows } from "../threadRows.ts";
import type { ThreadPast, Threads, ThreadView } from "../thread.ts";
import type { ThreadRuns } from "../runs.ts";
import {
  heardMessagesOf,
  keepHeardOrder,
  latestUserMessageOf,
  type HeardMessage,
} from "../heard.ts";
import {
  aliasOf,
  applyThreadEvent,
  clearAliases,
  createIdAliases,
  threadRunsOfAliases,
  type AnsweredRequest,
  type IdAliases,
} from "./aliases.ts";

/** How a followed thread stands: `EnvironmentThreadStatus` in the web app (`model/state/threadState.ts`). */
export type FollowedThreadStatus =
  | "empty"
  | "cached"
  | "synchronizing"
  | "live"
  | "deleted";

export type FollowedThread = {
  /**
   * The thread's own state, which the views draw from. Undefined until one is held; held with
   * its summary and runs, of the same moment.
   */
  readonly state: ThreadState | undefined;
  /** The thread's summary. */
  readonly summary: ThreadSummary | undefined;
  /**
   * The id a message's entities are known by: the one a live message was first seen under,
   * which it keeps once it is final (`IdAliases`). What `runsOf` names a reply's run by.
   */
  readonly idOf: (messageId: string) => string;
  /**
   * The thread's runs, as its views name them (`threadRunsOf`, with the queued messages
   * this page showed that left the queue undelivered). Undefined until a state is held.
   */
  readonly runs: ThreadRuns | undefined;
  /**
   * The requests that were pending while this page had the thread open and no longer are, by
   * id, with what this person answered (`IdAliases.answered`). The same map while none changed.
   */
  readonly answered: ReadonlyMap<string, AnsweredRequest>;
  /**
   * The person's latest message, as this page heard of them (`keepHeardOrder`: a message queued
   * during a run is the latest, though the thread lists it before the run's). Null with none.
   */
  readonly latestUserMessage: HeardMessage | null;
  /** How many messages the thread's view says: the person's, each text of a reply, the queued. */
  readonly messageCount: number;
  readonly status: FollowedThreadStatus;
  readonly error: string | null;
  /**
   * The pages of the thread's past read so far (`Threads.loadPast`), which the web app draws
   * before the thread's own rows.
   */
  readonly past: ThreadPast;
};

const NO_PAST: ThreadPast = {
  pages: [],
  more: false,
  loading: false,
  error: null,
};

const NONE_ANSWERED: ReadonlyMap<string, AnsweredRequest> = new Map();

/** The answered requests now, as the map given before while none changed. */
const answeredNow = (
  before: ReadonlyMap<string, AnsweredRequest>,
  now: ReadonlyMap<string, AnsweredRequest>,
): ReadonlyMap<string, AnsweredRequest> => {
  if (
    before.size === now.size &&
    [...now].every(([id, answered]) => before.get(id) === answered)
  )
    return before;
  return now.size === 0 ? NONE_ANSWERED : new Map(now);
};

const EMPTY: FollowedThread = {
  state: undefined,
  summary: undefined,
  idOf: (id) => id,
  runs: undefined,
  answered: NONE_ANSWERED,
  latestUserMessage: null,
  messageCount: 0,
  status: "empty",
  error: null,
  past: NO_PAST,
};

/** A thread's state with what its rows are made from (`FollowedThread`'s). */
export type WholeChat = Pick<FollowedThread, "idOf" | "answered"> & {
  readonly state: ThreadState;
  readonly summary: ThreadSummary;
  readonly runs: ThreadRuns;
};

export type LoadEarlierResult =
  | { _tag: "loaded" }
  | { _tag: "noop" }
  | { _tag: "busy" }
  | { _tag: "error"; message: string };

/** While text streams, at most one drawing in this long. */
const COALESCE_MS = 60;
/**
 * How long a message that begins a run is kept back for the thread to say that it is at work.
 * A thread says a message that was sent and the run it begins as two events of one commit: the
 * message, then `busy`. Between the two its state is a thread at rest whose last message has
 * no answer, and of that the view can only say a run that is over. Drawn as it was
 * heard, the web app took that for the server's answer to the send, let go of its own
 * "sending" and drew the thread at rest, "Working" and "Thinking" gone and Send in the
 * composer, until the `busy` came, for a tenth of a second at every send (test/threads.test.ts,
 * "a message that begins a run"). So the message is said together with its run. Past this long
 * it is said as it is: a thread that never says it is at work has a message nobody answered.
 */
export const RUN_BEGINS_WITHIN_MS = 2_000;

export type ThreadViewsOptions = {
  threads: Threads;
  rows: ThreadRows;
  runBeginsWithinMs?: number;
  /** Told what happened in an open thread that may have changed its repository (`Looks`). */
  work?(threadId: string): void;
};

type Listener = (thread: FollowedThread) => void;

type Open = {
  readonly threadId: string;
  readonly aliases: IdAliases;
  readonly idOf: (messageId: string) => string;
  readonly listeners: Set<Listener>;
  current: FollowedThread;
  stopFollowing: () => void;
  stopReading: () => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  flushedAt: number;
  /** How many messages the state held at the last event. */
  count: number;
  /** The message whose run the thread has yet to say, and until when that is waited for. */
  unbegun: { messageId: string; until: number } | undefined;
  /** The thread's messages in the order this page heard of them (`keepHeardOrder`). */
  heard: readonly HeardMessage[] | undefined;
};

export type ThreadViews = ReturnType<typeof createThreadViews>;

export function createThreadViews(options: ThreadViewsOptions) {
  const { threads, rows } = options;
  const runBeginsWithin = options.runBeginsWithinMs ?? RUN_BEGINS_WITHIN_MS;
  const open = new Map<string, Open>();

  const tell = (entry: Open) => {
    for (const listener of [...entry.listeners]) listener(entry.current);
  };

  const statusOf = (view: ThreadView | undefined): FollowedThreadStatus =>
    view === undefined
      ? "empty"
      : view.status === "gone"
        ? "deleted"
        : view.status === "live"
          ? "live"
          : view.state === undefined
            ? "empty"
            : "synchronizing";

  const flush = (entry: Open) => {
    clearTimeout(entry.timer);
    entry.timer = undefined;
    const view = threads.view(entry.threadId);
    const summary = rows.get(entry.threadId);
    const state = view?.state;
    const status = statusOf(view);
    if (status === "deleted") {
      // Gone, or no longer theirs: nothing the page remembered of it stays either.
      clearAliases(entry.aliases);
      entry.heard = undefined;
      entry.unbegun = undefined;
      entry.count = 0;
    }
    if (state === undefined || summary === undefined || status === "deleted") {
      const next: FollowedThread =
        status === "deleted"
          ? { ...EMPTY, status }
          : {
              ...entry.current,
              status:
                entry.current.state === undefined
                  ? status
                  : entry.current.status,
            };
      if (
        next.status !== entry.current.status ||
        next.state !== entry.current.state
      ) {
        entry.current = next;
        tell(entry);
      }
      return;
    }
    if (entry.unbegun !== undefined) {
      // Nothing is said meanwhile, whatever else changes: the thread at work, or anything said
      // after the message, is what ends the wait.
      const wait = entry.unbegun.until - Date.now();
      if (
        !state.busy &&
        state.messages.at(-1)?.id === entry.unbegun.messageId &&
        wait > 0
      ) {
        entry.timer = setTimeout(() => flush(entry), wait);
        return;
      }
      entry.unbegun = undefined;
    }
    entry.flushedAt = Date.now();
    const runs = threadRunsOfAliases(state, summary, entry.aliases);
    const heard = keepHeardOrder(
      entry.heard,
      heardMessagesOf(state, runs, {
        createdAt: summary.createdAt,
        idOf: entry.idOf,
      }),
    );
    entry.heard = heard;
    entry.current = {
      state,
      summary,
      idOf: entry.idOf,
      runs,
      answered: answeredNow(entry.current.answered, entry.aliases.answered),
      latestUserMessage: latestUserMessageOf(heard),
      messageCount: heard.length,
      status,
      error: view!.error,
      past: view!.past,
    };
    tell(entry);
  };

  /** Streaming text is gathered; anything else (a run ending, a request) is drawn at once. */
  const schedule = (entry: Open, urgent: boolean) => {
    const wait = entry.flushedAt + COALESCE_MS - Date.now();
    // While a message waits for its run the timer is that wait's, and `flush` keeps it.
    if (urgent || wait <= 0 || entry.unbegun !== undefined) flush(entry);
    else entry.timer ??= setTimeout(() => flush(entry), wait);
  };

  const heard = (
    entry: Open,
    view: ThreadView,
    event: ThreadEvent | undefined,
  ) => {
    if (event === undefined) {
      schedule(entry, true);
      return;
    }
    applyThreadEvent(entry.aliases, event, Date.now());
    const state = view.state;
    // A message that begins a run, heard before its run (`RUN_BEGINS_WITHIN_MS`).
    if (
      event.type === "message" &&
      event.message.role === "user" &&
      state !== undefined &&
      !state.busy &&
      state.messages.length > entry.count
    ) {
      entry.unbegun = {
        messageId: event.message.id,
        until: Date.now() + runBeginsWithin,
      };
    }
    entry.count = state?.messages.length ?? 0;
    schedule(entry, event.type !== "message");
    // A tool call that ended, a run that came to rest and a change to what the thread works on
    // are when its repository may have changed.
    if (
      (event.type === "tool" &&
        (event.status === "done" || event.status === "error")) ||
      (event.type === "busy" && !event.busy) ||
      event.type === "resources"
    ) {
      options.work?.(entry.threadId);
    }
  };

  const stopHearingRows = rows.onPut((threadId) => {
    const entry = open.get(threadId);
    if (entry !== undefined) schedule(entry, true);
  });

  return {
    /**
     * Follow a thread's view: `listener` is told it now and whenever it changes, until the
     * returned function is called. The thread's socket is open while anyone follows it.
     */
    follow(threadId: string, listener: Listener): () => void {
      let entry = open.get(threadId);
      if (entry === undefined) {
        const aliases = createIdAliases();
        const made: Open = {
          threadId,
          aliases,
          idOf: (id) => aliasOf(aliases, id),
          listeners: new Set(),
          current: EMPTY,
          stopFollowing: () => {},
          stopReading: () => {},
          timer: undefined,
          flushedAt: 0,
          count: 0,
          unbegun: undefined,
          heard: undefined,
        };
        entry = made;
        open.set(threadId, made);
        // Its row is kept while it is open here, though it is not in the inbox (a teammate's).
        made.stopReading = rows.read(threadId);
        // A thread whose row is not known yet is asked for: a teammate's, or a new one. Not once
        // its following was refused: that refusal says it is not theirs (asked once, not twice).
        if (rows.get(threadId) === undefined) {
          void rows
            .listed()
            .then(() =>
              rows.get(threadId) === undefined &&
              threads.view(threadId)?.status !== "gone"
                ? rows.refresh(threadId)
                : true,
            )
            .catch(() => {});
        }
        made.stopFollowing = threads.follow(threadId, (view, event) =>
          heard(made, view, event),
        );
      }
      const held = entry;
      held.listeners.add(listener);
      listener(held.current);
      let following = true;
      return () => {
        if (!following) return;
        following = false;
        held.listeners.delete(listener);
        if (held.listeners.size > 0) return;
        clearTimeout(held.timer);
        open.delete(threadId);
        held.stopFollowing();
        held.stopReading();
      };
    },

    /**
     * Whether the thread's state is held here, followed or kept (a thread left a moment ago, or
     * read ahead): opened, it is shown at once.
     */
    held: (threadId: string): boolean =>
      threads.view(threadId)?.state !== undefined,

    /** The view now, of a thread followed here. */
    current: (threadId: string): FollowedThread | undefined =>
      open.get(threadId)?.current,

    /** The id aliases of a thread followed here, for answering its requests. */
    aliasesOf: (threadId: string): IdAliases | undefined =>
      open.get(threadId)?.aliases,

    /** Draw a followed thread again now (a request was answered: its item says so). */
    poke(threadId: string) {
      const entry = open.get(threadId);
      if (entry !== undefined) schedule(entry, true);
    },

    /** Read the next page of a followed thread's past (`Threads.loadPast`). */
    async loadPast(threadId: string): Promise<LoadEarlierResult> {
      const entry = open.get(threadId);
      if (entry === undefined || entry.current.state === undefined)
        return { _tag: "noop" };
      const result = await threads.loadPast(threadId);
      if (result === "loaded") {
        flush(entry);
        return { _tag: "loaded" };
      }
      if (result === "busy" || result === "noop") return { _tag: result };
      return { _tag: "error", message: result.error };
    },

    /**
     * The thread's state as it is now, with what its rows are made from: a tool call's whole
     * output, which the timeline leaves out past a size, is made from it.
     */
    async wholeChat(threadId: string): Promise<WholeChat | undefined> {
      const summary = rows.get(threadId);
      if (summary === undefined) return undefined;
      const state = await threads.state(threadId);
      const aliases = open.get(threadId)?.aliases;
      return {
        state,
        summary,
        idOf: (id) => aliasOf(aliases, id),
        runs: threadRunsOfAliases(state, summary, aliases),
        answered: aliases?.answered ?? NONE_ANSWERED,
      };
    },

    /** Stop the thread's run, or what it left running (`Threads.stop`). */
    stop: (threadId: string) => threads.stop(threadId),

    /** Read a sidebar thread before it is opened, if it still has a row when the read starts. */
    prefetch: (threadId: string) =>
      rows.get(threadId) === undefined
        ? Promise.resolve("skipped" as const)
        : threads.prefetch(threadId),

    close() {
      stopHearingRows();
      for (const entry of open.values()) {
        clearTimeout(entry.timer);
        entry.stopFollowing();
        entry.stopReading();
      }
      open.clear();
    },
  };
}
