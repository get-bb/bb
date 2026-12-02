import { HOP_BY_HOP_HEADERS } from "@do-code/protocol"
import type { ActorNamespace } from "@do-code/runtime"

/**
 * Previews: a port of a thread's machine as a place of its own in a browser.
 *
 * A preview is addressed by host name, `<previewId>.<preview host>`, so that the page it serves
 * has an origin to itself: its absolute paths, its cookies and its sub-requests are its own, and
 * none of them is the app's. The id is the whole capability. It is 130 random bits, it names
 * one thread, machine and port, it runs out, and it stops working when its thread is gone.
 * There is no session on a preview's origin, and the app's own never leaves the app's.
 *
 * The preview host is best a domain of its own and not one under the app's: pages under the
 * same registrable domain can set cookies for all of it. What the app's own cookies and tokens
 * are is known here by name, and they are taken off whatever goes to a machine.
 *
 * On Workers, requests are served by the same code. A WebSocket is not yet: the Worker's entry
 * has to accept one with a `WebSocketPair`, adapt its server end to `PreviewClientSocket` and
 * hand it to `attach`, and the link's `/ws` has to be seen to stream both ways through a
 * Durable Object's stub. Until then one is answered 501.
 *
 * Ids are kept in the app's database, as they are: they are short-lived, and whoever can read
 * the database can read the threads.
 */

type Params = (null | number | string | Uint8Array)[]
export type PreviewDatabase = {
  run(sql: string, ...params: Params): Promise<void>
  get<T extends object>(sql: string, ...params: Params): Promise<T | undefined>
  all<T extends object>(sql: string, ...params: Params): Promise<T[]>
}

export type Preview = {
  previewId: string
  threadId: string
  machineId: string
  machine: string
  port: number
  url: string
  expiresAt: number
}

/** How long a preview lasts from when it was opened, and from each time it is used. */
export const PREVIEW_TTL_MS = 8 * 60 * 60_000
/** A use moves the end out at most this often: not a write for every request. */
const EXTEND_EVERY_MS = 5 * 60_000
/** Set on what goes to a machine, and refused on what arrives: a preview never loads the app. */
export const VIA_PREVIEW_HEADER = "x-docode-preview"

const ID = /^[a-z2-7]{26}$/
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567"
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/

function randomId(): string {
  // 130 bits, five to a letter: a DNS label, whatever case it arrives in.
  let id = ""
  for (const byte of crypto.getRandomValues(new Uint8Array(26))) id += BASE32[byte & 31]
  return id
}

/** Where previews are served: the host names under which each has its own, and their scheme. */
export type PreviewAddress = { host: string; scheme: "http" | "https" }

/**
 * `DOCODE_PREVIEW_HOST` names it (`preview.example.com`, behind a wildcard DNS record, with a
 * port if it has one). Unset, a server on this computer uses `localhost` on its own port, which
 * browsers resolve for any `<id>.localhost`; a server anywhere else has no previews.
 */
export function previewAddress(env: Record<string, string | undefined>): PreviewAddress | null {
  const named = env.DOCODE_PREVIEW_HOST?.trim().toLowerCase()
  const base = env.DOCODE_BASE_URL ? new URL(env.DOCODE_BASE_URL) : undefined
  if (named !== undefined && named !== "") {
    const local = LOOPBACK.test(named.replace(/:\d+$/, ""))
    const scheme = base === undefined ? (local ? "http" : "https") : base.protocol.slice(0, -1)
    return { host: named, scheme: scheme as "http" | "https" }
  }
  if (base !== undefined && !LOOPBACK.test(base.hostname)) return null
  const port = base === undefined ? (env.PORT ?? "3000") : base.port
  return { host: port === "" ? "localhost" : `localhost:${port}`, scheme: "http" }
}

