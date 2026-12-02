// A person's gateway with threads the test keeps, and the page's view of one of them
// (threadViews.ts): what the timeline is drawn from, each time it changes, with when.
import { encodeSse } from "@do-code/protocol"
import type { Viewer } from "../../src/page/viewer.ts"
import { createPersonHubs, type PersonHubsOptions } from "../../src/page/hub.ts"
import type { FollowedThread } from "../../src/page/threadViews.ts"
import type { ThreadState, ThreadSummary } from "@do-code/protocol"
import { summaryOf, T0 } from "./harness.ts"

export type Gateway = {
  /** Answers an operation; undefined is a 404. */
  answer?(op: string, input: Record<string, unknown>): unknown
  /** The thread's state, said first on its event stream and by `threads.state`. */
  state?: ThreadState
  summary?: ThreadSummary
  options?: Partial<PersonHubsOptions>
}

export function openThread(threadId: string, gateway: Gateway = {}) {
  const mine = { role: "owner", inboxAt: T0, visitedAt: T0, pinnedAt: null, settledAt: null, snoozedUntil: null } as never
  const summary = gateway.summary ?? summaryOf({ id: threadId, viewer: mine })
  const asked: { op: string; input: Record<string, unknown> }[] = []
  const open = { events: 0 }
  let say: (event: unknown) => void = () => {}
  const viewer = {
    user: { id: "user_1" },
    origin: "http://do-code.test",
    call: async (path: string, init?: RequestInit) => {
      if (path.endsWith("/events")) {
        open.events++
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            say = (event) => controller.enqueue(encodeSse(event))
            if (gateway.state !== undefined) say({ type: "snapshot", state: gateway.state })
            init?.signal?.addEventListener("abort", () => {
              open.events--
              controller.error(new Error("aborted"))
            })
          },
        })
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      const op = decodeURIComponent(path.split("/").at(-1)!)
      const input = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      asked.push({ op, input })
      const own = gateway.answer?.(op, input)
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
                  : { ok: true }
      return body === undefined ? Response.json({ error: "No such thread" }, { status: 404 }) : Response.json(body)
    },
  } as unknown as Viewer
  const backend = createPersonHubs({ pollMs: 60_000, lingerMs: 0, followWorkspace: async () => () => {}, ...gateway.options })
  const views = backend.views(viewer)
  const seen: { at: number; thread: FollowedThread }[] = []
  const stop = views.follow(threadId, (thread) => void seen.push({ at: performance.now(), thread }))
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
  }
}
