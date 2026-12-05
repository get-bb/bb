// The threads a page has open, as Agents says them: each one's `ThreadState`, from a snapshot on
// its socket (`/api/v1/threads/:id/socket`) and every event after it, applied with `reduceThread`;
// what it said before its state begins, read a page at a time from `threads.history`; and the last
// state seen of a thread at rest, kept for the next visit. A thread's view draws from this
// (DESIGN.md, "Translating a thread").
import {
  reduceThread,
  type ChatMessage,
  type ThreadEvent,
  type ThreadState,
} from "@bb-box/agents-protocol";

/**
 * A thread's events from a snapshot on, as this person: a runtime gives this (in the page, the
 * thread's socket). Resolves with the events, which end when the thread lets go of them and
 * are let go of by ending the iteration or aborting `signal`, or with the status it was refused
 * with (404 or 403: gone, or not theirs to read; anything else: try again).
 */
export type ThreadEvents = (
  threadId: string,
  signal: AbortSignal,
) => Promise<AsyncIterable<ThreadEvent> | { status: number }>;

/**
 * `empty`: nothing is known of the thread yet. `cached`: what was kept of it (from an earlier
 * visit, read before it was opened, or held from a moment ago), not yet heard on its socket.
 * `live`: its socket gave a snapshot, and the page hears every change. `gone`: it is not there,
 * or not this person's to read.
 */
export type ThreadFollowStatus = "empty" | "cached" | "live" | "gone";

/**
 * What a thread said before its state begins: its context was compacted or started over, and
 * the rest is read from `threads.history`, newest page first. Each page is kept as it came,
 * oldest first within it; `pages` is oldest page first.
 */
export type ThreadPast = {
  readonly pages: readonly (readonly ChatMessage[])[];
  /** There is more to read (or the state begins with its past and none was read yet). */
  readonly more: boolean;
  readonly loading: boolean;
  readonly error: string | null;
};

export type ThreadView = {
  readonly state: ThreadState | undefined;
  readonly status: ThreadFollowStatus;
  /** Why the thread could not be read, while it could not; null otherwise. */
  readonly error: string | null;
  readonly past: ThreadPast;
};

/** Where the last state of a thread at rest is kept between visits. */
export type ThreadStorage = {
  load(threadId: string): Promise<ThreadState | undefined>;
  save(threadId: string, state: ThreadState): void;
  remove(threadId: string): void;
};

