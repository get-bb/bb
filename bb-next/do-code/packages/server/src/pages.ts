// Pages under a link. An app shows a page an agent wrote (a visual in the timeline, a panel
// beside a thread), a page an installed plugin adds, a picture of a message, a file a thread
// keeps, an upload waiting for its message and a picture on a machine in a frame, an `<img>` or
// a `<video>`: none of which can be relied on to carry the session cookie. So each is served
// under a link that carries its own permission: who asked, for what, until when, under an HMAC
// of the deployment's secret. What a link names is still read as that person when it is
// served, so a link stops working the moment they may no longer read the thread.
//
// The links are made by the `pages` operations (the lists of panels and plugins' pages, and
// `pages.link` for one thing a page asks for), and served here at `/api/v1/pages/...`.
import {
  type Caller,
  fail,
  type Manifest,
  type Op,
  OpError,
  type PanelRow,
  pages as pagesContract,
  type PluginPageRow,
  type PreviewRow,
  threads as threadOps,
  workspaces as workspaceOps,
} from "@do-code/plugin"
import {
  imageOfAttachmentId,
  isUploadId,
  mediaPlaceOf,
  personalWorkspaceId,
  type Resource,
  type ThreadPanel,
  type ThreadState,
  type ThreadSummary,
  type WorkspacesState,
  UPLOAD_LINK_THREAD,
  uploadKey,
} from "@do-code/protocol"
import { roleIn, threadAccess } from "./app/teams.ts"
import type { Platform } from "./platform.ts"
import type { RealmHost } from "./realm.ts"

// What links name, worked out without the server (the front reads them too): @do-code/protocol.
export {
  imageAttachmentId,
  imageOfAttachmentId,
  isUploadId,
  mediaPlaceOf,
  UPLOAD_LINK_THREAD,
  uploadKey,
} from "@do-code/protocol"

/** Where a page under its link is served: `/api/v1/pages/<kind>/<thread>/<id>?u=&e=&s=`. */
export const PAGES_PREFIX = "/api/v1/pages/"

/**
 * `image`: a picture of a message; the id is its attachment id (`imageAttachmentId`). `file`: a
 * file a thread keeps, by its upload's id. `upload`: a file its uploader has not sent yet, by the
 * same id; no thread has it, and `threadId` is `UPLOAD_LINK_THREAD`. `media`: a picture on a
 * machine the thread works on, which a reply shows; the id is its path as the client wrote it
 * (`mediaPlaceOf`). `plugin`: an installed plugin's page; `threadId` is the workspace the plugin
 * is installed in, and the id `<plugin id>/<file>`.
 */
export type PageKind = "visual" | "panel" | "plugin" | "image" | "file" | "upload" | "media"
const KINDS: readonly string[] = ["visual", "panel", "plugin", "image", "file", "upload", "media"]

export type PageLink = {
  kind: PageKind
  /** For an installed plugin's page: the workspace the plugin is installed in. */
  threadId: string
  /** The visual's id or the panel's. For a plugin's page: `<plugin id>/<file>`. */
  id: string
  /** Who asked for the link, and whom the page is read as. */
  userId: string
  /** Milliseconds since the epoch. */
  expiresAt: number
}

/** How long a link lasts. The web app asks again once one has under five minutes left. */
export const PAGE_LINK_TTL_MS = 15 * 60_000

/** What links are signed with: empty where the deployment has no secret, and then there are none. */
export const linkSecret = (platform: Pick<Platform, "env" | "config">): string =>
  platform.env.DOCODE_AUTH_SECRET ?? platform.config.authSecret ?? ""

const encoder = new TextEncoder()
/** What is signed. No field can hold a line break: the reader refuses one that does. */
const statement = (link: PageLink) =>
  ["do-code.page.v1", link.kind, link.threadId, link.id, link.userId, String(link.expiresAt)].join(
    "\n",
  )
const wellFormed = (link: PageLink) =>
  [link.threadId, link.id, link.userId].every((field) => field !== "" && !/[\r\n]/.test(field)) &&
  Number.isSafeInteger(link.expiresAt)

