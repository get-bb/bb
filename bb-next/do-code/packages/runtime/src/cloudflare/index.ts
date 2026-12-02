import { DeadlineError, within } from "../deadline.ts"
import { isTransientD1Error, onlyReads } from "../transient.ts"
import { DurableObject } from "cloudflare:workers"
import {
  ACTOR_NAME_HEADER,
  type Actor,
  type ActorHost,
  type ActorNamespace,
  type AppDatabase,
  type ActorSocket,
  type BlobStore,
  type SocketAutoResponse,
  type SqlValue,
} from "../index.ts"
import { R2BlobStore } from "./blobs.ts"
import { answerExport, durableObjectQuery, EXPORT_HEADER, isExportToken } from "./export.ts"
import { DurableObjectSqliteDatabase } from "./sqlite.ts"

export { R2BlobStore } from "./blobs.ts"
export { DurableObjectSqliteDatabase } from "./sqlite.ts"

const NAME_KEY = "docode:actor-name"

export type DurableActorOptions<Env> = {
  /** Build the actor once its host is ready. Called at most once per object instance. */
  create(host: ActorHost, env: Env): Actor
  /** Blob storage for the actor named `name`. */
  blobs(env: Env, name: string): BlobStore
  /** Answered by the runtime while the object hibernates. */
  socketAutoResponse?: SocketAutoResponse
  /** The deployment's secret, which opens the export door (`export.ts`). Without it there is none. */
  exportSecret?(env: Env): string | undefined
  /**
   * Whether the deployment is frozen: its data is being moved somewhere else, and nothing here
   * may change it meanwhile. A frozen object runs nothing of its actor. Its wake-up is put off,
   * not spent, so that it is still there to be exported, and to fire if the freeze is lifted.
   */
  frozen?(env: Env): boolean
}

/** How long a frozen object puts its wake-up off each time it comes due. */
const FROZEN_ALARM_MS = 60_000

/** Wrap a hibernatable WebSocket; its id lives in the attachment, which survives hibernation. */
function actorSocket(socket: WebSocket): ActorSocket {
  const attachment = socket.deserializeAttachment() as { id?: string } | null
  return {
    id: attachment?.id ?? "",
    send: (data) => {
      try {
        socket.send(data)
        return true
      } catch {
        return false
      }
    },
    close: (code, reason) => {
      try {
        socket.close(code, reason)
      } catch {
        // Already closed.
      }
    },
  }
}

/**
 * Durable Object class hosting one `Actor`.
 *
 * A Durable Object cannot always read the name it was addressed by, so the stub from
 * `durableObjectNamespace()` sends it in a header and the object stores it for alarm wake-ups.
 */