/** The preview a host name is, if it is one: the label before the preview host. */
export function previewIdOf(address: PreviewAddress | null, hostname: string): string | undefined {
  if (address === null) return undefined
  const suffix = `.${address.host.replace(/:\d+$/, "")}`
  const lower = hostname.toLowerCase()
  if (!lower.endsWith(suffix)) return undefined
  const id = lower.slice(0, -suffix.length)
  return ID.test(id) ? id : undefined
}

type Row = {
  id: string
  thread_id: string
  machine_id: string
  machine: string
  port: number
  ttl_ms: number
  expires_at: number
}

/** The previews that are open, in the app's database. */
export function previewStore(db: PreviewDatabase, address: PreviewAddress | null) {
  let made: Promise<void> | undefined
  const ready = () =>
    (made ??= db.run(
      `CREATE TABLE IF NOT EXISTS docode_previews (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
        machine_id TEXT NOT NULL, machine TEXT NOT NULL, port INTEGER NOT NULL,
        opened_by TEXT, created_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL,
        expires_at INTEGER NOT NULL) STRICT`,
    ))
  const shown = (row: Row): Preview => ({
    previewId: row.id,
    threadId: row.thread_id,
    machineId: row.machine_id,
    machine: row.machine,
    port: row.port,
    url: `${address?.scheme ?? "http"}://${row.id}.${address?.host ?? "localhost"}/`,
    expiresAt: row.expires_at,
  })
  return {
    /** Open one, or answer the one already open for that port of that machine. */
    async open(
      input: { threadId: string; machineId: string; machine: string; port: number; ttlMs?: number },
      userId: string | null,
      now: number,
    ): Promise<Preview> {
      await ready()
      const open = await db.get<Row>(
        `SELECT * FROM docode_previews WHERE thread_id = ? AND machine_id = ? AND port = ?
          AND expires_at > ?`,
        input.threadId,
        input.machineId,
        input.port,
        now,
      )
      const id = open?.id ?? randomId()
      const ttl = Math.min(Math.max(1, Math.floor(input.ttlMs ?? PREVIEW_TTL_MS)), PREVIEW_TTL_MS)
      const expiresAt = now + ttl
      await db.run(
        `INSERT INTO docode_previews (id, thread_id, machine_id, machine, port, opened_by,
          created_at, ttl_ms, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET ttl_ms = excluded.ttl_ms, expires_at = excluded.expires_at`,
        id,
        input.threadId,
        input.machineId,
        input.machine,
        input.port,
        userId,
        now,
        ttl,
        expiresAt,
      )
      // What ran out is of no use to anyone: gone whenever one is opened.
      await db.run("DELETE FROM docode_previews WHERE expires_at <= ?", now)
      return shown({ id, ...rowOf(input), ttl_ms: ttl, expires_at: expiresAt })
    },
    /**
     * The preview an id is, while it lasts and its thread exists. Using it makes it last longer.
     */
    async use(id: string, now: number): Promise<Preview | undefined> {
      await ready()
      const row = await db.get<Row>(
        `SELECT p.* FROM docode_previews p JOIN docode_threads t ON t.id = p.thread_id
          WHERE p.id = ? AND p.expires_at > ?`,
        id,
        now,
      )
      if (row === undefined) return undefined
      if (row.expires_at - now < row.ttl_ms - Math.min(EXTEND_EVERY_MS, row.ttl_ms / 2)) {
        row.expires_at = now + row.ttl_ms
        await db.run("UPDATE docode_previews SET expires_at = ? WHERE id = ?", row.expires_at, id)
      }
      return shown(row)
    },
    async list(threadId: string, now: number): Promise<Preview[]> {
      await ready()
      const rows = await db.all<Row>(
        "SELECT * FROM docode_previews WHERE thread_id = ? AND expires_at > ? ORDER BY created_at",
        threadId,
        now,
      )
      return rows.map(shown)
    },
    /** Close one of a thread's previews, or with no id every one. */
    async close(threadId: string, id?: string): Promise<void> {
      await ready()
      if (id === undefined)
        await db.run("DELETE FROM docode_previews WHERE thread_id = ?", threadId)
      else await db.run("DELETE FROM docode_previews WHERE thread_id = ? AND id = ?", threadId, id)
    },
  }
}
const rowOf = (input: { threadId: string; machineId: string; machine: string; port: number }) => ({
  thread_id: input.threadId,
  machine_id: input.machineId,
  machine: input.machine,
  port: input.port,
})