export const hmacKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    usage,
  ])

export const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined
  try {
    const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"))
    const bytes = new Uint8Array(raw.length)
    for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at)
    return bytes
  } catch {
    return undefined
  }
}

/** The link as a path and query on the app's own origin. */
export async function signPageLink(secret: string, link: PageLink): Promise<string> {
  if (secret === "") throw new Error("There is no secret to sign a page's link with.")
  if (!wellFormed(link)) throw new Error("That page cannot be linked to.")
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    encoder.encode(statement(link)),
  )
  const query = new URLSearchParams({
    u: link.userId,
    e: String(link.expiresAt),
    s: toBase64Url(new Uint8Array(signature)),
  })
  return `${PAGES_PREFIX}${link.kind}/${encodeURIComponent(link.threadId)}/${encodeURIComponent(link.id)}?${query}`
}

/** A link for this person to this page, good for `PAGE_LINK_TTL_MS` from `now`. */
export const pageLinkFor = async (
  secret: string,
  link: Omit<PageLink, "expiresAt">,
  now: number = Date.now(),
): Promise<{ url: string; expiresAt: number }> => {
  const expiresAt = now + PAGE_LINK_TTL_MS
  return { url: await signPageLink(secret, { ...link, expiresAt }), expiresAt }
}

/** Whether a path is where a page under its link is served. */
export const isPagePath = (pathname: string): boolean =>
  pageRest(pathname) !== undefined && KINDS.includes(pageRest(pathname)!.split("/")[0]!)
const pageRest = (pathname: string): string | undefined =>
  pathname.startsWith(PAGES_PREFIX) ? pathname.slice(PAGES_PREFIX.length) : undefined

/**
 * What a link names, when it was signed with this secret and has not run out. Undefined for
 * anything else: another path, a field changed after signing, an old link, another secret.
 */
export async function readPageLink(
  secret: string,
  url: URL,
  now: number,
): Promise<PageLink | undefined> {
  const rest = pageRest(url.pathname)
  if (secret === "" || rest === undefined) return undefined
  const parts = rest.split("/")
  const [kind, thread, page] = parts
  if (parts.length !== 3 || !KINDS.includes(kind!)) return undefined
  const expiresAt = Number(url.searchParams.get("e") ?? "")
  const signature = fromBase64Url(url.searchParams.get("s") ?? "")
  let link: PageLink
  try {
    link = {
      kind: kind as PageKind,
      threadId: decodeURIComponent(thread!),
      id: decodeURIComponent(page!),
      userId: url.searchParams.get("u") ?? "",
      expiresAt,
    }
  } catch {
    return undefined
  }
  if (signature === undefined || !wellFormed(link)) return undefined
  // Checked before the time, in constant time, so nothing is told about a link that was not ours.
  const ours = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret, "verify"),
    signature,
    encoder.encode(statement(link)),
  )
  return ours && now < expiresAt ? link : undefined
}


/** An installed plugin as `installed.list` tells of it: what its pages are made from. */
export type InstalledPlugin = {
  id: string
  manifest: Manifest
  hash: string
  hasCode: boolean
  frames: string[]
}
type Entry = NonNullable<NonNullable<Manifest["contributes"]>["ui"]>[number]
/** What of a thread an entry's `when` is compared with. */
export type WhenThread = Pick<ThreadSummary, "kind" | "status" | "private">
/** A plugin's page as its manifest states it: a row of `pages.plugins` before its link. */
export type PluginPage = Omit<PluginPageRow, "url" | "expiresAt">

/**
 * Whether an entry's `when` holds for a thread, decided as bb-durable's app decides it (`holds`
 * in its `plugin-slots.tsx`): every field that is given must match, and a list matches any of
 * its values. It is a comparison; nothing of the plugin's runs for it.
 */
