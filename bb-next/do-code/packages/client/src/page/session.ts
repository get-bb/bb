// Who is signed in, as the page knows them, and their hub: the threads the page follows, the
// composer's commands and the answers to requests (hub.ts), reached through the page's host
// (host.ts). `hold` keeps the person's hub while the page's connection is up.
import type { PageHost, SessionUser } from "./host.ts"
import type { PersonHubs, Viewer } from "./viewer.ts"
import { createLooks, type Looks } from "../panels/index.ts"
import { followWorkspaceBySocket, threadEventsBySocket } from "./sockets.ts"
import { createPersonHubs, type FollowWorkspace, type ThreadEvents } from "./hub.ts"
import type { ThreadViews } from "./threadViews.ts"
import type { ThreadCommands } from "./threadCommands.ts"
import type { Threads } from "../thread.ts"
import type { ThreadRows } from "../threadRows.ts"
import { createUploads } from "./uploads.ts"

export type SessionOptions = {
  /** The people's hubs. Without them: the deployment's own threads. */
  hubs?: PersonHubs
  /**
   * How to hear a workspace's events; see `FollowWorkspace`. Without it: over the host's
   * sockets, and where the host has none the list is read again every two seconds.
   */
  followWorkspace?: FollowWorkspace
  /** How to follow a thread; see `ThreadEvents`. Without it: over the host's sockets. */
  threadEvents?: ThreadEvents
  /** How long the person's hub outlives the page's connection (a test's: none). Default a minute. */
  lingerMs?: number
  /** Told when the gateway was not reached for the person's list; see `PersonHubsOptions`. */
  unreachable?: () => void
  /**
   * Who was last signed in here, kept where the page keeps things (index.ts: local storage):
   * a page loaded while the gateway cannot be reached is answered as that person, and draws
   * what it kept of their threads, with the client saying the server is not reached.
   */
  remember?: { read(): SessionUser | undefined; write(user: SessionUser | undefined): void }
  /** The person's rows as the page keeps them for its sidebar; see `PersonHubsOptions.rows`. */
  rows?: (viewer: Viewer) => ThreadRows
  /** The threads the page follows for its timeline; see `PersonHubsOptions.threads`. */
  threads?: (viewer: Viewer) => Threads
}

export type Session = {
  /**
   * Who is signed in, as the gateway says (`/api/v1/session`); undefined when nobody is. Asked
   * once and kept, unless `fresh`: then the gateway is asked again, and must answer.
   */
  viewer(fresh?: boolean): Promise<Viewer | undefined>
  /**
   * Keep what the page keeps for this person (their hub) while its connection is up; what is
   * returned lets go of it (`@do-code/client`'s connection).
   */
  hold(viewer: Viewer): () => void
  /**
   * What the threads it follows hold and say happened, for the page's panels: the open thread's
   * resources, and when its repository may have changed (`@do-code/client`'s panels).
   */
  readonly looks: Looks
  /** The person's threads as the page's timeline draws them (threadViews.ts). */
  views(viewer: Viewer): ThreadViews
  /** The composer's commands, as this person (threadCommands.ts). */
  commands(viewer: Viewer): ThreadCommands
}

/** Who a browser's session is, or nobody: `{ user: SessionUser | null }` (the gateway's). */
const SESSION_USER_PATH = "/api/v1/session"

export function createSession(host: PageHost, options: SessionOptions = {}): Session {
  const looks = createLooks()
  const uploads = createUploads()
  const followWorkspace =
    options.followWorkspace ??
    (host.openSocket === undefined
      ? undefined
      : followWorkspaceBySocket({ openSocket: host.openSocket }))
  const threadEvents =
    options.threadEvents ??
    (host.openSocket === undefined ? undefined : threadEventsBySocket({ openSocket: host.openSocket }))
  const hubs =
    options.hubs ??
    createPersonHubs({
      looks,
      uploads,
      ...(followWorkspace === undefined ? {} : { followWorkspace }),
      ...(threadEvents === undefined ? {} : { threadEvents }),
      ...(options.lingerMs === undefined ? {} : { lingerMs: options.lingerMs }),
      ...(options.unreachable === undefined ? {} : { unreachable: options.unreachable }),
      ...(options.rows === undefined ? {} : { rows: options.rows }),
      ...(options.threads === undefined ? {} : { threads: options.threads }),
    })
  const viewerOf = (user: SessionUser): Viewer => ({
    user,
    origin: host.origin,
    call: (path, init) => host.fetch(new Request(new URL(path, host.origin), init)),
  })
  /** The gateway as nobody in particular: what asks who is signed in. */
  const anyone: Pick<Viewer, "origin" | "call"> = viewerOf({ id: "", name: "", email: "" })

  /**
   * Who is signed in. Signed out is undefined; a gateway that could not say throws. Someone
   * found is kept for the life of the page: signing in and signing out both load it again.
   */
  let found: Viewer | undefined
  /** The gateway was not reached: `cause` is what the call threw. */
  class Unreached extends Error {}
  /** The question in the air, which everyone who asks meanwhile waits for: one, not one each. */
  let asking: Promise<Viewer | undefined> | undefined
  const ask = async (): Promise<Viewer | undefined> => {
    let response: Response
    try {
      response = await anyone.call(SESSION_USER_PATH, { headers: { accept: "application/json" } })
    } catch (error) {
      throw new Unreached("Do Code was not reached", { cause: error })
    }
    if (response.status === 401) return undefined
    if (!response.ok) throw new Error(`Do Code could not say who is signed in (status ${response.status}).`)
    const me = ((await response.json()) as { user?: SessionUser | null } | null)?.user
    if (me === undefined || me === null || typeof me.id !== "string") {
      options.remember?.write(undefined)
      return (found = undefined)
    }
    const user = { id: me.id, name: me.name, email: me.email, image: me.image ?? null }
    options.remember?.write(user)
    if (found?.user.id !== me.id) found = viewerOf(user)
    return found
  }
  const viewer = async (fresh = false): Promise<Viewer | undefined> => {
    if (found !== undefined && !fresh) return found
    asking ??= ask().finally(() => {
      asking = undefined
    })
    try {
      return await asking
    } catch (error) {
      if (!(error instanceof Unreached)) throw error
      // Not reached. Asked fresh (the page's connection), that is the answer; otherwise whoever was
      // last signed in here is, so the page draws what it kept.
      const remembered = fresh ? undefined : options.remember?.read()
      if (remembered === undefined) throw error.cause
      return (found = viewerOf(remembered))
    }
  }

  return {
    looks,
    views: (viewer) => hubs.views(viewer),
    commands: (viewer) => hubs.commands(viewer),
    viewer,
    hold: (viewer) => hubs.hold?.(viewer) ?? (() => {}),
  }
}
