// Hearing the gateway over its sockets, as an open tab does: a workspace's events (the sidebar's
// rows) and a thread's events from a snapshot on. A thread's actor holds its end of a socket for
// hibernation, so a thread at rest that someone has open is unloaded like any other, and tells
// the socket from a snapshot when it is next loaded; its event stream, read over HTTP, held it in
// memory for as long as the page was open.
import type { WorkspaceEvent } from "@do-code/protocol"
import { runCall } from "./calls.ts"
import type { PageHost } from "./host.ts"
import type { Viewer } from "./viewer.ts"
import type { FollowWorkspace, ThreadEvents } from "./hub.ts"
import type { ThreadEvent } from "@do-code/protocol"

type Opener = Required<Pick<PageHost, "openSocket">>

const socketUrl = (viewer: Viewer, path: string): URL => {
  const url = new URL(path, viewer.origin)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  return url
}

/** Hear a workspace as a member's tab does. Undefined when its socket could not be opened. */
export function followWorkspaceBySocket(host: Opener): FollowWorkspace {
  return async (viewer, workspaceId, handlers) => {
    const socket = await host.openSocket(
      socketUrl(viewer, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/socket`),
    )
    if (socket === undefined) return undefined
    let open = true
    const ended = () => {
      if (!open) return
      open = false
      handlers.closed()
    }
    socket.addEventListener("message", (event) => {
      if (!open || typeof event.data !== "string") return
      try {
        handlers.event(JSON.parse(event.data) as WorkspaceEvent)
      } catch {
        // Not an event: a pong, or something newer than this front.
      }
    })
    socket.addEventListener("close", ended)
    socket.addEventListener("error", ended)
    return () => {
      if (!open) return
      open = false
      try {
        socket.close(1000, "")
      } catch {
        // Already closed.
      }
    }
  }
}

/**
 * Follow a thread over the socket its actor holds for hibernation. A socket that could not be
 * opened says nothing of why (a browser is not told the status of a refused upgrade), so the
 * thread is asked for once (`threads.get`): refused as the stream would be, with 404 or 403
 * where it is gone or not theirs to read, and otherwise 502, to be tried again.
 */
export function threadEventsBySocket(host: Opener): ThreadEvents {
  return async (viewer, threadId, signal) => {
    const socket = await host.openSocket(
      socketUrl(viewer, `/api/v1/threads/${encodeURIComponent(threadId)}/socket`),
    )
    if (socket === undefined) {
      const status = await runCall(viewer, { op: "threads.get", input: { threadId } }).then(
        () => 502,
        (error: unknown) => {
          const said = (error as { status?: unknown }).status
          return said === 404 || said === 403 || said === 401 ? said : 502
        },
      )
      return { status }
    }
    const held: ThreadEvent[] = []
    let over = false
    let wake: (() => void) | undefined
    const ended = () => {
      over = true
      wake?.()
    }
    const close = () => {
      if (over) return
      ended()
      try {
        socket.close(1000, "")
      } catch {
        // Already closed.
      }
    }
    socket.addEventListener("message", (event) => {
      if (over || typeof event.data !== "string") return
      try {
        held.push(JSON.parse(event.data) as ThreadEvent)
      } catch {
        return
      }
      wake?.()
    })
    socket.addEventListener("close", ended)
    socket.addEventListener("error", ended)
    if (signal.aborted) close()
    else signal.addEventListener("abort", close, { once: true })
    return (async function* () {
      try {
        for (;;) {
          while (held.length > 0) yield held.shift()!
          if (over) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = undefined
        }
      } finally {
        signal.removeEventListener("abort", close)
        close()
      }
    })()
  }
}