/** Headers of a request that are about how it reached the server, and never the machine's. */
const NEVER_TO_MACHINE = /^(forwarded|x-forwarded-.*|x-real-ip|x-docode-.*|x-test-.*|cf-.*)$/
/** Cookies that are the app's own session, by name, wherever a browser might send them. */
const APP_COOKIE = /^(__Secure-|__Host-)?(better-auth|docode)[._-]/i
/** The app's own API tokens. Anything else in `authorization` is the previewed server's. */
const APP_TOKEN = /^bearer\s+docode_/i

const refuse = (status: number, error: string, code: string) =>
  Response.json(
    { error, code },
    { status, headers: { "x-robots-tag": "noindex", "referrer-policy": "no-referrer" } },
  )

/** The headers the server on the port is sent: the browser's, less what is not its business. */
function headersToMachine(request: Request, preview: Preview, origin: string): [string, string][] {
  const there = `http://localhost:${preview.port}`
  const headers: [string, string][] = []
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower) || NEVER_TO_MACHINE.test(lower)) return
    if (lower.startsWith("sec-websocket-")) return
    if (lower === "authorization" && APP_TOKEN.test(value)) return
    if (lower === "cookie") {
      // Cookies the previewed server set on this origin are its own. The app's would only be
      // here if it were set for a domain above both, and it goes no further.
      const own = value.split(/;\s*/).filter((one) => !APP_COOKIE.test(one))
      if (own.length > 0) headers.push([name, own.join("; ")])
      return
    }
    // To the server there, the page is its own: it is asked as from the machine itself.
    if (lower === "origin" && value === origin) return void headers.push([name, there])
    if (lower === "referer" && value.startsWith(origin)) {
      return void headers.push([name, there + value.slice(origin.length)])
    }
    headers.push([name, value])
  })
  headers.push([VIA_PREVIEW_HEADER, "1"])
  return headers
}

export type PreviewDeps = {
  address: PreviewAddress | null
  store: ReturnType<typeof previewStore>
  computers: ActorNamespace
  now(): number
  /**
   * Told when a machine answered a preview's request, opened a socket for one, or was sent
   * something on it: someone is looking at that machine's port. Called for every one of them,
   * so whoever listens decides how often to act (`seldom`).
   */
  used?(preview: Preview): void
}

/** A preview's machine is said to be in use at most this often, however much is asked of it. */
export const PREVIEW_USE_EVERY_MS = 30_000

/**
 * Lets a key through once, and again only when `everyMs` have passed since it last got through.
 * What it remembers is in memory, and it forgets what is long past: on a runtime with many
 * short-lived isolates each lets one through, which is still far from one for every request.
 */
export function seldom(everyMs: number, now: () => number): (key: string) => boolean {
  const last = new Map<string, number>()
  return (key) => {
    const at = now()
    const before = last.get(key)
    if (before !== undefined && at - before < everyMs && at >= before) return false
    if (last.size >= 1000) {
      for (const [other, then] of last) if (at - then >= everyMs) last.delete(other)
    }
    last.set(key, at)
    return true
  }
}

/** The preview a request is for: undefined when its host is no preview's, null when unknown. */
async function previewOf(request: Request, deps: PreviewDeps) {
  const url = new URL(request.url)
  const id = previewIdOf(deps.address, url.hostname)
  if (id === undefined) return undefined
  const preview = await deps.store.use(id, deps.now())
  if (preview === undefined) return null
  return { preview, url, origin: `${deps.address!.scheme}://${id}.${deps.address!.host}` }
}

