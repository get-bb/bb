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
   * How long a thread at work may say nothing before its backend is taken to be away: a few of
   * the backend's `alive` beats (`ALIVE_MS`, a second).
   */
  quietMs?: number;
};

/** How long a read that did not reach the backend waits to be made again. */
const READ_AGAIN_MS = 1_500;
/** How long a read the backend could not answer yet (`Unavailable`) waits to be made again. */
const UNAVAILABLE_AGAIN_MS = 250;
/** How many times a read answered `Unavailable` is made again before it is taken as a failure. */
const UNAVAILABLE_TRIES = 40;

/** The backend's thread is starting (its publisher is not ready): read again in a moment. */
const isUnavailable = (error: unknown) =>
  error instanceof CallError && error.code === "Unavailable";

/**
 * Follow a thread on its topic. The thread's state is read once subscribed, and handed out as
 * the first event (a snapshot), as the thread's socket began. A thread that cannot be read
 * says its status (404 or 403 where it is gone or not theirs, else 502, to be tried again).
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
  const quietMs = options.quietMs ?? 3_500;
  return async (viewer, threadId, signal) => {
    /** What is ready to hand out, in order. */
    const out: ThreadEvent[] = [];
    /** What arrived while the state was being read, placed once it is. */
    const pending: ThreadTopicItem[] = [];
    /** The item the state handed out last is as of. */
    let held: ThreadMark = { generation: "", seq: 0 };
    let reading = true;
    let again = false;
    let over = false;
    let busy = false;
    let heardAt = Date.now();
    /** Said to be away since it was last heard. */
    let away = false;
    let wake: (() => void) | undefined;
    const end = () => {
      over = true;
      wake?.();
    };
    const hand = (event: ThreadEvent) => {
      if (event.type === "snapshot") busy = event.state.busy;
      else if (event.type === "busy") busy = event.busy;
      out.push(event);
      wake?.();
    };
    const take = (item: ThreadTopicItem) => {
      // Said only so that the page knows the backend is there; heard, it is done with.
      if (item.type === "alive") return;
      const place = placeThreadItem(held, item);
      if (place === "reread") return reread();
      if (place === "skip") return;
      held = item.at;
      const { at: _at, ...event } = item;
      hand(event as ThreadEvent);
    };
    /**
     * Read the thread: the state, and the item it is as of. `Unavailable` (its publisher is
     * starting) is asked again in a moment, a few times, and said to nobody.
     */
    const read = async () => {
      for (let tries = 1; ; tries++) {
        try {
          const { at, ...state } = (await viewer.call("threads.state", {
            threadId,
          })) as ThreadStateAt;
          if (at === null) throw new CallError("threads.state", 422, "", "Unavailable");
          return { state, at };
        } catch (error) {
          if (!isUnavailable(error) || tries >= UNAVAILABLE_TRIES || over) throw error;
          await new Promise((resolve) => setTimeout(resolve, UNAVAILABLE_AGAIN_MS));
        }
      }
    };
    /** Read the state again; what arrives meanwhile is placed after it. */
    const reread = () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      attempt();
    };
    /** Take a read: its state replaces what was handed out, and what waited is placed after it. */
    const took = ({ state, at }: { state: ThreadState; at: ThreadMark }) => {
      held = at;
      out.length = 0;
      hand({ type: "snapshot", state });
      reading = false;
      for (const item of pending.splice(0)) take(item);
      if (again) {
        again = false;
        reread();
      }
    };
    /** One read of a reread: what arrives meanwhile waits for it, even while it is tried again. */
    const attempt = () => {
      void read().then(took, (error: unknown) => {
        if (!(error instanceof Unreached) && !isUnavailable(error)) return end();
        // The backend is starting again: read once more in a moment.
        if (error instanceof Unreached) options.unreachable?.();
        setTimeout(() => {
          if (!over) attempt();
        }, READ_AGAIN_MS);
      });
    };
    let stop: (() => void) | undefined;
    try {
      stop = await host.subscribe("thread", threadId, {
        event: (event) => {
          if (over) return;
          heardAt = Date.now();
          away = false;
          if (reading) pending.push(event as ThreadTopicItem);
          else take(event as ThreadTopicItem);
        },
        gone: reread,
        refused: end,
      });
    } catch (error) {
      return { status: statusOf(error) };
    }
    try {
      took(await read());
    } catch (error) {
      stop();
      return { status: statusOf(error) };
    }
    // A thread at work that has said nothing for too long: its backend is away.
    const watch = setInterval(() => {
      if (over || away || !busy || reading || Date.now() - heardAt < quietMs) return;
      away = true;
      options.unreachable?.();
    }, quietMs / 4);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(watch);
      end();
      stop?.();
    };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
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
        close();
      }
    })();
  };
}
const statusOf = (error: unknown) => {
  const said = error instanceof CallError ? error.status : undefined;
  return said === 404 || said === 403 || said === 401 ? said : 502;
};
