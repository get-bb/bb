// A signed-in person's hub: the threads the page follows (threadViews.ts), and the composer's
// commands and the answers to requests as calls on the gateway. One hub per person reads their
// threads' summaries from the page's rows (`createThreadRows`). See DESIGN.md, "Translating a
// thread" and "The sidebar: the page's rows".
import type { MemberEvent } from "@bb-box/agents-protocol";
import { createThreadRows, type ThreadRows } from "../threadRows.ts";
import { createThreads, type Threads } from "../thread.ts";
import type { SentAttachments, Uploads } from "./uploads.ts";
import { CallError, runCall } from "./calls.ts";
import { sequenceClock, type PersonHubs, type Viewer } from "./viewer.ts";
import type { Looks } from "../panels/index.ts";
import { createThreadCommands, type ThreadCommands } from "./threadCommands.ts";
import { createRequestAnswers } from "./requestAnswers.ts";
import { createPlaces, type Places } from "./home.ts";
import type {
  ThreadEvent,
  ThreadState,
  ThreadSummary,
} from "@bb-box/agents-protocol";
import { noteRequestResponse } from "./aliases.ts";
import {
  createThreadViews,
  RUN_BEGINS_WITHIN_MS,
  type ThreadViews,
} from "./threadViews.ts";

/**
 * Hear the member's events as this person, the way an open tab does over its socket (the
 * `member` topic). Resolves with what stops it, or undefined when it could not be heard.
 * `closed` is told once if it ends by itself. Without one the hub asks for the list again
 * every `pollMs`.
 */
export type FollowMember = (
  viewer: Viewer,
  handlers: { event(event: MemberEvent): void; closed(): void },
) => Promise<(() => void) | undefined>;

/**
 * A thread's events as this person, from a snapshot on, some other way than the gateway's
 * stream: a runtime gives this where holding that stream open would keep the thread's actor in
 * memory. Resolves with the events, which end when the thread lets go of them and are let go
 * of by ending the iteration or aborting `signal`, or with the status it was refused with.
 */
export type ThreadEvents = (
  viewer: Viewer,
  threadId: string,
  signal: AbortSignal,
) => Promise<AsyncIterable<ThreadEvent> | { status: number }>;

export type PersonHubsOptions = {
  /**
   * Told when the person's list could not be read (the gateway was not reached): the page
   * says its connection is down, so that it says it is reconnecting and tries again.
   */
  unreachable?: () => void;
  followMember?: FollowMember;
  threadEvents?: ThreadEvents;
  /** How often a hub with no `followMember` asks for the list again. */
  pollMs?: number;
  /** How long a person's hub outlives the last thing that held it. */
  lingerMs?: number;
  /**
   * Told what happens in a thread that may have changed its repository, and asked what the
   * page holds of a thread: see `@bb-box/agents-client`'s `panels/looks.ts`.
   */
  looks?: Looks;
  /** How long a message that begins a run is kept back for its run (`RUN_BEGINS_WITHIN_MS`). */
  runBeginsWithinMs?: number;
  /** What people uploaded for messages about to be sent: pictures and files (uploads.ts). */
  uploads?: Pick<Uploads, "attached">;
  /**
   * The person's rows, kept by the page for its own sidebar (`@bb-box/agents-client`'s
   * `createThreadRows`). Without it each person's hub keeps its own.
   */
  rows?: (viewer: Viewer) => ThreadRows;
  /**
   * The threads the person's page follows (`@bb-box/agents-client`'s `createThreads`), kept by the
   * page for its own timeline. Without it each person's hub follows them itself.
   */
  threads?: (viewer: Viewer) => Threads;
};

/**
 * A thread's events as this person, the host's way (`threadEvents`: its topic). Without one
 * there is no way to follow it, which is said as a status to try again.
 */
async function eventsOf(
  viewer: Viewer,
  threadId: string,
  signal: AbortSignal,
  threadEvents: ThreadEvents | undefined,
): Promise<AsyncIterable<ThreadEvent> | { status: number }> {
  if (threadEvents !== undefined) return threadEvents(viewer, threadId, signal);
  return { status: 502 };
}

