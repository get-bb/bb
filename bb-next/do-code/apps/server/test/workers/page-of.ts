// Shared by the page*.workers.test.ts files. A page (`@do-code/client/page`, as the web app
// makes it) that reaches the Worker as a page does, by the gateway's operations and its
// sockets, as a signed-in person. The page runs here in the test, with a host over `SELF`; the
// page's connection holds it as the web app's does (`hold`).
import { createPage } from "@do-code/client/page"
import type { GatewaySocket, PageHost } from "@do-code/client/page"
import { env, SELF } from "cloudflare:test"
import { vi } from "vitest"

export const ORIGIN = "http://docode.test"
export const bindings = env as unknown as {
  DB: D1Database
  THREAD: DurableObjectNamespace
  WORKSPACE: DurableObjectNamespace
}

export type Frame = Record<string, any>

/** A page's host for this person: the Worker, with their cookie. */
export function hostOf(user: string): PageHost {
  const withCookie = (headers: HeadersInit | undefined) => {
    const out = new Headers(headers)
    out.set("cookie", `test-user=${user}`)
    out.set("origin", ORIGIN)
    return out
  }
  return {
    origin: ORIGIN,
    fetch: (request) => SELF.fetch(new Request(request, { headers: withCookie(request.headers) })),
    async openSocket(url) {
      const http = new URL(url)
      http.protocol = "http:"
      const response = await SELF.fetch(http, { headers: withCookie({ upgrade: "websocket" }) })
      const socket = response.webSocket
      if (socket === null) return undefined
      socket.accept()
      return socket as unknown as GatewaySocket
    },
  }
}

/** A page of this person's, over the Worker. */
export const pageOf = (user: string) => createPage(hostOf(user), { lingerMs: 0 })

/**
 * One page, connected as the web app's connection connects it (`hold`): the page's rows
 * (`threadRows`), which its sidebar draws, its threads, its commands and its settings.
 */
export async function connect(user: string, page = pageOf(user)) {
  const release = await vi.waitFor(async () => (await page.hold()) ?? Promise.reject(new Error("not connected")), 20_000)
  return {
    /**
     * Open a thread as the page's timeline does (`threadViews`): every moment of it the page was
     * given to draw, as its state (which the web app makes the timeline's rows of), its runs,
     * its messages and the marks of what is beside it, and a wait for one. `stop` lets go of it.
     */
    async thread(threadId: string) {
      const views = (await page.threadViews())!
      const items: Frame[] = []
      let status = "empty"
      let drawn: unknown
      const stop = views.follow(threadId, (thread) => {
        status = thread.status
        if (thread.state === undefined || thread.state === drawn) return
        drawn = thread.state
        items.push({
          state: thread.state,
          runs: thread.runs?.runs ?? [],
          messages: thread.state.messages,
          beside: besideOf(thread.state as unknown as Frame),
        })
      })
      return {
        items,
        status: () => status,
        stop,
        /** The latest moment, once its stream said its snapshot. */
        live: () =>
          vi.waitFor(
            () => (status === "live" && items.length > 0 ? items.at(-1)! : Promise.reject(new Error(`${threadId}: not live yet`))),
            { timeout: 20_000, interval: 50 },
          ),
        find: (wanted: (item: Frame) => boolean, what = threadId) =>
          vi.waitFor(
            () => items.find(wanted) ?? Promise.reject(new Error(`${what}: not drawn yet`)),
            { timeout: 20_000, interval: 50 },
          ),
      }
    },
    /** Wait until the page's rows say what is wanted: `live` once the list was read. */
    async rows(
      wanted: (rows: ReadonlyMap<string, Frame>, status: string) => boolean = (_rows, status) => status === "live",
      what = "the rows",
    ): Promise<ReadonlyMap<string, Frame>> {
      const store = (await page.threadRows())!
      return vi.waitFor(
        () => {
          const { rows, status } = store.state()
          return wanted(rows, status) ? rows : Promise.reject(new Error(`${what}: not yet`))
        },
        { timeout: 20_000, interval: 50 },
      )
    },
    /** The page's composer commands (`threadCommands`): sending, launching, the queue. */
    commands: async () => (await page.threadCommands())!,
    /** The page's settings and models (`appSettings`), once read from the server. */
    async settings() {
      const store = (await page.appSettings())!
      await vi.waitFor(
        () => (store.state().status === "live" ? undefined : Promise.reject(new Error("settings: not yet"))),
        { timeout: 20_000, interval: 50 },
      )
      return store
    },
    /** The page goes away: its connection, and its rows' sockets to the workspaces. */
    close: () => {
      release()
      void page.threadRows().then((rows) => rows?.close())
      void page.appSettings().then((settings) => settings?.close())
      void page.threadViews().then((views) => views?.close())
    },
  }
}

/** A new thread with its first message, as the composer launches it. */
export const launchInput = (threadId: string, text: string) => ({
  threadId,
  messageId: `first-${threadId}`,
  text,
  attachments: [],
  model: { model: "echo/echo-1" },
  interactionMode: "default",
})

/** A message to a thread, as the composer sends it. */
export const messageInput = (
  threadId: string,
  messageId: string,
  text: string,
  delivery: "auto" | "queue" = "auto",
) => ({ threadId, messageId, text, attachments: [], delivery })

/** What the replies of a drawn thread say. */
/**
 * What is beside a thread, as the page marks it (`besideOf`, `@do-code/client/beside`): its
 * previews (null with none) and its panels ("" with none), each a value that moves when they do.
 */
function besideOf(state: Frame): { previews: string | null; panels: string } {
  const previews = ((state.resources ?? []) as Frame[]).filter((one) => one.kind === "preview")
  const panels = (state.panels ?? []) as Frame[]
  return {
    previews: previews.length === 0 ? null : JSON.stringify(previews.map((one) => [one.id, one.title, one.data])),
    panels: panels.length === 0 ? "" : JSON.stringify(panels.map((one) => [one.id, one.title, one.updatedAt])),
  }
}

export const textOf = (frame: Frame): string =>
  JSON.stringify((frame.messages as Frame[]).filter((message) => message.role === "assistant"))

/** Seeds the users the tests sign in as. Each test file has storage of its own. */
export async function seedUsers(): Promise<void> {
  // The part of Better Auth's tables that the server reads, which a real sign-up would have made.
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, name TEXT, email TEXT, image TEXT, emailVerified INTEGER)",
  )
  await bindings.DB.exec(
    "CREATE TABLE IF NOT EXISTS account (accountId TEXT, providerId TEXT, userId TEXT)",
  )
  for (const id of ["ada", "grace", "linus", "edsger"]) {
    await bindings.DB.prepare(
      "INSERT OR REPLACE INTO user (id, name, email, emailVerified) VALUES (?, ?, ?, 1)",
    )
      .bind(id, id[0]!.toUpperCase() + id.slice(1), `${id}@example.com`)
      .run()
  }
}
