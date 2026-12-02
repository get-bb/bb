import {
  PING_FRAME,
  PONG_FRAME,
  readSse,
  type PresenceUpdate,
  type ThreadEvent,
  type WorkspaceEvent,
} from "@do-code/protocol"

export type StreamOptions = {
  /** Origin of the deployment, or "" for same-origin requests from the web app. */
  readonly baseUrl: string
  readonly fetch?: typeof fetch
  readonly headers?: () => Record<string, string>
}

const RETRY_MIN_MS = 500
const RETRY_MAX_MS = 15_000

/**
 * Follow a thread: a snapshot, then every change, for as long as the returned function is not
 * called. A dropped connection is dialled again and starts from a fresh snapshot, so nothing
 * needs replaying.
 */
export function followThread(
  options: StreamOptions,
  threadId: string,
  handlers: {
    event(event: ThreadEvent): void
    /** The connection went, or came back. */
    connection?(state: "connecting" | "open" | "closed"): void
    /** The thread cannot be followed at all: it is gone, or not this person's to see. */
    gone?(status: number): void
  },
): () => void {
  const send = options.fetch ?? ((input, init) => fetch(input, init))
  const controller = new AbortController()
  let delay = RETRY_MIN_MS
  const run = async () => {
    while (!controller.signal.aborted) {
      handlers.connection?.("connecting")
      try {
        const response = await send(
          `${options.baseUrl}/api/v1/threads/${encodeURIComponent(threadId)}/events`,
          {
            headers: { accept: "text/event-stream", ...options.headers?.() },
            credentials: "include",
            signal: controller.signal,
          },
        )
        if (response.status === 404 || response.status === 403 || response.status === 401) {
          handlers.gone?.(response.status)
          return
        }
        if (!response.ok || response.body === null) throw new Error(`status ${response.status}`)
        handlers.connection?.("open")
        delay = RETRY_MIN_MS
        for await (const event of readSse<ThreadEvent>(response.body)) handlers.event(event)
      } catch {
        // Dialled again below.
      }
      if (controller.signal.aborted) return
      handlers.connection?.("closed")
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(delay * 2, RETRY_MAX_MS)
    }
  }
  void run()
  return () => controller.abort()
}

/** The part of a WebSocket this uses, so a platform's own can be passed in. */
type SocketLike = {
  send(data: string): void
  close(): void
  addEventListener(type: "open" | "close" | "error", listener: () => void): void
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
}

const PING_MS = 25_000

/**
 * Join a workspace: hear who is where, which threads changed and what to fetch again, and say
 * where this tab is. Dials again when the connection drops.
 */
export function joinWorkspace(
  options: { baseUrl: string; socket?: (url: string) => SocketLike },
  workspaceId: string,
  handlers: {
    event(event: WorkspaceEvent): void
    connection?(state: "connecting" | "open" | "closed"): void
  },
): { update(update: PresenceUpdate): void; close(): void } {
  let closed = false
  let socket: SocketLike | undefined
  let open = false
  let last: PresenceUpdate | undefined
  let delay = RETRY_MIN_MS
  let ping: ReturnType<typeof setInterval> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  const origin = options.baseUrl === "" ? globalThis.location.origin : options.baseUrl
  const url = `${origin.replace(/^http/, "ws")}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/socket`
  const dial = () => {
    if (closed) return
    handlers.connection?.("connecting")
    const current = (options.socket ?? ((address) => new WebSocket(address) as SocketLike))(url)
    socket = current
    current.addEventListener("open", () => {
      open = true
      delay = RETRY_MIN_MS
      handlers.connection?.("open")
      if (last !== undefined) current.send(JSON.stringify(last))
      // Keeps the connection from being closed as idle; the runtime answers without waking the actor.
      ping = setInterval(() => current.send(PING_FRAME), PING_MS)
    })
    current.addEventListener("message", (event) => {
      if (typeof event.data !== "string" || event.data === PONG_FRAME) return
      try {
        handlers.event(JSON.parse(event.data) as WorkspaceEvent)
      } catch {
        // Not for us.
      }
    })
    const ended = () => {
      if (socket !== current) return
      socket = undefined
      open = false
      clearInterval(ping)
      if (closed) return
      handlers.connection?.("closed")
      retry = setTimeout(dial, delay)
      delay = Math.min(delay * 2, RETRY_MAX_MS)
    }
    current.addEventListener("close", ended)
    current.addEventListener("error", ended)
  }
  dial()
  return {
    update(update) {
      last = update
      if (open) socket?.send(JSON.stringify(update))
    },
    close() {
      closed = true
      clearInterval(ping)
      clearTimeout(retry)
      socket?.close()
    },
  }
}