function createHub(
  first: Viewer,
  options: PersonHubsOptions,
  next: () => number,
  gone: () => void,
) {
  let viewer = first;
  const follow = options.followMember;
  /** The person's rows: the page's own (`options.rows`), or this hub's. */
  const rows: ThreadRows =
    options.rows?.(first) ??
    createThreadRows({
      me: first.user.id,
      call: (op, input, callOptions) =>
        runCall(viewer, { op, input }, callOptions),
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
      ...(follow === undefined
        ? {}
        : { follow: (handlers) => follow(viewer, handlers) }),
      ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      ...(options.unreachable === undefined
        ? {}
        : { unreachable: options.unreachable }),
      everyThread: true,
      deleting: (threadId) => threads.deleting(threadId),
    });
  const ownsRows = options.rows === undefined;
  /** The threads the person follows: the page's own (`options.threads`), or this hub's. */
  const threads: Threads =
    options.threads?.(first) ??
    createThreads({
      call: (op, input, callOptions) =>
        runCall(viewer, { op, input }, callOptions),
      statusOf: (error) =>
        error instanceof CallError ? error.status : undefined,
      events: (threadId, signal) =>
        eventsOf(viewer, threadId, signal, options.threadEvents),
      lost: (threadId) => rows.lost(threadId),
    });
  const ownsThreads = options.threads === undefined;
  const views: ThreadViews = createThreadViews({
    threads,
    rows,
    runBeginsWithinMs: options.runBeginsWithinMs ?? RUN_BEGINS_WITHIN_MS,
    work: (threadId) => options.looks?.tell(threadId, "work"),
  });
  const watchers = new Map<string, Set<() => void>>();
  let holders = 0;
  let closed = false;
  let linger: ReturnType<typeof setTimeout> | undefined;
  const stopHearing = rows.onPut((threadId) => {
    for (const watcher of watchers.get(threadId) ?? []) watcher();
    // Whoever follows its repository's state from what is stored says it again from this.
    options.looks?.tell(threadId, "summary");
  });
  const ask = <T>(op: string, input: Record<string, unknown>) =>
    runCall(viewer, { op, input }) as Promise<T>;

  const ready = rows.listed();

  const close = () => {
    closed = true;
    stopHearing();
    views.close();
    if (ownsThreads) threads.close();
    if (ownsRows) rows.close();
    gone();
  };
  const rest = () => {
    clearTimeout(linger);
    if (holders === 0) linger = setTimeout(close, options.lingerMs ?? 60_000);
  };

  const hub = {
    ready,
    next,
    get closed() {
      return closed;
    },
    /** The latest viewer is who the hub calls as: an older cookie may have ended. */
    seenAs(latest: Viewer) {
      viewer = latest;
      rest();
    },
    hold() {
      holders += 1;
      clearTimeout(linger);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holders -= 1;
        rest();
      };
    },
    threads,
    views,
    watch(threadId: string, watcher: () => void) {
      const add = <T>(map: Map<string, Set<T>>, value: T) => {
        const set = map.get(threadId) ?? new Set<T>();
        map.set(threadId, set.add(value));
        return () => {
          set.delete(value);
          if (set.size === 0 && map.get(threadId) === set) map.delete(threadId);
        };
      };
      const stops = [add(watchers, watcher), rows.read(threadId)];
      return () => stops.forEach((stop) => stop());
    },
    /** agents people: the person is opening a thread, which may be a teammate's. */
    summary: (threadId: string) => rows.get(threadId),
    ask,
    put: (summary: ThreadSummary) => rows.put(summary),
    /** A thread is being launched with this first message: its row names the run after it. */
    launching: (threadId: string, messageId: string) =>
      rows.launching(threadId, messageId),
    remove: (threadId: string) => {
      rows.remove(threadId);
      return next();
    },
    /** Read a thread's summary again. A thread no longer theirs to read ends what reads it here. */
    async refresh(threadId: string): Promise<number> {
      await rows.refresh(threadId);
      return next();
    },
    /** The summary, read if it is not one of the listed ones. Undefined: not this person's. */
    async summaryOf(threadId: string): Promise<ThreadSummary | undefined> {
      await ready;
      if (rows.get(threadId) === undefined)
        await hub.refresh(threadId).catch(() => {});
      return rows.get(threadId);
    },
  };
  rest();
  return hub;
}

type Hub = ReturnType<typeof createHub>;

