// The page: who is signed in, and every store the web app reads for them (their rows, the
// threads it follows, panels, settings, search, pages, uploads, the composer's commands), made
// once per person for the life of the page. The page's connection (`@do-code/client`'s
// connection) holds what the page follows for the person through `hold`. The page reaches the
// server as the person: the gateway's operations over same-origin fetch, and the gateway's
// sockets for a workspace's and a thread's events (`browserHost`). See
// DESIGN.md, "The seam".
import { createPanels, type Panels } from "../panels/index.ts"
import { createAppSettings, type AppSettingsStorage, type AppSettingsStore } from "../appSettings.ts"
import { createThreadRows, type ThreadRows, type ThreadRowsStorage } from "../threadRows.ts"
import { createThreadSearch, type ThreadSearch } from "../search.ts"
import { createPullRequestLinks, type PullRequestLinks } from "../pullRequestLinks.ts"
import { createPages, type Pages } from "../pages.ts"
import { createUploads, type Uploads } from "../uploads.ts"
import { attentionOf } from "../attention.ts"
import type { ThreadSummary } from "@do-code/protocol"
import { CallError, runCall } from "./calls.ts"
import { createSession, type Session, type SessionOptions } from "./session.ts"
import type { Viewer } from "./viewer.ts"
import { followWorkspaceBySocket, threadEventsBySocket } from "./sockets.ts"
import { shareFollow } from "./sharedFollow.ts"
import { createChannels, type Channels } from "../channels.ts"
import { createUploads as createMessageUploads } from "./uploads.ts"
import { createThreads, type Threads } from "../thread.ts"
import { storedThreads } from "./threadStorage.ts"
import type { ThreadViews } from "./threadViews.ts"
import type { ThreadCommands } from "./threadCommands.ts"
export type { LaunchInput, SendInput, SentAttachment, ThreadCommands, ThreadInput } from "./threadCommands.ts"
import type { PageHost, GatewaySocket, SessionUser } from "./host.ts"
export type { PageHost, GatewaySocket, SessionUser } from "./host.ts"
export type { Viewer } from "./viewer.ts"

/** How long a gateway socket may take to open before it is taken as not opened. */
const OPEN_WITHIN_MS = 15_000

/** Whether the page is going away: what it still says then must outlive it (`keepalive`). */
let leaving = false

/** The page's host: fetch with the page's cookie, and the browser's own WebSocket. */
export function browserHost(origin: string): PageHost {
  return {
    origin,
    // A request made in the page carries its cookie to its own origin (`credentials` is
    // "same-origin" unless said otherwise).
    fetch: (request) =>
      globalThis.fetch(leaving ? new Request(request, { keepalive: true } as RequestInit) : request),
    openSocket: (url) =>
      new Promise<GatewaySocket | undefined>((resolve) => {
        let socket: WebSocket
        try {
          socket = new WebSocket(url.href)
        } catch {
          resolve(undefined)
          return
        }
        let settled = false
        const settle = (value: GatewaySocket | undefined) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(value)
        }
        const timer = setTimeout(() => {
          settle(undefined)
          socket.close()
        }, OPEN_WITHIN_MS)
        socket.addEventListener("open", () => settle(socket), { once: true })
        socket.addEventListener("close", () => settle(undefined), { once: true })
        socket.addEventListener("error", () => settle(undefined), { once: true })
      }),
  }
}

/** Where the page keeps who was last signed in (`SessionOptions.remember`). */
const REMEMBERED_USER_KEY = "do-code:signed-in-as"

/** Who was last signed in in this browser, in its local storage, where it has one. */
function rememberedUser(): NonNullable<SessionOptions["remember"]> | undefined {
  const storage = (globalThis as { localStorage?: Storage }).localStorage
  if (storage === undefined) return undefined
  return {
    read() {
      try {
        const kept = JSON.parse(storage.getItem(REMEMBERED_USER_KEY) ?? "null") as SessionUser | null
        return kept !== null && typeof kept.id === "string" ? kept : undefined
      } catch {
        return undefined
      }
    },
    write(user) {
      try {
        if (user === undefined) storage.removeItem(REMEMBERED_USER_KEY)
        else storage.setItem(REMEMBERED_USER_KEY, JSON.stringify(user))
      } catch {
        // Storage refused: nothing is remembered.
      }
    },
  }
}