export function whenHolds(when: Entry["when"], thread: WhenThread): boolean {
  if (when === undefined) return true
  const among = <T>(wanted: T | T[] | undefined, value: T) =>
    wanted === undefined || (Array.isArray(wanted) ? wanted.includes(value) : wanted === value)
  return (
    among(when.threadKind, thread.kind) &&
    among(when.status, thread.status) &&
    (when.private === undefined || when.private === thread.private)
  )
}

/**
 * Whether one of the plugin's tabs beside a thread has a `when`, so that which tabs a thread has
 * depends on the thread and not on its workspace alone.
 */
export function pluginTabsFollowThread(plugin: InstalledPlugin): boolean {
  return (plugin.manifest.contributes?.ui ?? []).some(
    (entry) => entry.slot === "sidePanel.tab" && entry.frame !== undefined && entry.when !== undefined,
  )
}

/**
 * The pages a plugin's manifest states for one slot: those that are a page and not a request.
 * With a `thread` (a `sidePanel.tab` list is always made beside one), an entry whose `when`
 * does not hold for it is left out; everything `when` can name is the thread's own, known here.
 *
 * A `nav.item`'s `when` is not judged and the entry is listed. A `when` is asked of a thread,
 * the sidebar's list is made with none, and which thread is on screen is known to the app
 * alone. bb-durable's own rail does not read it either.
 *
 * A `nav.item` that names a `run` is not listed: choosing it sends a request whose answer is
 * treated as a command's (`open`, a message), and the app has nothing that takes a plugin's
 * command yet.
 */
export function pluginPagesOf(
  plugin: InstalledPlugin,
  workspaceId: string,
  slot: "sidePanel.tab" | "nav.item",
  thread?: WhenThread,
): PluginPage[] {
  return (plugin.manifest.contributes?.ui ?? []).flatMap((entry) => {
    if (entry.slot !== slot || entry.frame === undefined) return []
    if (thread !== undefined && !whenHolds(entry.when, thread)) return []
    const file = entry.frame.replace(/^\.\//, "")
    if (!plugin.frames.includes(file)) return []
    return [
      {
        workspaceId,
        pluginId: plugin.id,
        plugin: plugin.manifest.name ?? plugin.id,
        id: entry.id,
        title: entry.label ?? plugin.manifest.name ?? plugin.id,
        icon: entry.icon ?? null,
        file,
        hash: plugin.hash,
        hasCode: plugin.hasCode,
        // A rail entry's count, asked by the app of the operation it names (`installed.query`).
        ...(slot === "nav.item" && entry.badge !== undefined ? { badge: entry.badge } : {}),
      },
    ]
  })
}

/**
 * What is put at the top of a plugin's page, as bb-durable's app does: `bb.request(name,
 * payload)` asks the app, which asks the plugin's own server part as the person looking
 * (`installed.request` beside a thread, `installed.ask` beside none), and resolves with the
 * answer. `bb.host(name, payload)` is asked the same way and answered by the app itself, never
 * by the plugin: a few calls it knows (`thread.open`, `link.open`, `threads.list`,
 * `badge.refresh`, `thread.reply`), and an error for any other. They are the page's only ways out.
 * `bb.subscribe(topic, listener)` hears what the plugin publishes beside its workspace
 * (`bb.ui.publish`), which the app hands to its open pages.
 */
export const PLUGIN_PAGE_BRIDGE = `<script>
(() => {
  const waiting = new Map()
  const topics = new Map()
  let sent = 0
  addEventListener("message", (event) => {
    const data = event.data
    if (event.source !== parent || data === null || typeof data !== "object") return
    if (data.bbd === "published") {
      for (const listener of topics.get(String(data.topic)) ?? []) {
        try { listener(data.data ?? null) } catch (error) { console.error(error) }
      }
      return
    }
    if (data.bbd !== "result") return
    const entry = waiting.get(data.id)
    if (entry === undefined) return
    waiting.delete(data.id)
    if (data.ok) entry.resolve(data.value)
    else entry.reject(new Error(String(data.error)))
  })
  const ask = (bbd) => (name, payload) =>
    new Promise((resolve, reject) => {
      const id = ++sent
      waiting.set(id, { resolve, reject })
      parent.postMessage({ bbd, id, name: String(name), payload: payload ?? null }, "*")
    })
  const subscribe = (topic, listener) => {
    const name = String(topic)
    const listeners = topics.get(name) ?? new Set()
    listeners.add(listener)
    topics.set(name, listeners)
    return () => listeners.delete(listener)
  }
  window.bb = { request: ask("request"), host: ask("host"), subscribe }
})()
</script>`

/** A page as it is served: the document and the policy it is served under. */
export type StoredPage = { html: string; contentSecurityPolicy: string }
/**
 * A file as it is served: one a thread keeps, one that waits for its message, a picture. Read a
 * piece at a time, from `start` to `end` inclusive, so that one large enough to matter is never
 * held whole: a video player asks for many ranges of it, several at once.
 */
export type StoredFile = {
  size: number
  read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>
  mimeType: string
  name?: string
}

/** A file that is already in memory. */
export const bytesFile = (
  bytes: Uint8Array<ArrayBuffer>,
  mimeType: string,
  name?: string,
): StoredFile => ({
  size: bytes.length,
  read: async (start, end) => bytes.subarray(start, end + 1),
  mimeType,
  ...(name === undefined ? {} : { name }),
})

/** The most of a file read into memory at once while it is served. */
export const FILE_PIECE_BYTES = 1024 * 1024

/**
 * The bytes of a file from `start` to `end`, read a piece at a time as they are sent. Nothing is
 * read before the body is (a `HEAD` reads none of it).
 */
function fileBody(file: StoredFile, start: number, end: number): ReadableStream<Uint8Array> {
  let next = start
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (next > end) return controller.close()
        const last = Math.min(end, next + FILE_PIECE_BYTES - 1)
        const piece = await file.read(next, last)
        if (piece.length !== last - next + 1) {
          throw new Error("The file changed or ended while it was being sent")
        }
        next = last + 1
        controller.enqueue(piece)
        if (next > end) controller.close()
      },
    },
    { highWaterMark: 0 },
  )
}

