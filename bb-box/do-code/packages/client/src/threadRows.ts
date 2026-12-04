// The person's threads as the page keeps them: Do Code's own `ThreadSummary` rows, read with
// `threads.list` (the person's inbox, or in bb box every thread they may read: `everyThread`)
// and kept current by the member's events (`thread`, `thread.viewer`, `thread.deleted`). The sidebar draws these rows, and a
// command on a thread (pin, settle, snooze, archive, ...) is an operation called from here, with
// what it will change shown at once (`act`). See DESIGN.md, "The sidebar: the page's rows".
import type { MemberEvent, ThreadSummary } from "@do-code/protocol";

/**
 * `empty`: nothing is known yet. `cached`: rows kept from an earlier visit, or the last list
 * could not be read again. `live`: the list was read, and the page hears what changes it.
 */
export type ThreadRowsStatus = "empty" | "cached" | "live";

export type ThreadRowsState = {
  /**
   * The rows the person has, archived ones too, with what commands on their way will change
   * already applied: their inbox, a thread open here that is not in it (a teammate's), and the
   * threads those started.
   */
  readonly rows: ReadonlyMap<string, ThreadSummary>;
  readonly status: ThreadRowsStatus;
};

/**
 * Hear the member's events. Resolves with what stops it, or undefined when it could not be
 * heard. `closed` is told once if it ends by itself.
 */
export type FollowMember = (handlers: {
  event(event: MemberEvent): void;
  closed(): void;
}) => Promise<(() => void) | undefined>;

export type ThreadRowsStorage = {
  read(): readonly ThreadSummary[] | undefined;
  write(rows: readonly ThreadSummary[]): void;
};

export type ThreadRowsOptions = {
  /** The signed-in person's id. */
  readonly me: string;
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call(
    op: string,
    input: Record<string, unknown>,
    options?: { keepalive?: boolean },
  ): Promise<unknown>;
  /** The status a refused call was answered with; undefined for one that got no answer at all. */
  statusOf(error: unknown): number | undefined;
  /** Without it the list is read again every `pollMs` (2 seconds). */
  follow?: FollowMember;
  pollMs?: number;
  /** Told when the list could not be read because the gateway was not reached. */
  unreachable?(): void;
  /** Where the rows are kept between visits, so a page that cannot reach the server shows them. */
  storage?: ThreadRowsStorage;
  /**
   * Told as a delete of a thread is sent from here, and as one made elsewhere is heard; what it
   * returns is called once the delete is done or failed (`Threads.deleting`).
   */
  deleting?(threadId: string): () => void;
  /**
   * Every thread the person may read is their Inbox (bb box: threads are for all members
   * unless private). Without it the Inbox is Do Code's own: the threads they own, watch or
   * wrote in.
   */
  everyThread?: boolean;
};

/** What a command will change of a row, until the row read after it says so itself. */
export type RowChange = (summary: ThreadSummary) => ThreadSummary;

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;
const STORE_AFTER_MS = 1_000;

/** Whether a thread belongs in someone's sidebar: theirs, or one they have joined. */
export const inInbox = (summary: ThreadSummary, userId: string): boolean =>
  summary.parentId === null &&
  (summary.ownerId === userId || (summary.viewer?.inboxAt ?? null) !== null);

export type ThreadRows = ReturnType<typeof createThreadRows>;

