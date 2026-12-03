// Hearing Do Code's backend over its two topics, as an open tab heard its sockets: the member's
// (what a workspace's socket told: rows, presence, "ask again"), keyed by the member's id, and a
// thread's, keyed by its id, from a snapshot on. Subscribe first, then read: the snapshot is
// read (`threads.state`) once the subscription is in place, so nothing falls between the two,
// and read again whenever the platform says events were missed or the backend says to
// (`reread`). Each item of a thread's topic carries where it stands (`at`, numbered by the
// backend), and the state read says the item it is as of: every item heard, before the read was
// answered or after, is placed by `placeThreadItem` (skipped, applied, or the state read again).
import {
  placeThreadItem,
  THREAD_AWAY_MS,
  type ThreadEvent,
  type ThreadMark,
  type ThreadState,
  type ThreadStateAt,
  type ThreadTopicItem,
  type WorkspaceEvent,
} from "@do-code/protocol";
import { CallError, Unreached } from "./calls.ts";
import type { PageHost } from "./host.ts";
import type { FollowWorkspace, ThreadEvents } from "./hub.ts";

/**
 * Hear the one workspace as a member's tab does. Every thread starts in the workspace the frame
 * was opened in, so there is nothing to hear of any other (the backend's personal one): it is
 * followed by nothing, and never ends.
 */
export function followWorkspaceByTopic(host: PageHost): FollowWorkspace {
  return async (viewer, workspaceId, handlers) => {
    if (workspaceId !== host.workspace) return () => {};
    let open = true;
    let stop: (() => void) | undefined;
    const ended = () => {
      if (!open) return;
      open = false;
      handlers.closed();
    };
    stop = await host
      .subscribe("member", viewer.user.id, {
        event: (event) => {
          if (!open) return;
          // Events were dropped on the way (too many waited): let go, and what follows the
          // workspace lists it again and follows it anew, as after a socket that closed.
          if ((event as WorkspaceEvent).type === "reread") {
            stop?.();
            return ended();
          }
          handlers.event(event as WorkspaceEvent);
        },
        // Events were missed: what follows the workspace reads its list again, as after a
        // socket that closed.
        gone: ended,
        refused: ended,
      })
      .catch(() => undefined);
    if (stop === undefined) return undefined;
    return () => {
      open = false;
      stop();
    };
  };
}

export type ThreadTopicOptions = {
  /**
   * Told when the backend is away: a thread at work said nothing for `quietMs`, not even that it
   * is alive, or a read did not reach the backend. The page says it is reconnecting.
   */
  unreachable?: () => void;
  /**
   * How long a thread at work may say nothing before its backend is taken to be away: the
   * protocol's `THREAD_AWAY_MS`, a few of the backend's `alive` beats.
   */
  quietMs?: number;
};

/** How long a read that did not reach the backend waits to be made again. */
const READ_AGAIN_MS = 1_500;
/**
 * How many times a read asked for by the topic (a `reread`, a gap) is made before the follow
 * ends, for what follows the thread to open it again from the start (`createThreads`' pump).
 */
const READ_TRIES = 8;
/** How long a read the backend could not answer yet (`Unavailable`) waits to be made again. */
const UNAVAILABLE_AGAIN_MS = 250;
/** How many times a read answered `Unavailable` is made again before it is taken as a failure. */
const UNAVAILABLE_TRIES = 40;
/**
 * The most items kept while the state is read. Past it they are let go, and the state is read
 * once more after the read on its way: it holds them.
 */
export const WAITING_MAX = 256;

/** The backend's thread is starting (its publisher is not ready): read again in a moment. */
const isUnavailable = (error: unknown) =>
  error instanceof CallError && error.code === "Unavailable";

/**
 * The person may no longer read the thread: the platform ended its subscription (Forbidden), or
 * the backend refused it or a read of it as gone or not theirs. Not a call that got no answer,
 * and not one of an operation the backend does not serve (`NotServed`, 501).
 */