/** Base64 as bytes, with nothing but the platform's own decoder (Workers have no Buffer). */
function bytesOf(data: string): Uint8Array<ArrayBuffer> {
  const raw = atob(data)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let at = 0; at < raw.length; at++) bytes[at] = raw.charCodeAt(at)
  return bytes
}

/** The header a thread names an attached file with, beside its bytes (the name encoded). */
export const FILE_NAME_HEADER = "x-do-code-file-name"

/** The kinds of file a browser is let show in place: ones that cannot run anything. */
const SHOWN_IN_PLACE = /^(video|audio)\/[a-z0-9.+-]+$|^image\/(png|jpeg|gif|webp)$/

/**
 * A file under its link. It is served from the app's own origin, so anything that could run
 * there (a page, an SVG) is only ever a download, and nothing is guessed about what it is. A
 * video is played from wherever the player asks (`Range`), which some browsers insist on.
 */
export function fileResponse(file: StoredFile, range: string | null, maxAge: number): Response {
  const mimeType = file.mimeType.toLowerCase().split(";")[0]!.trim()
  const inline = SHOWN_IN_PLACE.test(mimeType)
  const name = file.name === undefined ? "" : `; filename*=UTF-8''${encodeURIComponent(file.name)}`
  const headers: Record<string, string> = {
    "content-type": inline ? mimeType : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}${name}`,
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "accept-ranges": "bytes",
    // A file that was sent never changes; one that waits is only looked at by its uploader.
    "cache-control": `private, max-age=${maxAge}`,
  }
  const total = file.size
  const asked = range === null ? null : /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (asked !== null && (asked[1] !== "" || asked[2] !== "")) {
    // `a-b`, `a-` (from a to the end) or `-n` (the last n).
    const start = asked[1] === "" ? Math.max(0, total - Number(asked[2])) : Number(asked[1])
    const end =
      asked[1] === "" || asked[2] === "" ? total - 1 : Math.min(Number(asked[2]), total - 1)
    if (start > end || start >= total) {
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${total}` },
      })
    }
    return new Response(fileBody(file, start, end), {
      status: 206,
      headers: {
        ...headers,
        "content-range": `bytes ${start}-${end}/${total}`,
        "content-length": String(end - start + 1),
      },
    })
  }
  return new Response(total === 0 ? null : fileBody(file, 0, total - 1), {
    headers: { ...headers, "content-length": String(total) },
  })
}

