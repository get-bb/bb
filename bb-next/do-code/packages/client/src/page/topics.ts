// Hearing Do Code's backend over its two topics, as an open tab heard its sockets: the member's
// (what a workspace's socket told: rows, presence, "ask again"), keyed by the member's id, and a
// thread's, keyed by its id, from a snapshot on. Subscribe first, then read: the snapshot is
// read (`threads.state`) once the subscription is in place, so nothing falls between the two,
// and read again whenever the platform says events were missed or the backend says an event
// was too large to publish (`reread`).
import type { ThreadEvent, ThreadState, WorkspaceEvent } from "@do-code/protocol";
import { CallError } from "./calls.ts";
import type { PageHost } from "./host.ts";
import type { FollowWorkspace, ThreadEvents } from "./hub.ts";

/** Hear the one workspace as a member's tab does. Undefined for any other, or when refused. */
export function followWorkspaceByTopic(host: PageHost): FollowWorkspace {
  return async (viewer, workspaceId, handlers) => {
    if (workspaceId !== host.workspace) return undefined;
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

/**
 * Follow a thread on its topic. The thread's state is read once subscribed, and handed out as
 * the first event (a snapshot), as the thread's socket began. A thread that cannot be read
 * says its status (404 or 403 where it is gone or not theirs, else 502, to be tried again).
 */
export function threadEventsByTopic(host: PageHost): ThreadEvents {
  return async (viewer, threadId, signal) => {
    const held: ThreadEvent[] = [];
    let over = false;
    let wake: (() => void) | undefined;
    let rereading: Promise<void> | undefined;
    const push = (event: ThreadEvent) => {
      held.push(event);
      wake?.();
    };
    const end = () => {
      over = true;
      wake?.();
    };
    const read = async () => {
      const state = (await viewer.call("threads.state", { threadId })) as ThreadState;
      return { type: "snapshot", state } satisfies ThreadEvent;
    };
    // Read again (a missed stretch, a `reread`): the newest snapshot replaces what was held.
    const reread = () => {
      rereading ??= read()
        .then((snapshot) => {
          held.length = 0;
          push(snapshot);
        }, end)
        .finally(() => {
          rereading = undefined;
        });
    };
    let stop: (() => void) | undefined;
    try {
      stop = await host.subscribe("thread", threadId, {
        event: (event) => {
          if (over) return;
          if ((event as { type?: unknown }).type === "reread") reread();
          else push(event as ThreadEvent);
        },
        gone: reread,
        refused: end,
      });
    } catch (error) {
      return { status: statusOf(error) };
    }
    let first: ThreadEvent;
    try {
      first = await read();
    } catch (error) {
      stop();
      return { status: statusOf(error) };
    }
    held.unshift(first);
    const close = () => {
      if (over) return;
      end();
      stop?.();
    };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
    return (async function* () {
      try {
        for (;;) {
          while (held.length > 0) yield held.shift()!;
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