export const isAccessLost = (error: unknown) =>
  error instanceof CallError && (error.status === 403 || error.status === 404);

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Follow a thread on its topic. The thread's state is read once subscribed, and handed out as
 * the first event (a snapshot), as the thread's socket began. A thread that cannot be read
 * says its status (404 or 403 where it is gone or not theirs, else 502, to be tried again).
 *
 * One read is on its way at a time; a read asked for meanwhile is made once, after it. What the
 * topic says while a read is on its way waits for it (at most `WAITING_MAX` items), and is
 * placed after it up to the first item that asks for a read: the read after has the rest.
 *
 * Losing access is one event at the end (`closed`, reason `access`): nothing that waited is
 * handed out, and no read still on its way is. Aborting `signal` (the follower let go) ends the
 * follow at once, from before the subscription is made; nothing is handed out after.
 *
 * The platform does not tell a frame that an app's backend stopped, and asking a backend that
 * is away is a failed request in the browser's console. So a thread at work that has been quiet
 * too long is taken to be away, without asking: the subscription stays, and what the backend
 * publishes once it is started again (`reread` first) is heard on it.
 */
export function threadEventsByTopic(
  host: PageHost,
  options: ThreadTopicOptions = {},
): ThreadEvents {
  const quietMs = options.quietMs ?? THREAD_AWAY_MS;
  return async (viewer, threadId, signal) => {
    if (signal.aborted) return { status: 0 };
    /** What is ready to hand out, in order. */
    const out: ThreadEvent[] = [];
    /** What arrived while the state was being read, placed once it is. */
    let waiting: ThreadTopicItem[] = [];
    /** The item the state handed out last is as of. */
    let held: ThreadMark = { generation: "", seq: 0 };
    /** A read is on its way. */
    let reading = true;
    /** A read was asked for while one was on its way: it is made once, after it. */
    let again = false;
    /** The follow is over: let go of, ended, or access lost. Nothing more is handed out. */
    let over = false;
    /** It ended because the person may no longer read the thread. */
    let lost = false;
    let busy = false;
    let heardAt = Date.now();
    /** Said to be away since it was last heard. */
    let away = false;
    let wake: (() => void) | undefined;
    let stop: (() => void) | undefined;
    let watch: ReturnType<typeof setInterval> | undefined;
    /** Let go of the topic: nothing that waits is placed, and no read is taken. */
    const finish = () => {
      over = true;
      waiting = [];
      clearInterval(watch);
      const stopping = stop;
      stop = undefined;
      stopping?.();
      wake?.();
    };
    /** The follower let go: nothing more is handed out, not even what was ready. */
    const aborted = () => {
      out.length = 0;
      finish();
    };
    /** Access is gone: what was ready is dropped, and `closed` is the last event. */
    const lose = () => {
      if (over) return;
      lost = true;
      out.length = 0;
      out.push({ type: "closed", reason: "access" });
      finish();
    };
    /** The topic or a read failed for now: what follows the thread opens it again. */
    const end = () => finish();
    signal.addEventListener("abort", aborted, { once: true });
    const hand = (event: ThreadEvent) => {
      if (event.type === "snapshot") busy = event.state.busy;
      else if (event.type === "busy") busy = event.busy;
      out.push(event);
      wake?.();
    };
    /** Place an item against the state held. False: it asks for a read, and placing stops. */
    const take = (item: ThreadTopicItem): boolean => {
      const place = placeThreadItem(held, item);
      if (place === "reread") {
        reread();
        return false;
      }
      if (place === "skip") return true;
      held = item.at;
      const { at: _at, ...event } = item;
      hand(event as ThreadEvent);
      return true;
    };
    /**
     * Read the thread: the state, and the item it is as of. `Unavailable` (its publisher is
     * starting) is asked again in a moment, a few times, and said to nobody. Undefined: the
     * follow is over, and the answer is not to be taken.
     */
    const read = async (): Promise<{ state: ThreadState; at: ThreadMark } | undefined> => {
      for (let tries = 1; ; tries++) {
        try {
          const { at, ...state } = (await viewer.call(
            "threads.state",
            { threadId },
            { signal },
          )) as ThreadStateAt;
          if (over) return undefined;
          if (at === null) throw new CallError("threads.state", 422, "", "Unavailable");
          return { state, at };
        } catch (error) {
          if (over) return undefined;
          if (!isUnavailable(error) || tries >= UNAVAILABLE_TRIES) throw error;
          await wait(UNAVAILABLE_AGAIN_MS);
          if (over) return undefined;
        }
      }
    };
    /** Take a read: its state replaces what was handed out, and what waited is placed after it. */
    const took = (answer: { state: ThreadState; at: ThreadMark } | undefined) => {
      if (over || answer === undefined) return;
      held = answer.at;
      out.length = 0;
      hand({ type: "snapshot", state: answer.state });
      reading = false;
      // Asked for while it was on its way (or what waited was let go): read once more first,
      // and place what waits after that one.
      if (again) {
        again = false;
        return reread();
      }
      const items = waiting;
      waiting = [];
      for (const item of items) if (!take(item)) return;
    };
    /** Read the state again; what arrives meanwhile is placed after it. */
    const reread = () => {
      if (over) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      void readAgain();
    };
    /** A read asked for by the topic, made again while the backend is away, a few times. */
    const readAgain = async () => {
      for (let tries = 1; ; tries++) {
        try {
          return took(await read());
        } catch (error) {
          if (over) return;
          if (isAccessLost(error)) return lose();
          if (!(error instanceof Unreached) && !isUnavailable(error)) return end();
          // The backend is starting again: read once more in a moment.
          if (error instanceof Unreached) options.unreachable?.();
          if (tries >= READ_TRIES) return end();
          await wait(READ_AGAIN_MS);
          if (over) return;
        }
      }
    };
    /** The status a follow that did not begin ends with: the refusal's own where access is lost. */
    const statusNow = (error?: unknown) =>
      isAccessLost(error) ? statusOf(error) : lost ? 403 : signal.aborted ? 0 : statusOf(error);
    try {
      const stopping = await host.subscribe("thread", threadId, {
        event: (raw) => {
          if (over) return;
          heardAt = Date.now();
          away = false;
          const item = raw as ThreadTopicItem;
          // Said only so that the page knows the backend is there; heard, it is done with.
          if (item.type === "alive") return;
          if (!reading) {
            take(item);
            return;
          }
          waiting.push(item);
          if (waiting.length > WAITING_MAX) {
            waiting = [];
            again = true;
          }
        },
        gone: reread,
        refused: (error) => (isAccessLost(error) ? lose() : end()),
      });
      stop = stopping;
    } catch (error) {
      signal.removeEventListener("abort", aborted);
      return { status: statusNow(error) };
    }
    // Let go of (or refused) while it was being made: it is let go of now, and nothing is read.
    if (over) {
      signal.removeEventListener("abort", aborted);
      finish();
      return { status: statusNow() };
    }
    let first: { state: ThreadState; at: ThreadMark } | undefined;
    try {
      first = await read();
    } catch (error) {
      if (isAccessLost(error)) lost = true;
      signal.removeEventListener("abort", aborted);
      finish();
      return { status: statusNow(error) };
    }
    if (over || first === undefined) {
      signal.removeEventListener("abort", aborted);
      finish();
      return { status: statusNow() };
    }
    took(first);
    // A thread at work that has said nothing for too long: its backend is away.
    watch = setInterval(() => {
      if (over || away || !busy || reading || Date.now() - heardAt < quietMs) return;
      away = true;
      options.unreachable?.();
    }, quietMs / 4);
    return (async function* () {
      try {
        for (;;) {
          while (out.length > 0) yield out.shift()!;
          if (over) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      } finally {
        signal.removeEventListener("abort", aborted);
        finish();
      }
    })();
  };
}
const statusOf = (error: unknown) => {
  const said = error instanceof CallError ? error.status : undefined;
  return said === 404 || said === 403 || said === 401 ? said : 502;
};