/** How long a browser keeps a picture read from a machine, in seconds. */
const MEDIA_MAX_AGE_S = 60

const plain = (status: number, message: string) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  })
const gone = () => plain(404, "This page is not here any more.")

/** What links are read through on a deployment: the app's realm, and its own stores. */
export type PagesDeps = {
  platform: Pick<Platform, "db" | "uploads" | "threads">
  realm: () => Promise<Pick<RealmHost, "call" | "kernel">>
}

/** One of the plugins' operations by name, where the plugin that has it is loaded. */
function opNamed(host: Pick<RealmHost, "kernel">, name: string): Op | undefined {
  for (const { members } of host.kernel.contracts()) {
    for (const member of Object.values(members)) {
      if (member.type === "op" && member.name === name) return member as Op
    }
  }
  return undefined
}

/** A message of an error, as a person reads it. */
const sentence = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * The `pages` operations: the lists an app frames, each page with a link signed for the caller.
 * Each list is read as the caller, so a thread they may not read has nothing for them.
 */
export function implementPages(host: RealmHost, platform: Platform, now: () => number = Date.now) {
  const secret = () => linkSecret(platform)
  const link = (caller: Caller, kind: PageKind, threadId: string, id: string) =>
    caller.user === null
      ? Promise.resolve(undefined)
      : pageLinkFor(secret(), { kind, threadId, id, userId: caller.user }, now()).catch(
          () => undefined,
        )

  host.core.implement(pagesContract.panels, async ({ threadId }, { caller }) => {
    const list = opNamed(host, "panels.list")
    if (list === undefined) return { panels: [] }
    const { panels } = (await host.call(caller, list, { threadId } as never)) as {
      panels: ThreadPanel[]
    }
    return {
      panels: await Promise.all(
        panels.map(async (panel): Promise<PanelRow> => {
          const signed = await link(caller, "panel", threadId, panel.id)
          return { ...panel, url: signed?.url ?? null, expiresAt: signed?.expiresAt ?? 0 }
        }),
      ),
    }
  })

  host.core.implement(pagesContract.plugins, async ({ threadId }, { caller }) => {
    const me = caller.user
    const list = opNamed(host, "installed.list")
    if (me === null || list === undefined) return { pages: [] }
    let homes: string[]
    let thread: WhenThread | undefined
    if (threadId === undefined) {
      const mine = (await host.call(caller, workspaceOps.list, {})) as WorkspacesState
      homes = [...new Set([...mine.workspaces.map((one) => one.id), personalWorkspaceId(me)])]
    } else {
      const access = await threadAccess(platform.db, me, threadId)
      if (access === undefined) throw new Error("There is no such thread")
      // What runs in the thread: its workspace's plugins, and those of whoever started it,
      // whose own pages are theirs to see and nobody else's.
      const own = access.createdBy === me ? [personalWorkspaceId(me)] : []
      homes = [...new Set([access.workspaceId, ...own])]
      // What a tab's `when` is compared with, as the directory has it now. The app asks for
      // the list again when the thread's timeline moves, so a tab follows the status.
      thread = (await host.call(caller, threadOps.get, { threadId })) as ThreadSummary
    }
    const found: PluginPage[] = []
    const taken = new Set<string>()
    let followsThread = false
    for (const home of homes) {
      const role = await roleIn(platform.db, me, home)
      if (role === undefined) continue
      const asking: Caller = { ...caller, role, workspace: home, thread: null }
      const listed = (await host
        .call(asking, list, { workspaceId: home } as never)
        .catch(() => ({ plugins: [] }))) as { plugins: InstalledPlugin[] }
      for (const plugin of listed.plugins) {
        // Beside a thread, where a workspace and a person have one of an id, the workspace's
        // is the one that runs.
        if (threadId !== undefined && taken.has(plugin.id)) continue
        taken.add(plugin.id)
        if (threadId !== undefined && pluginTabsFollowThread(plugin)) followsThread = true
        found.push(
          ...pluginPagesOf(
            plugin,
            home,
            threadId === undefined ? "nav.item" : "sidePanel.tab",
            thread,
          ),
        )
      }
    }
    return {
      pages: await Promise.all(
        found.map(async (page): Promise<PluginPageRow> => {
          const signed = await link(caller, "plugin", page.workspaceId, `${page.pluginId}/${page.file}`)
          return { ...page, url: signed?.url ?? null, expiresAt: signed?.expiresAt ?? 0 }
        }),
      ),
      ...(threadId === undefined ? {} : { followsThread }),
    }
  })

  // One thing of a thread's, signed for the caller. Nothing is read here: serving the link
  // reads it as the caller, and a thread named here was already held to what they may read.
  host.core.implement(pagesContract.link, async ({ kind, threadId, id }, { caller }) => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first")
    const place = kind === "upload" ? UPLOAD_LINK_THREAD : threadId
    if (place === undefined || (kind === "upload") !== (threadId === undefined)) {
      fail("invalid", kind === "upload" ? "An upload is no thread's." : "Name the thread.")
    }
    if (kind === "upload" && !isUploadId(id)) fail("invalid", "That is not an upload.")
    if (secret() === "") fail("invalid", "This server has no secret to sign links with.")
    return pageLinkFor(secret(), { kind, threadId: place!, id, userId: caller.user }, now())
  })

  host.core.implement(pagesContract.previews, async ({ threadId }, { caller }) => {
    const state = (await host.call(caller, threadOps.state, { threadId })) as ThreadState
    const tracked = state.resources.filter((one: Resource) => one.kind === "preview")
    if (tracked.length === 0) return { previews: [] }
    const listOp = opNamed(host, "machines.previewList")
    const openOp = opNamed(host, "machines.previewOpen")
    type Open = { url: string; machine: string; port: number }
    // One that is open already is used again: opening is asked for on every look.
    const open =
      listOp === undefined
        ? []
        : ((await host.call(caller, listOp, { threadId } as never).catch(() => ({ previews: [] }))) as {
            previews: Open[]
          }).previews
    const previews = await Promise.all(
      tracked.map(async (resource): Promise<PreviewRow> => {
        const data = resource.data as { port?: number; machine?: string } | null
        const port = Number(data?.port)
        const machine = data?.machine ?? ""
        const shown = { id: resource.id, title: resource.title, port, machine }
        const already = open.find(
          (one) => one.port === port && (machine === "" || one.machine === machine),
        )
        if (already !== undefined) return { ...shown, url: already.url, problem: null }
        if (openOp === undefined) {
          return { ...shown, url: null, problem: "This deployment cannot open previews." }
        }
        return (
          host.call(caller, openOp, {
            threadId,
            port,
            ...(machine === "" ? {} : { machine }),
          } as never) as Promise<Open>
        ).then(
          (opened) => ({ ...shown, url: opened.url, problem: null }),
          (error: unknown) => ({ ...shown, url: null, problem: sentence(error) }),
        )
      }),
    )
    return { previews }
  })
}