/** Where the page keeps a person's rows between visits: `do-code:thread-rows:<user id>`. */
const ROWS_KEY_PREFIX = "do-code:thread-rows:"

/** A person's rows in local storage, where the browser has it. */
function storedRows(userId: string): ThreadRowsStorage | undefined {
  const storage = (globalThis as { localStorage?: Storage }).localStorage
  if (storage === undefined) return undefined
  const key = `${ROWS_KEY_PREFIX}${userId}`
  return {
    read() {
      try {
        const kept = JSON.parse(storage.getItem(key) ?? "null") as { rows?: unknown } | null
        return Array.isArray(kept?.rows) ? (kept.rows as ThreadSummary[]) : undefined
      } catch {
        return undefined
      }
    },
    write(rows) {
      try {
        // Only one person's rows are kept: whoever signed in last.
        for (let index = storage.length - 1; index >= 0; index--) {
          const other = storage.key(index)
          if (other !== null && other.startsWith(ROWS_KEY_PREFIX) && other !== key) storage.removeItem(other)
        }
        storage.setItem(key, JSON.stringify({ rows }))
      } catch {
        // Private mode, or full: the rows last for the page.
      }
    },
  }
}

/** Where the page keeps a person's settings between visits: `do-code:app-settings:<user id>`. */
const SETTINGS_KEY_PREFIX = "do-code:app-settings:"

/** A person's settings and models in local storage, where the browser has it. */
function storedSettings(userId: string): AppSettingsStorage | undefined {
  const storage = (globalThis as { localStorage?: Storage }).localStorage
  if (storage === undefined) return undefined
  const key = `${SETTINGS_KEY_PREFIX}${userId}`
  return {
    read() {
      try {
        const kept = JSON.parse(storage.getItem(key) ?? "null") as ReturnType<AppSettingsStorage["read"]> | null
        return kept !== null && typeof kept === "object" && kept.catalog !== undefined ? kept : undefined
      } catch {
        return undefined
      }
    },
    write(kept) {
      try {
        for (let index = storage.length - 1; index >= 0; index--) {
          const other = storage.key(index)
          if (other !== null && other.startsWith(SETTINGS_KEY_PREFIX) && other !== key) storage.removeItem(other)
        }
        storage.setItem(key, JSON.stringify(kept))
      } catch {
        // Private mode, or full: the settings last for the page.
      }
    },
  }
}

/**
 * What watches the page's connection take hold of what it follows and let go of it: the page's
 * tests put theirs in `__doCodeConnectionTaps`.
 */
type ConnectionTap = (what: "opened" | "closed") => void
const connectionTapOf = (): ConnectionTap | undefined => {
  const taps = (globalThis as { __doCodeConnectionTaps?: ConnectionTap[] }).__doCodeConnectionTaps
  if (taps === undefined || taps.length === 0) return undefined
  return (what) => {
    for (const tap of taps) tap(what)
  }
}