export type ThreadsOptions = {
  /**
   * Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`); one called off by
   * its `signal` rejects.
   */
  call(
    op: string,
    input: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  /** The status a refused call was answered with; undefined for one that got no answer at all. */
  statusOf(error: unknown): number | undefined;
  events: ThreadEvents;
  storage?: ThreadStorage;
  /**
   * Told once each time the person is found to no longer read a thread (its topic ended with
   * Forbidden, or it or a read of it was refused as gone or not theirs). What is held of it here
   * (its state, its past, what storage kept) is gone already; what is held elsewhere (its row,
   * its draft) is for the page to drop. Not told for a thread that could not be reached.
   */
  lost?(threadId: string): void;
  /** How long a thread nobody follows is kept in memory, to be shown at once when it is opened again. */
  keepMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
};

/**
 * Told the thread's view whenever it changes, and the event that changed it where one did (a
 * view that changed by itself, a page of its past or a status, has none).
 */
export type ThreadListener = (
  view: ThreadView,
  event: ThreadEvent | undefined,
) => void;

export type LoadPastResult = "loaded" | "noop" | "busy" | { error: string };

const KEEP_MS = 5 * 60_000;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;
/** How long after a thread at rest last changed it is kept in storage. */
const STORE_AFTER_MS = 1_000;
/** How many of the backend's pages one page of the past reads at most, to find one. */
const PAST_READS = 10;

const NO_PAST: ThreadPast = {
  pages: [],
  more: false,
  loading: false,
  error: null,
};

/**
 * Whether the thread said more than its state holds: its context was compacted or started over,
 * and what came before is read in pages of its history. The context then begins with the notice
 * that says so.
 */
export function hasPast(state: Pick<ThreadState, "messages">): boolean {
  const first = state.messages[0];
  return (
    first?.role === "notice" &&
    first.parts.some(
      (part) =>
        part.type === "notice" &&
        (part.kind === "compaction" || part.kind === "reset"),
    )
  );
}

/** What names the past a state begins with: its first message, where it has one. */
/** The longest a command's own text is shown as its name: past it the strip's Stop would be pushed under it. */
const COMMAND_LABEL_CHARS = 48;
const DESCRIPTION_LABEL_CHARS = 80;
const cut = (text: string, chars: number) =>
  text.length > chars ? `${text.slice(0, chars - 1).trimEnd()}…` : text;

/**
 * The commands a thread left running in the background and that are still running. The
 * commands plugin keeps each on the thread's list with what it last knew of it
 * (`plugins/commands`): its id as the agent names it, the command's first line, and what the
 * agent said it does. `label` is what a person is shown: those few words, or without them the
 * start of the command.
 */
export function runningCommandsOf(
  state: Pick<ThreadState, "resources">,
): { jobId: string; label: string }[] {
  return (state.resources ?? []).flatMap((one) => {
    if (one.kind !== "command") return [];
    const data = one.data as { jobId?: unknown; description?: unknown } | null;
    const status = (one.state as { status?: unknown } | null | undefined)
      ?.status;
    if (typeof data?.jobId !== "string" || status !== "running") return [];
    const described =
      typeof data.description === "string"
        ? data.description.replace(/\s+/g, " ").trim()
        : "";
    const label =
      described === ""
        ? cut(one.title.replace(/\s+/g, " ").trim(), COMMAND_LABEL_CHARS)
        : cut(described, DESCRIPTION_LABEL_CHARS);
    return [{ jobId: data.jobId, label }];
  });
}

const pastKeyOf = (state: ThreadState | undefined): string =>
  state !== undefined && hasPast(state) ? state.messages[0]!.id : "";

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

const sentence = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim() !== ""
    ? error.message
    : fallback;

type Entry = {
  view: ThreadView;
  listeners: Set<ThreadListener>;
  /** The socket being followed, while anyone follows the thread. */
  abort: AbortController | undefined;
  keep: ReturnType<typeof setTimeout> | undefined;
  store: ReturnType<typeof setTimeout> | undefined;
  /** Where the next page of the past begins (`threads.history`'s `before`); undefined: its newest. */
  before: string | undefined;
  pastKey: string;
  /** Read from storage, once, for a thread first seen with nothing of it in memory. */
  loading: Promise<void> | undefined;
  /** How many times access to it was lost: a read begun before is not taken after. */
  lostCount: number;
};

export type Threads = ReturnType<typeof createThreads>;

export function createThreads(options: ThreadsOptions) {
  const entries = new Map<string, Entry>();
  /** Told when nobody follows a thread any more (`whenLeft`). */
  const leaving = new Map<string, Set<() => void>>();
  const left = (threadId: string) => {
    const listeners = leaving.get(threadId);
    leaving.delete(threadId);
    for (const listener of listeners ?? []) listener();
  };
  /** Reads made ahead (`prefetch`) on their way, by thread, to be called off at a delete. */
  const ahead = new Map<string, Set<AbortController>>();
  /** Threads whose delete is on its way: nothing is read of them ahead meanwhile. */
  const deleting = new Map<string, number>();
  const keepMs = options.keepMs ?? KEEP_MS;
  const retryMin = options.retryMinMs ?? RETRY_MIN_MS;
  const retryMax = options.retryMaxMs ?? RETRY_MAX_MS;
  let closed = false;

  const entryOf = (threadId: string): Entry => {
    let entry = entries.get(threadId);
    if (entry === undefined) {
      entry = {
        view: { state: undefined, status: "empty", error: null, past: NO_PAST },
        listeners: new Set(),
        abort: undefined,
        keep: undefined,
        store: undefined,
        before: undefined,
        pastKey: "",
        loading: undefined,
        lostCount: 0,
      };
      entries.set(threadId, entry);
    }
    return entry;
  };

  const tell = (entry: Entry, event: ThreadEvent | undefined) => {
    for (const listener of [...entry.listeners]) listener(entry.view, event);
  };

  /** A new view, with its past started over where the state's past is another. */
  const setView = (
    entry: Entry,
    view: Partial<ThreadView>,
    event?: ThreadEvent,
  ) => {
    let next: ThreadView = { ...entry.view, ...view };
    const key = pastKeyOf(next.state);
    if (key !== entry.pastKey) {
      entry.pastKey = key;
      entry.before = undefined;
      next = {
        ...next,
        past: key === "" ? NO_PAST : { ...NO_PAST, more: true },
      };
    }
    entry.view = next;
    tell(entry, event);
  };

  /** Keep the state of a thread at rest, a moment after it last changed. */
  const keepStored = (threadId: string, entry: Entry) => {
    if (options.storage === undefined) return;
    clearTimeout(entry.store);
    entry.store = setTimeout(() => {
      entry.store = undefined;
      const { state, status } = entry.view;
      if (state === undefined || status !== "live" || state.busy) return;
      options.storage?.save(threadId, state);
    }, STORE_AFTER_MS);
  };

  /** Read what storage kept of a thread, where nothing of it is held yet. */
  const loadStored = (threadId: string, entry: Entry): Promise<void> => {
    if (options.storage === undefined || entry.view.state !== undefined)
      return Promise.resolve();
    const lostCount = entry.lostCount;
    entry.loading ??= options.storage
      .load(threadId)
      .then((state) => {
        if (
          state === undefined ||
          entry.view.state !== undefined ||
          entry.view.status === "gone"
        )
          return;
        if (entry.lostCount !== lostCount) return;
        setView(entry, { state, status: "cached" });
      })
      .catch(() => {});
    return entry.loading;
  };

  /** The thread is gone, or not theirs: what is held of it goes, here and in storage. */
  const gone = (threadId: string, entry: Entry) => {
    clearTimeout(entry.store);
    options.storage?.remove(threadId);
    setView(entry, { state: undefined, status: "gone", error: null });
  };

  /**
   * The person may no longer read the thread: the one way what is held of it goes. Its state,
   * its past and what storage kept go here, a read on its way is not taken, and the page is told
   * (`lost`), which drops its row and draft.
   */
  const lose = (threadId: string, entry: Entry) => {
    entry.lostCount += 1;
    entry.before = undefined;
    gone(threadId, entry);
    options.lost?.(threadId);
  };

  /** Follow the thread's events until `signal` is aborted. */
  const pump = async (threadId: string, entry: Entry, signal: AbortSignal) => {
    let delay = retryMin;
    let heard = false;
    while (!signal.aborted && !closed) {
      let opened: AsyncIterable<ThreadEvent> | { status: number };
      try {
        opened = await options.events(threadId, signal);
      } catch {
        opened = { status: 0 };
      }
      if (signal.aborted) return;
      if ("status" in opened) {
        const status = opened.status;
        if (status === 404 || status === 403) {
          // Gone, or no longer theirs: nothing of it stays.
          lose(threadId, entry);
          return;
        }
        if (status === 401) {
          // Signed out: the shell signs the frame out. A thread never heard is not there.
          if (!heard) gone(threadId, entry);
          return;
        }
      } else {
        try {
          for await (const event of opened) {
            if (signal.aborted) return;
            if (event.type === "closed") {
              // The person may no longer read the thread: nothing of it stays, and it is not
              // opened again.
              lose(threadId, entry);
              return;
            }
            const state = reduceThread(entry.view.state, event);
            if (event.type === "snapshot") {
              heard = true;
              delay = retryMin;
              setView(entry, { state, status: "live", error: null }, event);
            } else if (state !== entry.view.state) {
              setView(entry, { state }, event);
            } else continue;
            if (state !== undefined && !state.busy) keepStored(threadId, entry);
          }
        } catch {
          // The socket broke: opened again below.
        }
      }
      if (signal.aborted) return;
      // The thread's actor let go of the socket, or it could not be opened: the next one starts
      // from a fresh snapshot.
      await sleep(delay, signal);
      delay = Math.min(delay * 2, retryMax);
    }
  };

  const release = (threadId: string, entry: Entry) => {
    if (entry.listeners.size > 0) return;
    left(threadId);
    entry.abort?.abort();
    entry.abort = undefined;
    clearTimeout(entry.keep);
    // Kept a while, to be shown at once if opened again; heard again from a snapshot then.
    if (entry.view.status === "live") {
      if (entry.store !== undefined) {
        clearTimeout(entry.store);
        entry.store = undefined;
        const { state } = entry.view;
        if (state !== undefined && !state.busy)
          options.storage?.save(threadId, state);
      }
      entry.view = { ...entry.view, status: "cached" };
    }
    entry.keep = setTimeout(() => {
      if (entry.listeners.size === 0 && entries.get(threadId) === entry)
        entries.delete(threadId);
    }, keepMs);
  };

  /** The thread's state: the one followed here, else asked of the thread (`threads.state`). */
  const stateOf = async (threadId: string): Promise<ThreadState> => {
    const held = entries.get(threadId)?.view;
    if (held?.status === "live" && held.state !== undefined) return held.state;
    return (await options.call("threads.state", { threadId })) as ThreadState;
  };

  return {
    /**
     * Follow a thread: `listener` is told its view now and whenever it changes, until the
     * returned function is called. Its socket is open while anyone follows it.
     */
    follow(threadId: string, listener: ThreadListener): () => void {
      const entry = entryOf(threadId);
      clearTimeout(entry.keep);
      entry.keep = undefined;
      entry.listeners.add(listener);
      if (entry.abort === undefined && !closed) {
        const abort = new AbortController();
        entry.abort = abort;
        if (entry.view.status === "gone")
          entry.view = { ...entry.view, status: "empty" };
        void loadStored(threadId, entry);
        void pump(threadId, entry, abort.signal);
      }
      listener(entry.view, undefined);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        entry.listeners.delete(listener);
        release(threadId, entry);
      };
    },

    /**
     * While someone follows the thread (the person has it open), `listener` is told once when
     * nobody does any more; what is returned stops that. Not followed now: undefined, and
     * nothing is told.
     */
    whenLeft(threadId: string, listener: () => void): (() => void) | undefined {
      if ((entries.get(threadId)?.listeners.size ?? 0) === 0) return undefined;
      const listeners = leaving.get(threadId) ?? new Set();
      leaving.set(threadId, listeners.add(listener));
      return () => void listeners.delete(listener);
    },

    /** What is held of a thread now. */
    view(threadId: string): ThreadView | undefined {
      return entries.get(threadId)?.view;
    },

    state: stateOf,

    /**
     * Read a thread before it is opened, and keep it as one left a moment ago is: opened, it is
     * shown at once. Nothing is read for a thread held already.
     */
    async prefetch(threadId: string): Promise<"kept" | "skipped" | "failed"> {
      if (deleting.has(threadId)) return "skipped";
      const entry = entryOf(threadId);
      if (entry.view.state !== undefined || entry.abort !== undefined)
        return "skipped";
      if (entry.listeners.size === 0) {
        clearTimeout(entry.keep);
        entry.keep = setTimeout(() => {
          if (entry.listeners.size === 0 && entries.get(threadId) === entry)
            entries.delete(threadId);
        }, keepMs);
      }
      const lostCount = entry.lostCount;
      const callOff = new AbortController();
      const calls = ahead.get(threadId) ?? new Set();
      ahead.set(threadId, calls.add(callOff));
      try {
        const state = (await options.call(
          "threads.state",
          { threadId },
          { signal: callOff.signal },
        )) as ThreadState;
        if (entry.view.state !== undefined || entry.abort !== undefined)
          return "skipped";
        if (entry.lostCount !== lostCount) return "skipped";
        setView(entry, { state, status: "cached" });
        return "kept";
      } catch {
        // Called off for a delete: nothing to read again.
        return callOff.signal.aborted ? "skipped" : "failed";
      } finally {
        calls.delete(callOff);
        if (calls.size === 0 && ahead.get(threadId) === calls)
          ahead.delete(threadId);
      }
    },

    /**
     * The thread is being deleted (here, at the press, before the delete is sent), or was
     * (heard from elsewhere): a read of it made ahead and on its way is called off, so that the
     * backend's "no such thread" to it is not taken (nor logged by the browser), and none is
     * made until what is returned is called (the delete is done or failed).
     */
    deleting(threadId: string): () => void {
      deleting.set(threadId, (deleting.get(threadId) ?? 0) + 1);
      for (const callOff of ahead.get(threadId) ?? []) callOff.abort();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const left = (deleting.get(threadId) ?? 1) - 1;
        if (left === 0) deleting.delete(threadId);
        else deleting.set(threadId, left);
      };
    },

    /**
     * Read the next page of what the thread said before its state begins. The newest pages hold
     * what the context kept, which the state has too: read on to the first with something
     * earlier.
     */
    async loadPast(threadId: string): Promise<LoadPastResult> {
      const entry = entries.get(threadId);
      if (entry === undefined || entry.view.state === undefined) return "noop";
      const { past } = entry.view;
      if (past.loading) return "busy";
      if (!past.more) return "noop";
      const key = entry.pastKey;
      const lostCount = entry.lostCount;
      setView(entry, { past: { ...past, loading: true, error: null } });
      let before = entry.before;
      let more = true;
      let earlier: ChatMessage[] = [];
      try {
        for (
          let read = 0;
          more && earlier.length === 0 && read < PAST_READS;
          read++
        ) {
          const page = (await options.call("threads.history", {
            threadId,
            ...(before === undefined ? {} : { before }),
          })) as { messages: ChatMessage[]; before: string | null };
          const held = new Set([
            ...(entry.view.state?.messages ?? []).map((message) => message.id),
            ...entry.view.past.pages.flatMap((one) =>
              one.map((message) => message.id),
            ),
          ]);
          earlier = page.messages.filter((message) => !held.has(message.id));
          if (page.before === null) more = false;
          else before = page.before;
        }
      } catch (error) {
        if (entry.pastKey !== key || entry.lostCount !== lostCount)
          return "noop";
        const message = sentence(error, "Could not load earlier activity.");
        setView(entry, {
          past: { ...entry.view.past, loading: false, error: message },
        });
        return { error: message };
      }
      // The thread's past changed meanwhile (compacted again): this page is of the one before.
      // Or the person may no longer read it: nothing read is kept.
      if (entry.pastKey !== key || entry.lostCount !== lostCount) return "noop";
      entry.before = before;
      const pages =
        earlier.length === 0
          ? entry.view.past.pages
          : [earlier, ...entry.view.past.pages];
      setView(entry, { past: { pages, more, loading: false, error: null } });
      return "loaded";
    },

    /**
     * Stop, as the timeline's Stop button and the banner over the composer do. During a run it
     * ends the run, and the queue waits (`holdQueue`); what runs in the background is left
     * running. On a thread at rest it ends the commands the thread left running in the
     * background. A thread at rest with nothing running is left as it is.
     */
    async stop(threadId: string): Promise<void> {
      const state = await stateOf(threadId);
      const stop = () =>
        options.call("threads.stop", { threadId, holdQueue: true });
      if (state.busy || state.status === "working") {
        await stop();
        return;
      }
      const running = runningCommandsOf(state);
      if (running.length === 0) return;
      for (const { jobId } of running)
        await options.call("commands.stop", { threadId, jobId });
      await stop();
    },

    close() {
      closed = true;
      for (const threadId of [...leaving.keys()]) left(threadId);
      for (const entry of entries.values()) {
        entry.abort?.abort();
        clearTimeout(entry.keep);
        clearTimeout(entry.store);
      }
      entries.clear();
    },
  };
}