/** What the link said when it could not reach the port, as an answer to a browser. */
async function unreached(answered: Response): Promise<Response> {
  const failure = (await answered.json().catch(() => ({}))) as { error?: string; code?: string }
  return refuse(
    answered.status === 503 ? 503 : 502,
    failure.error ?? "The machine did not answer",
    failure.code ?? "unavailable",
  )
}

/**
 * Answer a request to a preview's host from the port it names: any method, the path and query
 * as given, the answer as it arrives. Undefined when the host is not a preview's.
 */
export async function servePreview(
  request: Request,
  deps: PreviewDeps,
): Promise<Response | undefined> {
  const found = await previewOf(request, deps)
  if (found === undefined) return undefined
  // An id that was never one, ran out, was closed, or whose thread is gone: all the same.
  if (found === null) return refuse(404, "There is no such preview", "not_found")
  const { preview, url, origin } = found
  // A WebSocket is whoever owns the upgrade's to carry, with `openPreviewSocket`. Here it would
  // arrive as an ordinary request, which the server on the port would refuse less plainly.
  if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
    return refuse(501, "A WebSocket to a preview is not carried on this runtime yet", "unavailable")
  }
  const bodiless = request.method === "GET" || request.method === "HEAD" || request.body === null
  const answered = await deps.computers.get(preview.machineId).fetch(
    new Request("http://computer/http", {
      method: "POST",
      headers: {
        "x-tunnel": encodeURIComponent(
          JSON.stringify({
            port: preview.port,
            method: request.method,
            path: `${url.pathname}${url.search}`,
            headers: headersToMachine(request, preview, origin),
          }),
        ),
      },
      ...(bodiless ? {} : { body: request.body, duplex: "half" }),
      signal: request.signal,
    } as RequestInit),
  )
  const said = answered.headers.get("x-tunnel")
  if (!answered.ok || said === null) return unreached(answered)
  // The machine answered, whatever its server said: it is running, and someone is looking.
  deps.used?.(preview)
  const answer = JSON.parse(decodeURIComponent(said)) as {
    status: number
    headers: [string, string][]
  }
  const out = new Headers()
  // A redirect to the server's own address, as the machine knows it, stays on the preview.
  const local = new RegExp(
    `^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${preview.port}(?=[/?#]|$)`,
  )
  for (const [name, value] of answer.headers) {
    const lower = name.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === "x-tunnel") continue
    try {
      out.append(name, lower === "location" ? value.replace(local, origin) : value)
    } catch {
      // Not a header a response here can carry.
    }
  }
  out.set("x-robots-tag", "noindex")
  out.set("referrer-policy", "no-referrer")
  const empty = answer.status === 204 || answer.status === 205 || answer.status === 304
  if (empty || request.method === "HEAD") await answered.body?.cancel().catch(() => {})
  return new Response(empty || request.method === "HEAD" ? null : answered.body, {
    status: answer.status >= 200 && answer.status <= 599 ? answer.status : 502,
    headers: out,
  })
}

/** As much of a WebSocket as carrying one needs: `ws`'s on Node, a `WebSocketPair`'s end elsewhere. */
export type PreviewClientSocket = {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown
  on(event: "close", listener: (code: number, reason: unknown) => void): unknown
  on(event: "error", listener: (error: unknown) => void): unknown
}

export type PreviewSocket = {
  /** The subprotocol the server on the port chose, to accept the browser's socket with. */
  protocol: string
  /** Carry messages between the browser's socket, once accepted, and the machine's. */
  attach(socket: PreviewClientSocket): void
}