export type Page = {
  /**
   * Who is signed in, as the gateway says (`/api/v1/session`), kept for the life of the page;
   * undefined when nobody is. A page that cannot reach the gateway is answered as whoever was
   * signed in here last; with nobody remembered, it rejects.
   */
  signedIn(): Promise<SessionUser | undefined>
  /**
   * One try of the page's connection (`@do-code/client`'s connection): the gateway is asked who
   * is signed in, and what the page follows for them is held until the returned function is
   * called. Undefined when nobody is signed in, the browser is offline or the gateway was not
   * reached.
   */
  hold(): Promise<(() => void) | undefined>
  /**
   * Told each time the page loses the gateway: a call of its own did not reach it, the browser
   * went offline, or the page is going away. The page's connection is down then.
   */
  onDropped(listener: () => void): () => void
  /**
   * Whether the person signed in is looking at this page (the tab is seen and has the keyboard),
   * as the web app reports it: said to the gateway (`push.attention`, `@do-code/client`'s
   * `attentionOf`) so their other devices are left alone. The page says it is not when it loses
   * the gateway (offline, not reached) and when it goes away.
   */
  attend(looking: boolean): Promise<void>
  /** This browser was given notifications, or had them taken away: what it last said is said again. */
  devicesChanged(): void
  /**
   * The signed-in person's threads as the page keeps them (`@do-code/client`'s rows): the
   * sidebar's, and the hub's for every thread it follows. Undefined when nobody is signed in.
   * A page that cannot reach the gateway is answered as whoever was signed in last.
   */
  threadRows(): Promise<ThreadRows | undefined>
  /**
   * A team's places to talk as the signed-in person sees them (`@do-code/client`'s
   * `createChannels`): one store a workspace for the life of the page, hearing the socket the
   * rows hear. Undefined when nobody is signed in.
   */
  channels(workspaceId: string): Promise<Channels | undefined>
  /**
   * The signed-in person's panels of their threads (`@do-code/client`'s panels: terminals,
   * files, repositories), told by the hub what its threads hold and what happens in them.
   * Undefined when nobody is signed in.
   */
  panels(): Promise<Panels | undefined>
  /**
   * The signed-in person's settings and the deployment's models (`@do-code/client`'s
   * `createAppSettings`), one store for the life of the page. Undefined when nobody is signed in.
   */
  appSettings(): Promise<AppSettingsStore | undefined>
  /**
   * The signed-in person's search of what was said in their threads (`@do-code/client`'s
   * `createThreadSearch`: `history.search`, matched to their rows). Undefined when nobody is.
   */
  threadSearch(): Promise<ThreadSearch | undefined>
  /**
   * The signed-in person's linking and unlinking of pull requests on their threads
   * (`@do-code/client`'s `createPullRequestLinks`), over their rows. Undefined when nobody is.
   */
  pullRequestLinks(): Promise<PullRequestLinks | undefined>
  /**
   * The signed-in person's links to what the page shows of their threads: pictures, files,
   * visuals, media and uploads (`@do-code/client`'s `createPages`: `pages.link`). Undefined when
   * nobody is signed in.
   */
  pages(): Promise<Pages | undefined>
  /**
   * The signed-in person's uploads of files they attach to a draft (`@do-code/client`'s
   * `createUploads`: `uploads.place`, `uploads.delete`). Undefined when nobody is signed in.
   */
  uploads(): Promise<Uploads | undefined>
  /**
   * The signed-in person's threads as the page's timeline draws them: each thread the page has
   * open, followed on its socket (`@do-code/client`'s `createThreads`), as the app's views
   * read it (threadViews.ts). Undefined when nobody is signed in.
   */
  threadViews(): Promise<ThreadViews | undefined>
  /**
   * The signed-in person's composer commands (threadCommands.ts): sending, starting a thread,
   * configuring it and its queue, on the gateway's `threads.*` operations. Undefined when nobody
   * is signed in.
   */
  threadCommands(): Promise<ThreadCommands | undefined>
}

