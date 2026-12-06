// agents: the threads the page has open, as the page follows them itself (`@bb-box/agents-client`'s
// `createThreads`: each thread's `ThreadState` from its socket, its past from `threads.history`),
// kept by the page (page.ts, `@bb-box/agents-client/page/threadViews`), and read through the
// atoms here. See DESIGN.md, "Translating a thread".
import type {
  FollowedThread,
  ThreadViews,
} from "@bb-box/agents-client/page/threadViews";
import type { AnsweredRequest } from "@bb-box/agents-client/page/aliases";
import type { HeardMessage } from "@bb-box/agents-client/heard";
import type { ThreadRuns } from "@bb-box/agents-client/runs";
import type { ThreadPast } from "@bb-box/agents-client/thread";
import type { ThreadState, ThreadSummary } from "@bb-box/agents-protocol";
import { useAtomValue } from "@effect/atom-react";
import type { AtomCommand } from "~/model/state/atomCommand";
import type { ThreadId } from "@bb-box/agents-shared/types";
import * as Cause from "effect/Cause";
import { connectionReadPhase } from "@bb-box/agents-client/connection";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "~/model/state/threads";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionStateAtom } from "./connection";
import { watchLostThreads } from "./lostThreads";
import { thisPage } from "../page";
import type { TimelineAttempt } from "../session-logic";
import { NO_ATTEMPTS, threadAttemptsOf } from "../threadOpen";
import { threadQueueOf, type ThreadQueue } from "../threadQueue";
import { subthreadsOf, type Subthread } from "../threadSubthreads";
import { createMessageItems } from "../threadTimeline";

let viewsStore: Promise<ThreadViews | undefined> | undefined;
let viewsNow: ThreadViews | undefined;

/** The page's thread views, once it knows who is signed in. Undefined: nobody is, or no page. */
export function threadViewsStore(): Promise<ThreadViews | undefined> {
  if (viewsStore !== undefined) return viewsStore;
  if (typeof window === "undefined" || window.location === undefined)
    return Promise.resolve(undefined);
  watchLostThreads();
  viewsStore = thisPage()
    .threadViews()
    .then((views) => (viewsNow = views))
    .catch(() => undefined);
  return viewsStore;
}

/**
 * What watches the threads the page follows: the browser specs put theirs in
 * `__agentsThreadTaps` (harness.ts, `onThread`), and are told each thread's id, status and
 * chat as it is drawn: its runs (id, status, whether a queued one is held) and its messages,
 * as JSON, "" while none is held. Nothing else reads them.
 */
type ThreadTap = (threadId: string, status: string, chat: string) => void;
function tapThread(threadId: string, thread: FollowedThread): void {
  const taps = (globalThis as { __agentsThreadTaps?: ThreadTap[] })
    .__agentsThreadTaps;
  if (taps === undefined || taps.length === 0) return;
  const chat =
    thread.state === undefined || thread.runs === undefined
      ? ""
      : JSON.stringify({
          runs: thread.runs.runs.map((run) => ({
            id: run.id,
            status: run.status,
            ...(run.status === "queued"
              ? { queueHeld: run.queued?.held === true }
              : {}),
          })),
          messages: thread.state.messages,
        });
  for (const tap of taps) tap(threadId, thread.status, chat);
}

/** A thread as the page follows it: the views' state of it, and its own (ThreadState). */
type Followed = {
  readonly env: EnvironmentThreadState;
  readonly chat: ThreadChat;
};
/** What the views that read Agents' own shapes read of a thread: its state and its summary. */
export type ThreadChat = {
  readonly state: ThreadState | undefined;
  readonly summary: ThreadSummary | undefined;
  /** The id a message's run is named by (`runsOf`'s `idOf`). */
  readonly idOf: (messageId: string) => string;
  /** Its runs, as its timeline names them (`threadRunsOf`). */
  readonly runs: ThreadRuns | undefined;
  /**
   * The requests that stopped waiting while the page had the thread open, with what this
   * person answered (`IdAliases.answered`): what its rows of answered requests read.
   */
  readonly answered: ReadonlyMap<string, AnsweredRequest>;
  /** The pages of its past read so far (`Threads.loadPast`), and whether there are more. */
  readonly past: ThreadPast;
  /**
   * The person's latest message, in the order the page heard of them (`@bb-box/agents-client/heard`):
   * what tells the composer its send was heard.
   */
  readonly latestUserMessage: HeardMessage | null;
  /** How many messages its view says (the person's, each text of a reply, the queued). */
  readonly messageCount: number;
};
const NO_PAST: ThreadPast = {
  pages: [],
  more: false,
  loading: false,
  error: null,
};
const NO_CHAT: ThreadChat = {
  state: undefined,
  summary: undefined,
  idOf: (id) => id,
  runs: undefined,
  answered: new Map(),
  past: NO_PAST,
  latestUserMessage: null,
  messageCount: 0,
};
const NOTHING_FOLLOWED: Followed = {
  env: EMPTY_ENVIRONMENT_THREAD_STATE,
  chat: NO_CHAT,
};

