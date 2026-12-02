// Hearing Do Code's backend over its two topics, as an open tab heard its sockets: the member's
// (what a workspace's socket told: rows, presence, "ask again"), keyed by the member's id, and a
// thread's, keyed by its id, from a snapshot on. Subscribe first, then read: the snapshot is
// read (`threads.state`) once the subscription is in place, so nothing falls between the two,
// and read again whenever the platform says events were missed or the backend says to
// (`reread`). The events are not handed the positions the platform gave them, so each carries a
// `seq` from the backend, and the state read says the last `seq` it holds: only the events after
// it are applied, whether they arrived before the read was answered or after.
import type { ThreadEvent, ThreadStateAt, WorkspaceEvent } from "@do-code/protocol";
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
    const ended = () => {
      if (!open) return;
      open = false;
      handlers.closed();
    };
    const stop = await host
      .subscribe("member", viewer.user.id, {
        event: (event) => {
          if (open) handlers.event(event as WorkspaceEvent);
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

/** An event as the thread's topic carries it: with the backend's `seq`. */
type Stamped = (ThreadEvent | { type: "reread" } | { type: "alive" }) & { seq?: number };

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
    /** What arrived while the state was being read. */
    const pending: Stamped[] = [];
    /** The `seq` of the state last read; undefined where it did not say one. */
    let at: number | undefined;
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
    const after = (event: Stamped) => at === undefined || event.seq === undefined || event.seq > at;
    const hand = (event: ThreadEvent) => {
      if (event.type === "snapshot") busy = event.state.busy;
      else if (event.type === "busy") busy = event.busy;
      out.push(event);
      wake?.();
    };
    const take = (event: Stamped) => {
      if (event.type === "alive") return;
      if (event.type === "reread") {
        if (after(event)) reread();
      } else if (after(event)) hand(event as ThreadEvent);
    };
    const read = async () => {
      const {
        position: _position,
        seq,
        ...state
      } = (await viewer.call("threads.state", {
        threadId,
      })) as ThreadStateAt;
      return { state, seq };
    };
    /** Read the state again: what was held and is in it is dropped, the rest applied after it. */
    const reread = () => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      attempt();
    };
    /** One read of a reread: what arrives meanwhile waits for it, even while it is tried again. */
    const attempt = () => {
      void read().then(
        ({ state, seq }) => {
          at = seq;
          const kept = [...out.filter((event) => after(event)), ...pending.splice(0)];
          out.length = 0;
          hand({ type: "snapshot", state });
          reading = false;
          for (const event of kept) take(event);
          if (again) {
            again = false;
            reread();
          }
        },
        (error: unknown) => {
          if (!(error instanceof Unreached)) return end();
          // The backend is starting again: read once more in a moment.
          options.unreachable?.();
          setTimeout(() => {
            if (!over) attempt();
          }, READ_AGAIN_MS);
        },
      );
    };
    let stop: (() => void) | undefined;
    try {
      stop = await host.subscribe("thread", threadId, {
        event: (event) => {
          if (over) return;
          heardAt = Date.now();
          away = false;
          if (reading) pending.push(event as Stamped);
          else take(event as Stamped);
        },
        gone: reread,
        refused: end,
      });
    } catch (error) {
      return { status: statusOf(error) };
    }
    try {
      const first = await read();
      at = first.seq;
      hand({ type: "snapshot", state: first.state });
    } catch (error) {
      stop();
      return { status: statusOf(error) };
    }
    reading = false;
    for (const event of pending.splice(0)) take(event);
    if (again) {
      again = false;
      reread();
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