/** What a link is read as, as the person it names. Undefined: not there, or not theirs (any more). */
export type PageReads = {
  /** A visual, a panel or a plugin's page, with the policy to serve it under. */
  page(link: PageLink): Promise<StoredPage | undefined>
  /** A picture of a message; the link's id is its attachment id. */
  image(link: PageLink): Promise<StoredFile | undefined>
  /** A file a thread keeps (`file`), or one that waits for its message (`upload`). */
  file(link: PageLink): Promise<StoredFile | undefined>
  /** A picture on a machine the thread works on. Undefined too where the machine is stopped. */
  media(link: PageLink): Promise<StoredFile | undefined>
}

/** What a page under its link is served with. */
export type PageServing = {
  secret: string
  reads: PageReads
  /** See `Platform.decoratePage`. */
  decoratePage?: ((html: string) => string) | undefined
  now?: () => number
}

/**
 * A page under its signed link, for `GET /api/v1/pages/...`. The link is the whole permission: no
 * cookie is read. Undefined for a path that is not a page's.
 */
export async function servePage(request: Request, serving: PageServing): Promise<Response | undefined> {
  const url = new URL(request.url)
  if (!isPagePath(url.pathname)) return undefined
  if (request.method !== "GET" && request.method !== "HEAD") return plain(405, "Method not allowed")
  const now = serving.now ?? Date.now
  const named = await readPageLink(serving.secret, url, now())
  if (named === undefined) return plain(403, "This link to a page is not valid, or has run out.")
  const left = Math.max(0, Math.floor((named.expiresAt - now()) / 1000))
  const { reads } = serving
  if (named.kind === "image") {
    const image = await reads.image(named).catch(() => undefined)
    if (image === undefined) return gone()
    return new Response(image.size === 0 ? null : fileBody(image, 0, image.size - 1), {
      headers: {
        "content-type": image.mimeType,
        "content-length": String(image.size),
        "content-disposition": "inline",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        // A message's picture never changes.
        "cache-control": `private, max-age=${left}`,
      },
    })
  }
  if (named.kind === "file" || named.kind === "upload") {
    const file = await reads.file(named).catch(() => undefined)
    if (file === undefined) return gone()
    return fileResponse(file, request.headers.get("range"), left)
  }
  if (named.kind === "media") {
    const file = await reads.media(named).catch(() => undefined)
    if (file === undefined) return gone()
    // A file on a machine can be written again under the same name: kept only for a moment.
    return fileResponse(file, request.headers.get("range"), MEDIA_MAX_AGE_S)
  }
  const page = await reads.page(named).catch(() => undefined)
  if (page === undefined) return gone()
  const html = serving.decoratePage === undefined ? page.html : serving.decoratePage(page.html)
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The policy sandboxes the document itself, so it has no origin of the app's even when
      // the link is opened in a tab of its own.
      "content-security-policy": page.contentSecurityPolicy,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // A visual never changes, so the browser may keep it for as long as the link lasts; a
      // panel is rewritten under the same address.
      "cache-control": named.kind === "visual" ? `private, max-age=${left}` : "no-store",
    },
  })
}