export function createDurableActorClass<Env>(options: DurableActorOptions<Env>) {
  return class DurableActor extends DurableObject<Env> {
    #actor: Actor | undefined
    #database: DurableObjectSqliteDatabase | undefined
    /**
     * The alarm as this instance last set or read it: null for none, undefined where it is not
     * known (a new instance, or one whose alarm just fired). Every `setAlarm` is a row written,
     * and the actors set theirs at the end of every request, mostly to the time it already has.
     */
    #alarmAt: number | null | undefined

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env)
      const auto = options.socketAutoResponse
      if (auto !== undefined) {
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(auto.request, auto.response))
      }
    }

    /**
     * Let go of the actor in memory, as the runtime does when it replaces an isolate: what it
     * had running is gone for the next one, which is built over the same storage by the next
     * request or alarm. For tests that want to see what only being replaced shows.
     */
    unload(): void {
      this.#database?.retire()
      this.#actor = undefined
      this.#database = undefined
    }

    #host(name: string): ActorHost {
      const storage = this.ctx.storage
      const database = (this.#database ??= new DurableObjectSqliteDatabase(storage))
      return {
        name,
        sql: database,
        blobs: options.blobs(this.env, name),
        now: () => Date.now(),
        setAlarm: async (requested) => {
          // A time at or before the epoch means "now" to whoever asked; the runtime refuses it
          // outright (setAlarm() cannot be called with an alarm time <= 0), which would leave
          // the object with no alarm at all.
          const at = requested === null ? null : Math.max(requested, 1)
          if (at === this.#alarmAt) return
          // Unknown until the write is done: a write that fails leaves it unknown.
          this.#alarmAt = undefined
          if (at === null) await storage.deleteAlarm()
          else await storage.setAlarm(at)
          this.#alarmAt = at
        },
        getAlarm: async () => {
          const at = await storage.getAlarm()
          this.#alarmAt = at
          return at
        },
        sockets: () =>
          this.ctx
            .getWebSockets()
            .filter((socket) => socket.readyState === WebSocket.OPEN)
            .map(actorSocket),
        destroy: async () => {
          for (const socket of this.ctx.getWebSockets()) {
            try {
              socket.close(1001, "This actor was deleted")
            } catch {
              // Already closed.
            }
          }
          const blobs = options.blobs(this.env, name)
          for (const object of await blobs.list("")) await blobs.delete(object.key)
          await storage.deleteAlarm()
          await storage.deleteAll()
          this.#alarmAt = null
          // The next request for this name builds a new actor on empty storage.
          this.#actor = undefined
          this.#database = undefined
        },
        reset: async () => {
          // Only the actor this host was made for: a later one is left alone.
          if (this.#database !== database) return
          // The next request builds a new actor over the same storage, and what the old one
          // still has under way can no longer write to it.
          database.retire()
          this.#actor = undefined
          this.#database = undefined
        },
      }
    }

    async #load(request?: Request): Promise<Actor> {
      if (this.#actor !== undefined) return this.#actor
      let name = await this.ctx.storage.get<string>(NAME_KEY)
      if (name === undefined) {
        name = request?.headers.get(ACTOR_NAME_HEADER) ?? undefined
        if (name === undefined) throw new Error("Actor was reached without a name")
        await this.ctx.storage.put(NAME_KEY, name)
      }
      this.#actor ??= options.create(this.#host(name), this.env)
      return this.#actor
    }

    override async fetch(request: Request): Promise<Response> {
      // The export door (`export.ts`): this object's own database read out, to a caller who
      // holds the deployment's secret. Answered before anything is loaded, so that an object
      // nobody ever used is not made by being asked, and nothing of the actor runs.
      const exporting = request.headers.get(EXPORT_HEADER)
      if (exporting !== null) {
        if (!(await isExportToken(options.exportSecret?.(this.env), exporting))) {
          return new Response("Not found", { status: 404 })
        }
        const storage = this.ctx.storage
        return answerExport(new URL(request.url), durableObjectQuery(storage.sql), async () => ({
          alarm: await storage.getAlarm(),
        }))
      }
      if (options.frozen?.(this.env) === true) {
        return Response.json(
          { error: "Do Code is being moved to a new server", code: "frozen" },
          { status: 503, headers: { "retry-after": "30", "cache-control": "no-store" } },
        )
      }
      const actor = await this.#load(request)
      const upgrading = request.headers.get("upgrade")?.toLowerCase() === "websocket"
      if (!upgrading || actor.socketOpen === undefined) return actor.fetch(request)
      const pair = new WebSocketPair()
      const client = pair[0]
      const server = pair[1]
      server.serializeAttachment({ id: crypto.randomUUID() })
      // Hibernatable: the object can be unloaded while the socket stays connected.
      this.ctx.acceptWebSocket(server)
      await actor.socketOpen(actorSocket(server), request)
      return new Response(null, { status: 101, webSocket: client })
    }

    override async webSocketMessage(
      socket: WebSocket,
      message: string | ArrayBuffer,
    ): Promise<void> {
      if (typeof message !== "string") return
      if (options.frozen?.(this.env) === true) return
      await (await this.#load()).socketMessage?.(actorSocket(socket), message)
    }

    override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
      if (options.frozen?.(this.env) === true) return
      await (await this.#load()).socketClose?.(actorSocket(socket), code, reason)
    }

    override async webSocketError(socket: WebSocket): Promise<void> {
      if (options.frozen?.(this.env) === true) return
      await (await this.#load()).socketClose?.(actorSocket(socket), 1006, "socket error")
    }

    override async alarm(): Promise<void> {
      // Spent by firing; one it sets again from here is written.
      this.#alarmAt = undefined
      if (options.frozen?.(this.env) === true) {
        await this.ctx.storage.setAlarm(Date.now() + FROZEN_ALARM_MS)
        return
      }
      await (await this.#load()).alarm()
    }
  }
}

/** `ActorNamespace` over a Durable Object namespace binding. */
export function durableObjectNamespace(binding: DurableObjectNamespace): ActorNamespace {
  return {
    get: (name) => ({
      fetch: (request) => {
        const headers = new Headers(request.headers)
        headers.set(ACTOR_NAME_HEADER, name)
        return binding.get(binding.idFromName(name)).fetch(new Request(request, { headers }))
      },
    }),
  }
}

function bindD1(value: SqlValue): unknown {
  return value instanceof Uint8Array ? value.slice().buffer : value
}

/** How long a query to D1 is waited for. */
const D1_WAIT_MS = 30_000

/**
 * How long to wait before asking a read again after each failure D1 says is passing. About four
 * seconds in all: D1 retries a read twice itself, at once, and a blip outlasted that.
 */
const D1_READ_RETRY_MS = [250, 1_000, 3_000]

/** `AppDatabase` over a D1 binding. */
export function d1Database(
  database: D1Database,
  waitMs = D1_WAIT_MS,
  readRetryMs: readonly number[] = D1_READ_RETRY_MS,
): AppDatabase {
  const prepare = (sql: string, params: readonly SqlValue[]) =>
    database.prepare(sql).bind(...params.map(bindD1))
  // A query that is never answered ends in an error that says so, not in a wait without end.
  const answered = <T>(work: Promise<T>) =>
    within(waitMs, `The database did not answer within ${Math.round(waitMs / 1000)} s.`, work)
  /**
   * A statement that only reads is asked again after a failure D1 says is passing, a few times
   * and shortly. A write is not: it may have been made before the failure. Nor is a read that
   * was not answered at all, whose wait has already been long.
   */
  const read = async <T>(sql: string, ask: () => Promise<T>): Promise<T> => {
    const retry = onlyReads(sql)
    for (let attempt = 0; ; attempt++) {
      try {
        return await answered(ask())
      } catch (error) {
        const delay = readRetryMs[attempt]
        if (!retry || delay === undefined || error instanceof DeadlineError) throw error
        if (!isTransientD1Error(error)) throw error
        await new Promise((done) => setTimeout(done, delay))
      }
    }
  }
  return {
    run: async (sql, ...params) => {
      await answered(prepare(sql, params).run())
    },
    get: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      (await read(sql, () => prepare(sql, params).first<T>())) ?? undefined,
    all: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      (await read(sql, () => prepare(sql, params).all<T>())).results,
    batch: async (statements) => {
      if (statements.length === 0) return
      await answered(
        database.batch(statements.map(({ sql, params }) => prepare(sql, params ?? []))),
      )
    },
  }
}

export function r2Blobs(bucket: R2Bucket, prefix = ""): BlobStore {
  return new R2BlobStore(bucket, prefix)
}

export {
  answerExport,
  d1Query,
  EXPORT_HEADER,
  exportToken,
  isExportToken,
  type ExportedRows,
  type ExportedSchema,
} from "./export.ts"
