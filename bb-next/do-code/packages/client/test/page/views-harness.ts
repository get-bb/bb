// A person's backend with threads the test keeps, and the page's view of one of them
// (threadViews.ts): what the timeline is drawn from, each time it changes, with when.
import { CallError } from "../../src/page/calls.ts";
import type { Viewer } from "../../src/page/viewer.ts";
import { createPersonHubs, type PersonHubsOptions, type ThreadEvents } from "../../src/page/hub.ts";
import type { FollowedThread } from "../../src/page/threadViews.ts";
import type { ThreadEvent, ThreadState, ThreadSummary } from "@do-code/protocol";
import { summaryOf, T0 } from "./harness.ts";

export type Gateway = {
  /** Answers an operation; undefined is a 404. */
  answer?(op: string, input: Record<string, unknown>): unknown;
  /** The thread's state, said first on its event stream and by `threads.state`. */
  state?: ThreadState;
  summary?: ThreadSummary;
  options?: Partial<PersonHubsOptions>;
};

export function openThread(threadId: string, gateway: Gateway = {}) {
  const mine = {
    role: "owner",
    inboxAt: T0,
    visitedAt: T0,
    pinnedAt: null,
    settledAt: null,
    snoozedUntil: null,
  } as never;
  const summary = gateway.summary ?? summaryOf({ id: threadId, viewer: mine });
  const asked: { op: string; input: Record<string, unknown> }[] = [];
  const open = { events: 0 };
  let say: (event: unknown) => void = () => {};
  const viewer = {
    user: { id: "user_1" },
    call: async (op: string, input: Record<string, unknown>) => {
      asked.push({ op, input });
      const own = gateway.answer?.(op, input);
      const body =
        own !== undefined
          ? own
          : op === "workspaces.list"
            ? { workspaces: [] }
            : op === "threads.list"
              ? { threads: input.archived === true ? [] : [summary] }
              : op === "threads.get"
                ? summary
                : op === "threads.state"
                  ? gateway.state
                  : { ok: true };
      if (body === undefined) throw new CallError(op, 404, "No such thread", "NotFound");
      return body;
    },
  } as unknown as Viewer;
  // The thread's topic, as the test says it: its state first, then what `say` is given.
  const threadEvents: ThreadEvents = async (_viewer, _threadId, signal) => {
    open.events++;
    const held: ThreadEvent[] =
      gateway.state === undefined ? [] : [{ type: "snapshot", state: gateway.state }];
    let wake: (() => void) | undefined;
    say = (event) => {
      held.push(event as ThreadEvent);
      wake?.();
    };
    return (async function* () {
      try {
        while (!signal.aborted) {
          while (held.length > 0) yield held.shift()!;
          await new Promise<void>((resolve) => {
            wake = resolve;
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      } finally {
        open.events--;
      }
    })();
  };
  const backend = createPersonHubs({
    pollMs: 60_000,
    lingerMs: 0,
    followWorkspace: async () => () => {},
    threadEvents,
    ...gateway.options,
  });
  const views = backend.views(viewer);
  const seen: { at: number; thread: FollowedThread }[] = [];
  const stop = views.follow(
    threadId,
    (thread) => void seen.push({ at: performance.now(), thread }),
  );
  return {
    backend,
    viewer,
    views,
    asked,
    open,
    seen,
    say: (event: unknown) => say(event),
    last: () => seen.at(-1)!.thread,
    stop,
  };
}