const stateOf = (thread: FollowedThread): Followed => ({
  env: {
    status: thread.status,
    error: Option.fromNullOr(thread.error),
  },
  chat:
    thread.state === undefined && thread.summary === undefined
      ? NO_CHAT
      : {
          state: thread.state,
          summary: thread.summary,
          idOf: thread.idOf,
          runs: thread.runs,
          answered: thread.answered,
          past: thread.past,
          latestUserMessage: thread.latestUserMessage,
          messageCount: thread.messageCount,
        },
});

const nextFrame = (draw: () => void): number =>
  typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(draw)
    : (setTimeout(draw, 0) as unknown as number);
const cancelFrame = (frame: number) =>
  typeof cancelAnimationFrame === "function"
    ? cancelAnimationFrame(frame)
    : clearTimeout(frame);

/** A thread as the page follows it, whatever the page's connection to the server. */
const followedFamily = Atom.family((threadId: string) =>
  Atom.make((get): Followed => {
    let stop = () => {};
    let alive = true;
    get.addFinalizer(() => {
      alive = false;
      stop();
    });
    const follow = (views: ThreadViews) => {
      let first: Followed | undefined;
      let following = false;
      // What changed since the last frame is drawn with the next one: a reply streaming in
      // changes the thread several times a frame at most, and is drawn once a frame at most.
      let latest: FollowedThread | undefined;
      let frame: number | undefined;
      const draw = () => {
        frame = undefined;
        if (!alive || latest === undefined) return;
        const thread = latest;
        latest = undefined;
        tapThread(threadId, thread);
        get.setSelf(stateOf(thread));
      };
      const stopFollowing = views.follow(threadId, (thread) => {
        if (!following) {
          tapThread(threadId, thread);
          first = stateOf(thread);
          return;
        }
        latest = thread;
        frame ??= nextFrame(draw);
      });
      stop = () => {
        stopFollowing();
        if (frame !== undefined) cancelFrame(frame);
      };
      following = true;
      return first ?? NOTHING_FOLLOWED;
    };
    if (viewsNow !== undefined) return follow(viewsNow);
    void threadViewsStore().then((views) => {
      if (!alive || views === undefined) return;
      get.setSelf(follow(views));
    });
    return NOTHING_FOLLOWED;
  }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`agents-thread:${threadId}`)),
);

/**
 * A thread's state as the app's views read it. While the page is not connected to the server
 * the thread reads as kept, not live, as it did when its stream came over the page's socket:
 * the composer says "Syncing messages..." until the page is connected again.
 */
export const threadStateFamily = Atom.family((threadId: string) =>
  Atom.make((get): AsyncResult.AsyncResult<EnvironmentThreadState> => {
    const followed = get(followedFamily(threadId));
    const state = followed.env;
    const phase = connectionReadPhase(get(connectionStateAtom));
    if (
      phase === "ready" ||
      state.status === "deleted" ||
      Option.isSome(state.error)
    )
      return AsyncResult.success(state);
    const status =
      phase === "disconnected"
        ? followed.chat.state !== undefined
          ? "cached"
          : "empty"
        : ("synchronizing" as const);
    return AsyncResult.success(
      status === state.status ? state : { ...state, status },
    );
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`agents-thread-state:${threadId}`),
  ),
);

/**
 * A thread's own state and summary, as the page follows it (the same moment as the views' state
 * of it above): what the views that read messages and parts read.
 */
export const threadChatFamily = Atom.family((threadId: string) =>
  Atom.make((get): ThreadChat => get(followedFamily(threadId)).chat).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`agents-thread-chat:${threadId}`),
  ),
);

/**
 * The sub-threads a thread started (threadSubthreads.ts), each kept as it was while it does not
 * change, so that a card that selects one draws again only when its sub-thread changed.
 */
export const threadSubthreadsFamily = Atom.family((threadId: string) => {
  let previous: ReadonlyArray<Subthread> = [];
  return Atom.make((get): ReadonlyArray<Subthread> => {
    const chat = get(threadChatFamily(threadId));
    previous = subthreadsOf(threadId, chat.state, chat.runs, previous);
    return previous;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`agents-thread-subthreads:${threadId}`),
  );
});

/**
 * The attempts a thread's runs made (threadOpen.ts), each kept as it was while it does not change:
 * the timeline groups a run's work by them.
 */
export const threadAttemptsFamily = Atom.family((threadId: string) => {
  let previous: ReadonlyArray<TimelineAttempt> = NO_ATTEMPTS;
  return Atom.make((get): ReadonlyArray<TimelineAttempt> => {
    previous = threadAttemptsOf(get(threadChatFamily(threadId)).runs, previous);
    return previous;
  }).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`agents-thread-attempts:${threadId}`),
  );
});

const NO_ATTEMPTS_ATOM = Atom.make<ReadonlyArray<TimelineAttempt>>(
  NO_ATTEMPTS,
).pipe(Atom.withLabel("agents-thread-attempts:none"));