type Call = (caller: Caller, op: Op | string, input: Record<string, unknown>) => Promise<unknown>

/**
 * What links are read as on a deployment: each through the operation that has it, as the person
 * the link names, after the check the gateway makes for reading the thread, made now and not
 * when the link was signed.
 */
export function deploymentPageReads(deps: PagesDeps): PageReads {
  const { platform } = deps
  const readerOf = async (link: PageLink): Promise<Caller | undefined> => {
    const access = await threadAccess(platform.db, link.userId, link.threadId)
    if (access === undefined) return undefined
    return {
      user: link.userId,
      role: access.role,
      door: "app",
      workspace: access.workspaceId,
      thread: link.threadId,
      person: true,
      via: ["link"],
    }
  }
  const call: Call = async (caller, op, input) => {
    const host = await deps.realm()
    const found = typeof op === "string" ? opNamed(host, op) : op
    if (found === undefined) throw new Error(`This deployment has no ${String(op)}`)
    return host.call(caller, found, input as never)
  }
  return {
    image: async (link) => {
      const named = imageOfAttachmentId(link.id)
      if (named === undefined || named.threadId !== link.threadId) return undefined
      const caller = await readerOf(link)
      if (caller === undefined) return undefined
      const state = (await call(caller, threadOps.state, { threadId: link.threadId })) as ThreadState
      const message = state.messages.find(
        (one) => one.role === "user" && (one.clientId ?? one.id) === named.messageId,
      )
      const part = message?.parts.filter((one) => one.type === "image")[named.index]
      if (part === undefined || part.type !== "image") return undefined
      return bytesFile(bytesOf(part.data), part.mimeType)
    },
    file: async (link) => {
      if (!isUploadId(link.id)) return undefined
      if (link.kind === "upload") {
        const key = uploadKey(link.userId, link.id)
        const stored = await platform.uploads.head(key)
        if (stored === undefined) return undefined
        return {
          size: stored.size,
          read: async (start, end) =>
            ((await platform.uploads.getRange(key, start, end - start + 1)) ??
              new Uint8Array()) as Uint8Array<ArrayBuffer>,
          mimeType: stored.contentType ?? "application/octet-stream",
        }
      }
      if ((await readerOf(link)) === undefined) return undefined
      // The bytes are the thread's own, and asked of it as bytes: an operation would carry them
      // as JSON. What the file is is asked first, and then only the pieces that are sent.
      const thread = platform.threads.get(link.threadId)
      const at = `http://thread/attachments/${encodeURIComponent(link.id)}`
      const answer = await thread.fetch(new Request(at, { method: "HEAD" })).catch(() => undefined)
      if (answer === undefined || !answer.ok) return undefined
      const size = Number(answer.headers.get("content-length"))
      if (!Number.isSafeInteger(size) || size < 0) return undefined
      let name: string | undefined
      try {
        name = decodeURIComponent(answer.headers.get(FILE_NAME_HEADER) ?? "") || undefined
      } catch {
        name = undefined
      }
      return {
        size,
        read: async (start, end) => {
          const piece = await thread.fetch(
            new Request(at, { headers: { range: `bytes=${start}-${end}` } }),
          )
          if (piece.status !== 206) {
            await piece.body?.cancel().catch(() => {})
            throw new Error("The thread did not send that piece of the file")
          }
          return new Uint8Array(await piece.arrayBuffer())
        },
        mimeType: answer.headers.get("content-type") ?? "application/octet-stream",
        ...(name === undefined ? {} : { name }),
      }
    },
    media: async (link) => {
      const place = mediaPlaceOf(link.threadId, link.id)
      const caller = place === undefined ? undefined : await readerOf(link)
      if (place === undefined || caller === undefined) return undefined
      try {
        const read = (await call(caller, "machines.readMedia", {
          threadId: link.threadId,
          ...place,
        })) as { data: string | null; mimeType?: string }
        if (read.data === null || read.mimeType === undefined) return undefined
        const name = place.path.split(/[\\/]/).pop()
        return bytesFile(
          bytesOf(read.data),
          read.mimeType,
          name === undefined || name === "" ? undefined : name,
        )
      } catch {
        // No such machine any more, or one that is stopped: the reply shows the picture's name.
        return undefined
      }
    },
    page: async (link) => {
      if (link.kind === "plugin") {
        // Read as the person the link names, if they are still in the plugin's workspace.
        const cut = link.id.indexOf("/")
        const role = await roleIn(platform.db, link.userId, link.threadId)
        if (cut < 1 || role === undefined) return undefined
        const caller: Caller = {
          user: link.userId,
          role,
          door: "app",
          workspace: link.threadId,
          thread: null,
          person: true,
          via: ["link"],
        }
        const frame = (await call(caller, "installed.frame", {
          workspaceId: link.threadId,
          pluginId: link.id.slice(0, cut),
          file: link.id.slice(cut + 1),
        })) as { html: string; contentSecurityPolicy?: string }
        if (frame.contentSecurityPolicy === undefined) return undefined
        return {
          html: `${PLUGIN_PAGE_BRIDGE}${frame.html}`,
          contentSecurityPolicy: frame.contentSecurityPolicy,
        }
      }
      const caller = await readerOf(link)
      if (caller === undefined) return undefined
      return (await (link.kind === "visual"
        ? call(caller, "visuals.get", { threadId: link.threadId, id: link.id })
        : call(caller, "panels.page", { threadId: link.threadId, panelId: link.id }))) as StoredPage
    },
  }
}