export function createPersonHubs(options: PersonHubsOptions): PersonHubs {
  const next = sequenceClock();
  const hubs = new Map<string, Hub>();
  /** What each person's page said of the threads it is about to make (home.ts). */
  const places = new Map<string, Places>();
  const placesOf = (viewer: Viewer): Places => {
    let made = places.get(viewer.user.id);
    if (made === undefined) places.set(viewer.user.id, (made = createPlaces()));
    return made;
  };
  const hubOf = (viewer: Viewer): Hub => {
    let hub = hubs.get(viewer.user.id);
    if (hub === undefined || hub.closed) {
      const id = viewer.user.id;
      hub = createHub(viewer, options, next, () => {
        if (hubs.get(id) === hub) hubs.delete(id);
      });
      hubs.set(id, hub);
    } else hub.seenAs(viewer);
    return hub;
  };
  // What the page holds of a thread, read where it lies: no hub is made, nothing is asked. The
  // state is there while the page has the thread open. A page has one person's hub.
  options.looks?.provide((threadId) => {
    for (const hub of hubs.values()) {
      if (hub.closed) continue;
      const summary = hub.summary(threadId);
      const view = hub.threads.view(threadId);
      const state = view?.status === "live" ? view.state : undefined;
      if (summary !== undefined || state !== undefined)
        return { summary, state };
    }
    return {};
  });

  /**
   * Keep this person's hub for as long as the page's connection is up: without it a hub whose
   * subscriptions all ended for a moment would be closed after `lingerMs` and made again.
   */
  const hold = (viewer: Viewer): (() => void) => hubOf(viewer).hold();

  /** What the page follows of a thread, where it follows it. */
  const heldState = (hub: Hub, threadId: string): ThreadState | undefined => {
    const view = hub.threads.view(threadId);
    return view?.status === "live" ? view.state : undefined;
  };
  const stateOf = (hub: Hub, threadId: string): Promise<ThreadState> =>
    hub.threads.state(threadId);

  /**
   * A thread's state for answering one of its requests. What a subscription remembers can be
   * behind the thread: its stream is being opened again, or the page was shown the request by
   * a snapshot read from the thread itself. A request it does not list is therefore looked for
   * in the thread, and only the thread's own word that it is not pending refuses the answer.
   */
  const stateWith = async (
    hub: Hub,
    threadId: string,
    requestId: string,
  ): Promise<ThreadState> => {
    const remembered = heldState(hub, threadId);
    if (
      remembered?.requests.some((request) => request.id === requestId) === true
    )
      return remembered;
    return hub.ask<ThreadState>("threads.state", { threadId });
  };

  /**
   * agents pictures and files: what was uploaded for a message (uploads.ts), taken as the
   * message goes. A message that names pictures none were received for is refused in words:
   * the client puts the text back.
   */
  const pictures = async (
    viewer: Viewer,
    attachments: readonly {
      type: string;
      id?: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
    }[],
  ): Promise<SentAttachments> => {
    const uploaded = await options.uploads?.attached(viewer, attachments);
    const images = uploaded?.images ?? [];
    if (
      images.length <
      attachments.filter((attachment) => attachment.type === "image").length
    ) {
      throw new Error(
        "The pictures of this message did not arrive. Attach them again and send once more.",
      );
    }
    return {
      ...(images.length === 0 ? {} : { images }),
      ...(uploaded?.files === undefined ? {} : { files: uploaded.files }),
      sent: async () => uploaded?.sent(),
    };
  };

  return {
    hold,
    /**
     * The composer's commands (threadCommands.ts) and the answers to requests
     * (requestAnswers.ts), as this person.
     */
    commands: (viewer): ThreadCommands => ({
      ...createThreadCommands({
        ready: () => hubOf(viewer).ready,
        summary: (threadId) => hubOf(viewer).summary(threadId),
        put: (summary) => hubOf(viewer).put(summary),
        refresh: (threadId) => hubOf(viewer).refresh(threadId),
        launching: (threadId, messageId) =>
          hubOf(viewer).launching(threadId, messageId),
        attached: (attachments) => pictures(viewer, attachments),
        place: (threadId, what) => placesOf(viewer).place(threadId, what),
        say: (threadId, what, hidden) =>
          placesOf(viewer).say(threadId, what, hidden),
        call: (call, options) => runCall(viewer, call, options),
      }),
      ...createRequestAnswers({
        ready: () => hubOf(viewer).ready,
        state: (threadId, requestId) => {
          const hub = hubOf(viewer);
          return requestId === undefined
            ? stateOf(hub, threadId)
            : stateWith(hub, threadId, requestId);
        },
        wasAnswered: (threadId, requestId) =>
          hubOf(viewer).views.aliasesOf(threadId)?.answered.has(requestId) ===
          true,
        call: (call, options) => runCall(viewer, call, options),
        note: (threadId, requestId, response) => {
          const hub = hubOf(viewer);
          const aliases = hub.views.aliasesOf(threadId);
          if (aliases === undefined) return;
          if (response === undefined) aliases.responses.delete(requestId);
          else noteRequestResponse(aliases, requestId, response);
          hub.views.poke(threadId);
        },
        refresh: (threadId) => hubOf(viewer).refresh(threadId),
      }),
    }),
    /**
     * The person's threads as the page's timeline draws them. Each call reaches the person's
     * hub as it is now, and a thread followed holds it, as the page's connection does.
     */
    views: (viewer): ThreadViews => ({
      follow(threadId, listener) {
        const hub = hubOf(viewer);
        const release = hub.hold();
        const stop = hub.views.follow(threadId, listener);
        return () => {
          stop();
          release();
        };
      },
      held: (threadId) => hubOf(viewer).views.held(threadId),
      current: (threadId) => hubOf(viewer).views.current(threadId),
      aliasesOf: (threadId) => hubOf(viewer).views.aliasesOf(threadId),
      poke: (threadId) => hubOf(viewer).views.poke(threadId),
      loadPast: (threadId) => hubOf(viewer).views.loadPast(threadId),
      wholeChat: (threadId) => hubOf(viewer).views.wholeChat(threadId),
      prefetch: (threadId) => hubOf(viewer).views.prefetch(threadId),
      stop: (threadId) => hubOf(viewer).views.stop(threadId),
      close: () => {},
    }),
  };
}