/** The attempts of a thread's runs (none for no thread). */
export function useThreadAttempts(
  threadId: string | null,
): ReadonlyArray<TimelineAttempt> {
  return useAtomValue(
    threadId === null ? NO_ATTEMPTS_ATOM : threadAttemptsFamily(threadId),
  );
}

const NO_SUBTHREADS_ATOM = Atom.make<ReadonlyArray<Subthread>>([]).pipe(
  Atom.withLabel("agents-thread-subthreads:none"),
);

/** The sub-threads a thread started, as its own state says them (none for no thread). */
export function useThreadSubthreads(
  threadId: string | null,
): ReadonlyArray<Subthread> {
  return useAtomValue(
    threadId === null ? NO_SUBTHREADS_ATOM : threadSubthreadsFamily(threadId),
  );
}

const NO_CHAT_ATOM = Atom.make(NO_CHAT).pipe(
  Atom.withLabel("agents-thread-chat:none"),
);

/** The open thread's own state and summary (nothing for a draft). */
export function useThreadChat(threadId: string | null): ThreadChat {
  return useAtomValue(
    threadId === null ? NO_CHAT_ATOM : threadChatFamily(threadId),
  );
}

/** A thread's queue as its composer's queue strip draws it (threadQueue.ts). */
export function useThreadQueue(threadId: string): ThreadQueue {
  const chat = useThreadChat(threadId);
  return threadQueueOf(threadId, chat.state, chat.runs);
}

/** The reads ahead on their way, by thread: a second ask for one waits for the first. */
const prefetching = new Map<string, Promise<"kept" | "skipped" | "offline">>();

/** Read a thread before it is opened, so that opening it shows it at once (`useThreadPrefetch`). */
export function prefetchThread(
  threadId: string,
): Promise<"kept" | "skipped" | "offline"> {
  const asked = prefetching.get(threadId);
  if (asked !== undefined) return asked;
  const read = (async () => {
    const views = await threadViewsStore();
    if (views === undefined) return "offline" as const;
    const result = await views.prefetch(threadId);
    return result === "failed" ? ("offline" as const) : result;
  })().finally(() => prefetching.delete(threadId));
  prefetching.set(threadId, read);
  return read;
}

/**
 * The longest a thread that was clicked waits to be read before it is opened unread (its
 * messages then come in its own layout, "Loading messages..." over its composer).
 */
export const OPEN_WAITS_MS = 1_000;

/**
 * Resolves once opening the thread shows it at once: its state is held here (followed, left a
 * moment ago, or read ahead), or it has been read; or after `OPEN_WAITS_MS` whatever has come.
 * The router waits for it before it opens a thread (routes/_chat.$threadId.tsx), so that the
 * thread on screen stays until the next one can be drawn whole: never an empty view in between,
 * nor a new thread's composer under no messages. Resolves at once while the page is starting
 * (its picture of itself loading covers that, bootCurtain.ts), and for a thread the sidebar does
 * not list (its own load decides what to draw, ThreadRouteView).
 */
export async function threadReadyToOpen(
  threadId: string,
  longestMs = OPEN_WAITS_MS,
): Promise<void> {
  const views = viewsNow;
  if (views === undefined || views.held(threadId)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    prefetchThread(threadId),
    new Promise((done) => (timer = setTimeout(done, longestMs))),
  ]);
  clearTimeout(timer);
}

/** Read the next page of a thread's past (`Threads.loadPast`). */
export async function loadThreadPast(threadId: string) {
  const views = await threadViewsStore();
  return views === undefined
    ? { _tag: "noop" as const }
    : views.loadPast(threadId);
}

/**
 * A row of a thread with nothing left out of it: a tool call's whole output, which the timeline
 * leaves out past a size (threadTimeline.ts), made from the thread's state as it is now.
 */
export async function wholeThreadItem(threadId: string, itemId: string) {
  const views = await threadViewsStore();
  const chat = await views?.wholeChat(threadId);
  if (chat === undefined) return undefined;
  return createMessageItems()({
    threadId: chat.summary.id,
    createdAt: chat.summary.createdAt,
    state: chat.state,
    runs: chat.runs,
    idOf: chat.idOf,
    answered: chat.answered,
    inlineOutputLimit: Number.POSITIVE_INFINITY,
  }).get(itemId);
}

/**
 * Stop, from the composer's Stop button or the banner over it: the gateway's `threads.stop`
 * during a run (the queue waits), and on a thread at rest the commands it left running
 * (`Threads.stop` in @bb-box/agents-client).
 */
export const stopThreadCommand: AtomCommand<
  { readonly threadId: ThreadId },
  void,
  Error
> = {
  label: "agents-thread:stop",
  run: async (_registry, input) => {
    const views = await threadViewsStore();
    if (views === undefined)
      return AsyncResult.failure(
        Cause.fail(new Error("You are signed out. Sign in again.")),
      );
    try {
      await views.stop(input.threadId);
      return AsyncResult.success(undefined);
    } catch (error) {
      return AsyncResult.failure(
        Cause.fail(error instanceof Error ? error : new Error(String(error))),
      );
    }
  },
};