export function createThreadRows(options: ThreadRowsOptions) {
  const { me } = options;
  /** Whether a thread with no parent is a row of the Inbox. */
  const ofInbox = (summary: ThreadSummary) =>
    options.everyThread === true
      ? summary.parentId === null
      : inInbox(summary, me);
  /** What the Inbox is listed with. */
  const inboxList = (archived: boolean) =>
    options.everyThread === true
      ? { scope: "all", archived }
      : { scope: "inbox", archived };
  /** Every summary heard of, shown or not: a thread's projection needs its summary. */
  const summaries = new Map<string, ThreadSummary>();
  /** The threads the person lost while the page had them, until a row of theirs comes back. */
  const lostHere = new Set<string>();
  /** The ids of the summaries that are rows. */
  const shown = new Set<string>();
  /** When each summary was last put, so a list asked for earlier does not remove a newer one. */
  const touched = new Map<string, number>();
  const pending = new Map<string, RowChange[]>();
  /** Threads open here (a page reads them), by how many readers: kept though not in the inbox. */
  const reading = new Map<string, number>();
  /** do-code people: teammates' threads this person asked to open, until their view lets go. */
  const opened = new Set<string>();
  /** The first message of each thread launched from here, until its row names a run. */
  const launched = new Map<string, string>();
  /** What stops hearing the member's events: undefined while not heard, a no-op while opening. */
  let following: (() => void) | undefined;
  /** Each thread's commands, one after another: the last one's end. */
  const lines = new Map<string, Promise<unknown>>();
  const putListeners = new Set<(threadId: string) => void>();
  const listeners = new Set<() => void>();
  let closed = false;
  let poll: ReturnType<typeof setInterval> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let againMs = RETRY_MIN_MS;
  let storeTimer: ReturnType<typeof setTimeout> | undefined;

  const kept = options.storage?.read();
  let status: ThreadRowsStatus = kept === undefined ? "empty" : "cached";
  for (const summary of kept ?? []) {
    summaries.set(summary.id, summary);
    shown.add(summary.id);
  }

  let state: ThreadRowsState = { rows: new Map(), status };
  let stale = true;
  let scheduled = false;
  const changed = () => {
    stale = true;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      for (const listener of [...listeners]) listener();
    });
  };
  const stateNow = (): ThreadRowsState => {
    if (!stale) return state;
    stale = false;
    const rows = new Map<string, ThreadSummary>();
    for (const id of shown) {
      const summary = summaries.get(id);
      if (summary === undefined) continue;
      rows.set(
        id,
        (pending.get(id) ?? []).reduce((row, change) => change(row), summary),
      );
    }
    state = { rows, status };
    return state;
  };
  const setStatus = (next: ThreadRowsStatus) => {
    if (status === next) return;
    status = next;
    changed();
  };

  const storeSoon = () => {
    if (options.storage === undefined || storeTimer !== undefined) return;
    storeTimer = setTimeout(flush, STORE_AFTER_MS);
  };
  /** Keep the rows as they are now (the page calls this as it goes away). */
  const flush = () => {
    clearTimeout(storeTimer);
    storeTimer = undefined;
    if (status === "empty") return;
    const rows: ThreadSummary[] = [];
    for (const id of shown) {
      const summary = summaries.get(id);
      if (summary !== undefined) rows.push(summary);
    }
    options.storage?.write(rows);
  };

  const isOpen = (threadId: string) =>
    opened.has(threadId) || reading.has(threadId);

  const put = (summary: ThreadSummary) => {
    lostHere.delete(summary.id);
    // A command's row is read back and then told by the member's events as well, and a thread being
    // read is visited every few seconds: most of what is put is what is held already. That one
    // is kept as the object it was and nobody is told, so that no list is sorted again, no
    // open thread drawn again and nothing stored for it.
    const held = summaries.get(summary.id);
    const same =
      held !== undefined && JSON.stringify(held) === JSON.stringify(summary);
    const wasShown = shown.has(summary.id);
    if (!same) summaries.set(summary.id, summary);
    touched.set(summary.id, Date.now());
    if (summary.facts?.latestRun != null) launched.delete(summary.id);
    // A row is this person's inbox, plus a thread open here (a teammate's), since a page draws
    // a thread from its row; the sidebar leaves the latter out. A child follows its parent.
    const isShown =
      summary.parentId === null
        ? ofInbox(summary) || isOpen(summary.id)
        : summary.ownerId === me || shown.has(summary.parentId);
    if (isShown) shown.add(summary.id);
    else shown.delete(summary.id);
    if (same && wasShown === isShown) return;
    changed();
    storeSoon();
    for (const listener of [...putListeners]) listener(summary.id);
  };
  const remove = (threadId: string) => {
    const had = summaries.delete(threadId) || shown.has(threadId);
    shown.delete(threadId);
    touched.delete(threadId);
    if (!had) return;
    changed();
    storeSoon();
  };
  const ask = <T>(op: string, input: Record<string, unknown>) =>
    options.call(op, input) as Promise<T>;

  /** Read a thread again. False: it is gone, or no longer the person's to read. */
  const refresh = async (threadId: string): Promise<boolean> => {
    try {
      put(await ask<ThreadSummary>("threads.get", { threadId }));
      return true;
    } catch (error) {
      const refused = options.statusOf(error);
      if (refused !== 404 && refused !== 403) throw error;
      opened.delete(threadId);
      remove(threadId);
      return false;
    }
  };

  /**
   * A thread that is not here was heard of: it joins if it is this person's, or if a thread
   * that is here started it (a page opens a sub-thread from its parent's card).
   */
  const arrive = async (threadId: string) => {
    const summary = await ask<ThreadSummary>("threads.get", { threadId }).catch(
      () => undefined,
    );
    if (summary === undefined) return;
    if (
      ofInbox(summary) ||
      (summary.parentId !== null && summaries.has(summary.parentId))
    )
      put(summary);
  };

  const relistSoon = () => {
    if (closed || again !== undefined) return;
    again = setTimeout(() => {
      again = undefined;
      void relist().catch(notListed);
    }, againMs);
    againMs = Math.min(againMs * 2, RETRY_MAX_MS);
  };
  const notListed = (error: unknown) => {
    // Not reached at all, as opposed to answered with a refusal.
    if (options.statusOf(error) === undefined) {
      if (status === "live") setStatus("cached");
      options.unreachable?.();
    }
    relistSoon();
  };

  const follow = async () => {
    if (options.follow === undefined || following !== undefined || closed)
      return;
    following = () => {};
    const stop = await options
      .follow({
        event(event) {
          if (event.type === "thread") {
            // The event has no per-person fields: those stay as they were last read. A thread
            // not here may be someone else's, so it is read to see whose it is.
            const known = summaries.get(event.thread.id);
            if (known === undefined) void arrive(event.thread.id);
            else put({ ...known, ...event.thread });
          } else if (event.type === "thread.viewer") {
            const known = summaries.get(event.threadId);
            // One lost here that they have no part in now is not asked for: the person is told
            // their part changed as they are taken out, after the page lost it.
            if (
              known === undefined &&
              lostHere.has(event.threadId) &&
              event.viewer.role === null
            )
              return;
            if (known === undefined) void arrive(event.threadId);
            else
              put({
                ...known,
                viewer: event.viewer,
                pinnedAt: event.viewer.pinnedAt,
              });
          } else if (event.type === "thread.deleted") {
            // do-code people: deleted, or made private. One open here is asked again whether
            // it is still theirs to read: a writer's row returns, a reader's view ends. One the
            // page lost already (they were taken out of it) is not theirs: nothing to ask.
            const open =
              isOpen(event.threadId) && !lostHere.has(event.threadId);
            options.deleting?.(event.threadId)();
            remove(event.threadId);
            if (open) void refresh(event.threadId).catch(() => {});
          }
        },
        closed() {
          following = undefined;
          // The backend let go (unloaded, restarted), or the page's network did: hear it
          // again from a fresh list.
          relistSoon();
        },
      })
      .catch(() => undefined);
    if (stop === undefined) {
      following = undefined;
      relistSoon();
    } else if (closed) stop();
    else {
      following = stop;
      againMs = RETRY_MIN_MS;
    }
  };

  /** The person's threads as the gateway lists them now. */
  const relist = async () => {
    if (closed) return;
    const began = Date.now();
    // Following starts before the list is read, so nothing falls between the two.
    await follow();
    // The inbox: every thread this person has a row in.
    const lists = await Promise.all(
      [false, true].map((archived) =>
        ask<{ threads: ThreadSummary[] }>("threads.list", inboxList(archived)),
      ),
    );
    const listed = lists.flatMap((list) => list.threads);
    const ids = new Set(listed.map((summary) => summary.id));
    for (const threadId of [...summaries.keys()]) {
      if (ids.has(threadId) || (touched.get(threadId) ?? 0) >= began) continue;
      // A thread open here that is not in the inbox (a teammate's) is read again, not dropped.
      if (reading.has(threadId)) void refresh(threadId).catch(() => {});
      else remove(threadId);
    }
    // Kept rows the list no longer has, and that were never put since, go too.
    for (const threadId of [...shown])
      if (!summaries.has(threadId)) shown.delete(threadId);
    // The list is newest first, and a thread's row is what lets the threads it started be
    // shown (see `put`): threads nobody started go first, then each generation under them.
    const depthOf = (
      summary: ThreadSummary,
      seen = new Set<string>(),
    ): number => {
      const parent =
        summary.parentId === null || seen.has(summary.id)
          ? undefined
          : listed.find((one) => one.id === summary.parentId);
      return parent === undefined
        ? 0
        : 1 + depthOf(parent, seen.add(summary.id));
    };
    const depths = new Map(
      listed.map((summary) => [summary.id, depthOf(summary)]),
    );
    for (const summary of listed.toSorted(
      (a, b) => depths.get(a.id)! - depths.get(b.id)!,
    )) {
      // A row put while the list was on its way is newer than the list.
      if ((touched.get(summary.id) ?? 0) < began) put(summary);
    }
    known = true;
    isKnown();
    setStatus("live");
    changed();
    storeSoon();
  };

  let known = false;
  let isKnown: () => void = () => {};
  const knownAt = new Promise<void>((resolve) => (isKnown = resolve));

  let listing: Promise<void> | undefined;
  /**
   * The first reading of the list: done (or failed, and tried again later) once this resolves.
   * A thread open here that the list does not have (a teammate's) is read by what opened it,
   * after this (threadViews.ts; `open` and the hub's `summaryOf`): once, not here too.
   */
  const listed = () =>
    (listing ??= (async () => {
      await relist().catch(notListed);
      if (options.follow === undefined && !closed) {
        poll = setInterval(
          () => void relist().catch(() => {}),
          options.pollMs ?? 2000,
        );
      }
    })());
  void listed();

  return {
    /** The signed-in person's id. */
    me,
    /** Whether a thread with no parent is a row of the Inbox (not only open here). */
    ofInbox,
    /** The rows now: a new object whenever anything in them changed. */
    state: stateNow,
    /** Told (once per turn of the event loop at most) when `state()` has changed. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Told at once of each thread whose summary was put. */
    onPut(listener: (threadId: string) => void): () => void {
      putListeners.add(listener);
      return () => void putListeners.delete(listener);
    },
    /** A summary heard of, a row or not, as the gateway said it last. */
    get: (threadId: string) => summaries.get(threadId),
    listed,
    /** Resolves once the list has been read, however many tries that takes. */
    known: () => knownAt,
    get isKnown() {
      return known;
    },
    put,
    remove,
    refresh,
    /**
     * The person may no longer read this thread (thread.ts, `lost`): its row goes, open here or
     * not, and what was about to change it with it.
     */
    lost(threadId: string) {
      lostHere.add(threadId);
      opened.delete(threadId);
      launched.delete(threadId);
      if (pending.delete(threadId)) changed();
      remove(threadId);
    },
    /** A page reads this thread: its row stays, though it is not in the inbox. */
    read(threadId: string): () => void {
      reading.set(threadId, (reading.get(threadId) ?? 0) + 1);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const left = (reading.get(threadId) ?? 1) - 1;
        if (left > 0) {
          reading.set(threadId, left);
          return;
        }
        reading.delete(threadId);
        // do-code people: a teammate's thread that was only open here leaves the rows.
        opened.delete(threadId);
        const summary = summaries.get(threadId);
        if (summary !== undefined) put(summary);
      };
    },
    /**
     * do-code people: the person opens a thread that is not one of their rows, which may be a
     * teammate's: its row is kept while it is open here (`read`). True when they may read it:
     * its summary is theirs to read, and so is its state (asked beside the summary, not after
     * it, so a refusal is not waited for when there is no summary).
     */
    async open(threadId: string): Promise<boolean> {
      await listed();
      opened.add(threadId);
      const known = summaries.get(threadId);
      if (known !== undefined) put(known);
      const reading = ask<unknown>("threads.state", { threadId });
      reading.catch(() => {});
      if (summaries.get(threadId) === undefined)
        await refresh(threadId).catch(() => {});
      if (summaries.get(threadId) === undefined) return false;
      return reading.then(
        () => true,
        () => false,
      );
    },
    /** A thread is being launched with this first message: its row names the run after it. */
    launching: (threadId: string, messageId: string) =>
      void launched.set(threadId, messageId),
    firstMessageOf: (threadId: string) => launched.get(threadId),
    /**
     * A command on a thread: `change` is shown at once, the operation is called (after the
     * thread's commands before it), and the row is read again, which is when `change` stops
     * being applied. A failed call takes `change` back and rejects. A Delete that finds the
     * thread gone has done what it was asked.
     */
    async act(
      threadId: string,
      op: string,
      input: Record<string, unknown>,
      change?: RowChange,
    ): Promise<unknown> {
      const changes = pending.get(threadId) ?? [];
      if (change !== undefined) {
        pending.set(threadId, [...changes, change]);
        changed();
      }
      const unchange = () => {
        if (change === undefined) return;
        const left = (pending.get(threadId) ?? []).filter(
          (one) => one !== change,
        );
        if (left.length === 0) pending.delete(threadId);
        else pending.set(threadId, left);
        changed();
      };
      const run = async () => {
        let answer: unknown;
        const deleted =
          op === "threads.delete" ? options.deleting?.(threadId) : undefined;
        try {
          answer = await options.call(
            op,
            { ...input, threadId },
            { keepalive: true },
          );
        } catch (error) {
          if (!(op === "threads.delete" && options.statusOf(error) === 404))
            throw error;
        } finally {
          deleted?.();
        }
        if (op === "threads.delete") remove(threadId);
        else await refresh(threadId).catch(() => {});
        return answer;
      };
      const done = (lines.get(threadId) ?? Promise.resolve()).then(run);
      const line = done.catch(() => {});
      lines.set(threadId, line);
      try {
        return await done;
      } finally {
        if (lines.get(threadId) === line) lines.delete(threadId);
        unchange();
      }
    },
    /** Keep the rows now, where they are kept between visits. */
    flush,
    close() {
      closed = true;
      clearInterval(poll);
      clearTimeout(again);
      flush();
      following?.();
      following = undefined;
    },
  };
}
