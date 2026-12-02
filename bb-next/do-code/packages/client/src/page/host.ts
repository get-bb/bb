// Where the page runs, reaching the server as the signed-in person does from any page of theirs.
// Everything the page needs of the server is a gateway operation (`POST /api/v1/ops/<op>`,
// calls.ts) or one of the gateway's sockets (a workspace's events, a thread's), so its host is
// those two doors and nothing more. A browser's is `browserHost` (index.ts); a test gives its
// own. The client imports nothing that runs from @do-code/server and no Node module
// (`test/portable.test.ts`).

/** A WebSocket to the gateway, once it is open: the part of one the page uses. */
export type GatewaySocket = {
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
  addEventListener(type: "close" | "error", listener: () => void): void
}

export type PageHost = {
  /** The deployment's origin: the page's own, where the gateway answers. */
  origin: string
  /**
   * The gateway, as the signed-in person: a request to `origin` sent with their session (the
   * page's cookie). Every operation (`/api/v1/ops/<op>`) and every other door under `/api/v1`.
   */
  fetch(request: Request): Promise<Response>
  /**
   * Open a socket to the gateway as the person (`/api/v1/workspaces/:id/socket`,
   * `/api/v1/threads/:id/socket`): resolves once it is open, or with undefined when it could not
   * be opened, whatever the reason. Without it the page reads the list again every two seconds
   * and follows a thread over its event stream (`GET /api/v1/threads/:id/events`).
   */
  openSocket?(url: URL): Promise<GatewaySocket | undefined>
}

/** The signed-in person, as the page knows them: who the session is (`GET /api/v1/session`). */
export type SessionUser = { id: string; name: string; email: string; image?: string | null }