type SocketEvent = { data: string; binary: boolean } | { close: true; code: number; reason: string }
/** A close code a socket may send itself; any other is said as "going away". */
const sendable = (code: number) => (code === 1000 || (code >= 3000 && code <= 4999) ? code : 1001)
const toBase64 = (bytes: Uint8Array) => {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(binary)
}
const fromBase64 = (data: string) => Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))
const bytesOf = (data: unknown): Uint8Array =>
  data instanceof Uint8Array
    ? data
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : Array.isArray(data)
        ? bytesOf(data.reduce((all, one) => [...all, ...bytesOf(one)], [] as number[]))
        : new TextEncoder().encode(String(data))

/**
 * A WebSocket to a preview's host: opened to the port first, so that the browser's is accepted
 * only when the server there accepted, and with the subprotocol it chose. Undefined when the
 * host is not a preview's; a `Response` when it cannot be opened.
 *
 * The machine's end is a request to its link whose body is what the browser says and whose
 * answer is what the server says, one event to a line. Whoever owns the upgrade accepts the
 * browser's socket and hands it to `attach`.
 */
export async function openPreviewSocket(
  request: Request,
  deps: PreviewDeps,
): Promise<PreviewSocket | Response | undefined> {
  const found = await previewOf(request, deps)
  if (found === undefined) return undefined
  if (found === null) return refuse(404, "There is no such preview", "not_found")
  const { preview, url, origin } = found
  const encoder = new TextEncoder()
  let toMachine!: ReadableStreamDefaultController<Uint8Array>
  const said = new ReadableStream<Uint8Array>({
    start: (controller) => void (toMachine = controller),
  })
  const say = (event: SocketEvent) => {
    try {
      toMachine.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
      if ("close" in event) toMachine.close()
    } catch {
      // Already over.
    }
  }
  const answered = await deps.computers.get(preview.machineId).fetch(
    new Request("http://computer/ws", {
      method: "POST",
      headers: {
        "x-tunnel": encodeURIComponent(
          JSON.stringify({
            port: preview.port,
            path: `${url.pathname}${url.search}`,
            headers: headersToMachine(request, preview, origin),
            protocols: (request.headers.get("sec-websocket-protocol") ?? "")
              .split(",")
              .map((one) => one.trim())
              .filter((one) => one !== ""),
          }),
        ),
      },
      body: said,
      duplex: "half",
    } as RequestInit),
  )
  const head = answered.headers.get("x-tunnel")
  if (!answered.ok || head === null || answered.body === null) return unreached(answered)
  const { protocol } = JSON.parse(decodeURIComponent(head)) as { protocol: string }
  const events = answered.body
  deps.used?.(preview)
  return {
    protocol,
    attach(socket) {
      let over = false
      socket.on("message", (data, isBinary) => {
        // A preview being talked to is a preview in use.
        deps.used?.(preview)
        if (isBinary) say({ data: toBase64(bytesOf(data)), binary: true })
        else
          say({
            data: typeof data === "string" ? data : new TextDecoder().decode(bytesOf(data)),
            binary: false,
          })
      })
      const ended = (code: number, reason: unknown) => {
        if (over) return
        over = true
        say({ close: true, code: sendable(code), reason: String(reason ?? "") })
      }
      socket.on("close", ended)
      socket.on("error", () => ended(1011, "The connection broke"))
      void (async () => {
        const reader = events.pipeThrough(new TextDecoderStream() as never).getReader()
        let pending = ""
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            pending += value as unknown as string
            const lines = pending.split("\n")
            pending = lines.pop()!
            for (const line of lines) {
              if (line === "") continue
              const event = JSON.parse(line) as SocketEvent
              if ("close" in event) {
                over = true
                return socket.close(sendable(event.code), event.reason.slice(0, 120))
              }
              socket.send(event.binary ? fromBase64(event.data) : event.data)
            }
          }
          if (!over) socket.close(1001, "The machine's end went away")
        } catch {
          if (!over) socket.close(1011, "The link broke")
        }
        over = true
      })()
    },
  }
}