/** Make the page. */
export function createPage(
  host: PageHost,
  options: SessionOptions = {},
): Page & { session: Session } {
  const dropped = new Set<() => void>()
  /** What the page says of whether the person signed in looks at it: one per person, as the rows. */
  let attentionKept: { userId: string; attention: ReturnType<typeof attentionOf> } | undefined
  const attentionFor = (viewer: Viewer) => {
    if (attentionKept?.userId === viewer.user.id) return attentionKept.attention
    const attention = attentionOf(
      async (looking, holder) =>
        (await runCall(viewer, { op: "push.attention", input: { looking, holder } })) as { devices: boolean },
    )
    attentionKept = { userId: viewer.user.id, attention }
    return attention
  }
  /** The page lost the gateway: its connection says so, and tries again. */
  const drop = () => {
    // Its person is not looking at a page that lost the gateway, or went away.
    void attentionKept?.attention(false).catch(() => {})
    for (const listener of [...dropped]) listener()
  }
  const remember = rememberedUser()
  // The rows and the places share each workspace's socket.
  const follow =
    host.openSocket === undefined ? undefined : shareFollow(followWorkspaceBySocket({ openSocket: host.openSocket }))
  /** The rows of the person signed in: one store for the life of the page. */
  let kept: { userId: string; rows: ThreadRows } | undefined
  const rowsFor = (first: Viewer): ThreadRows => {
    if (kept?.userId === first.user.id) return kept.rows
    kept?.rows.close()
    const viewer = first
    const storage = storedRows(viewer.user.id)
    const rows = createThreadRows({
      me: viewer.user.id,
      call: (op, input, callOptions) => runCall(viewer, { op, input }, callOptions),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      ...(follow === undefined ? {} : { follow: (workspaceId, handlers) => follow(viewer, workspaceId, handlers) }),
      unreachable: drop,
      ...(storage === undefined ? {} : { storage }),
    })
    kept = { userId: viewer.user.id, rows }
    return rows
  }
  const threadEvents = host.openSocket === undefined ? undefined : threadEventsBySocket({ openSocket: host.openSocket })
  /** The threads the person signed in has open: one store for the life of the page, as the rows. */
  let threadsKept: { userId: string; threads: Threads } | undefined
  const threadsFor = (viewer: Viewer): Threads => {
    if (threadsKept?.userId === viewer.user.id) return threadsKept.threads
    threadsKept?.threads.close()
    const storage = storedThreads(viewer.user.id)
    const threads = createThreads({
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      events: (threadId, signal) =>
        threadEvents === undefined
          ? Promise.resolve({ status: 502 })
          : threadEvents(viewer, threadId, signal),
      // The person may no longer read it: their row is read again, which takes it away.
      closed: (threadId) => void rowsFor(viewer).refresh(threadId).catch(() => {}),
      ...(storage === undefined ? {} : { storage }),
    })
    threadsKept = { userId: viewer.user.id, threads }
    return threads
  }
  /** The places of each team of the person signed in: one store a workspace for the life of the page. */
  let channelsKept: { userId: string; stores: Map<string, Channels> } | undefined
  const messageUploads = createMessageUploads()
  const channelsFor = (viewer: Viewer, workspaceId: string): Channels => {
    if (channelsKept?.userId !== viewer.user.id) {
      for (const store of channelsKept?.stores.values() ?? []) store.close()
      channelsKept = { userId: viewer.user.id, stores: new Map() }
    }
    const known = channelsKept.stores.get(workspaceId)
    if (known !== undefined) return known
    const store = createChannels({
      me: viewer.user.id,
      workspaceId,
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      ...(follow === undefined ? {} : { follow: (id, handlers) => follow(viewer, id, handlers) }),
      // A message's pictures are read back from the person's uploads, as a thread's are.
      attached: (attachments) => messageUploads.attached(viewer, attachments),
    })
    channelsKept.stores.set(workspaceId, store)
    return store
  }
  /** The panels of the person signed in: one for the life of the page, as the rows. */
  let panelsKept: { userId: string; panels: Panels } | undefined
  const panelsFor = (viewer: Viewer): Panels => {
    if (panelsKept?.userId === viewer.user.id) return panelsKept.panels
    const panels = createPanels({
      call: (op, input) => runCall(viewer, { op, input }),
      statusOf: (error) => (error instanceof CallError ? error.status : undefined),
      looks: session.looks,
    })
    panelsKept = { userId: viewer.user.id, panels }
    return panels
  }
  /** The settings of the person signed in: one for the life of the page, as the rows. */
  let settingsKept: { userId: string; settings: AppSettingsStore } | undefined
  const settingsFor = (viewer: Viewer): AppSettingsStore => {
    if (settingsKept?.userId === viewer.user.id) return settingsKept.settings
    settingsKept?.settings.close()
    const storage = storedSettings(viewer.user.id)
    const settings = createAppSettings({
      call: (op, input) => runCall(viewer, { op, input }),
      ...(storage === undefined ? {} : { storage }),
    })
    settingsKept = { userId: viewer.user.id, settings }
    return settings
  }
  /** The composer's commands of the person signed in: one for the life of the page, as the rows. */
  let commandsKept: { userId: string; commands: ThreadCommands } | undefined
  const commandsFor = (viewer: Viewer): ThreadCommands => {
    if (commandsKept?.userId === viewer.user.id) return commandsKept.commands
    const commands = session.commands(viewer)
    commandsKept = { userId: viewer.user.id, commands }
    return commands
  }
  const session = createSession(host, {
    unreachable: drop,
    ...(remember === undefined ? {} : { remember }),
    rows: rowsFor,
    threads: threadsFor,
    ...options,
  })
  // A browser that goes offline has lost the gateway: the page's connection says it is
  // reconnecting, and connects again once the gateway answers.
  const page = globalThis as unknown as {
    addEventListener?: (type: string, listener: () => void) => void
  }
  page.addEventListener?.("offline", drop)
  // A page that goes away lets go of the gateway: what it says then (its person is no longer
  // looking at it) is said on the way out.
  page.addEventListener?.("pagehide", () => {
    leaving = true
    // A message sent a moment before the page went may not have left it yet (the hub had not
    // come to it): it is sent now, as it is, to land once by its id.
    commandsKept?.commands.flush()
    kept?.rows.flush()
    drop()
    setTimeout(() => (leaving = false), 0)
  })
  return {
    session,
    signedIn: async () => (await session.viewer())?.user,
    async attend(looking) {
      const viewer = await session.viewer().catch(() => undefined)
      if (viewer !== undefined) await attentionFor(viewer)(looking)
    },
    devicesChanged: () => void attentionKept?.attention.again().catch(() => {}),
    async threadRows() {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : rowsFor(viewer)
    },
    async threadViews() {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : session.views(viewer)
    },
    async channels(workspaceId) {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : channelsFor(viewer, workspaceId)
    },
    async panels() {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : panelsFor(viewer)
    },
    async appSettings() {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : settingsFor(viewer)
    },
    async threadSearch() {
      const viewer = await session.viewer().catch(() => undefined)
      if (viewer === undefined) return undefined
      return createThreadSearch({ call: (op, input) => runCall(viewer, { op, input }), rows: rowsFor(viewer) })
    },
    async pullRequestLinks() {
      const viewer = await session.viewer().catch(() => undefined)
      if (viewer === undefined) return undefined
      return createPullRequestLinks({ rows: rowsFor(viewer), state: (threadId) => threadsFor(viewer).state(threadId) })
    },
    async threadCommands() {
      const viewer = await session.viewer().catch(() => undefined)
      return viewer === undefined ? undefined : commandsFor(viewer)
    },
    async pages() {
      const viewer = await session.viewer().catch(() => undefined)
      if (viewer === undefined) return undefined
      return createPages({ call: (op, input) => runCall(viewer, { op, input }) })
    },
    async uploads() {
      const viewer = await session.viewer().catch(() => undefined)
      if (viewer === undefined) return undefined
      return createUploads({ call: (op, input) => runCall(viewer, { op, input }) })
    },
    async hold() {
      if ((globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine === false) return undefined
      const viewer = await session.viewer(true).catch(() => undefined)
      if (viewer === undefined) return undefined
      // The hub is kept while the connection is up, and lingers a while after it lets go.
      const release = session.hold(viewer)
      connectionTapOf()?.("opened")
      let held = true
      return () => {
        if (!held) return
        held = false
        release()
        connectionTapOf()?.("closed")
      }
    },
    onDropped(listener) {
      dropped.add(listener)
      return () => void dropped.delete(listener)
    },
  }
}
