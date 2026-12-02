import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync, type StatementSync } from "node:sqlite"
import {
  type NodeSqliteDatabase,
  openNodeSqliteDatabase,
} from "@earendil-works/pi-durable/storage/sqlite/node"
import type {
  Actor,
  ActorFactory,
  ActorHost,
  ActorNamespace,
  ActorSocket,
  ActorStub,
  AppDatabase,
  BlobStore,
  SocketAutoResponse,
  SqliteDatabase,
  SqliteExecutor,
  SqliteValue,
  SqlValue,
} from "../index.ts"
import { FileBlobStore } from "./blobs.ts"
import {
  actorFileName,
  type ColdFacts,
  DATABASE_SUFFIXES,
  type EvictedRecord,
  type EvictOutcome,
  INDEX_FILE,
  INDEX_TABLES,
  readColdFacts,
  readEvicted,
  sizeOf,
} from "./cold.ts"
import { NotRetired, type Replication, type Retired, type WriteKind } from "./replication.ts"

export { FileBlobStore } from "./blobs.ts"
export {
  actorFileName,
  actorNameOf,
  type ColdFacts,
  type EvictedRecord,
  type EvictOutcome,
  readColdFacts,
  readEvicted,
} from "./cold.ts"
export { databaseDigest, type DatabaseDigest } from "./digest.ts"
export {
  litestream,
  localPosition,
  type LitestreamOptions,
  NotRetired,
  replicaAddress,
  type Replication,
  type ReplicationTally,
  type Retired,
  SCRATCH_DIR,
  type WriteKind,
} from "./replication.ts"
export { S3BlobStore, s3FromUrl, type S3Options } from "./s3-blobs.ts"

/**
 * An actor whose database is not on the disk and could not be brought back: in the replica
 * only, which could not be reached, or with none to ask. Nothing is made in its place. Its
 * callers are answered 503, its alarm is tried again, and the next use tries again.
 */
export class ActorUnavailable extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "ActorUnavailable"
  }
}

/** Longest delay `setTimeout` takes; a later alarm is re-armed when this one fires. */
const MAX_TIMER_MS = 2_147_483_647
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 60_000

export type NodeActorNamespaceOptions = {
  /** Directory holding one SQLite file per actor, and the alarm index. */
  readonly directory: string
  readonly factory: ActorFactory
  /** Blob storage for the actor named `name`. */
  readonly blobs: (name: string) => BlobStore
  readonly now?: () => number
  /** Receives alarm failures; an alarm that fails is retried with backoff. */
  readonly onError?: (error: unknown, name: string) => void
  /** Answered here without calling the actor, as a Durable Object does while hibernating. */
  readonly socketAutoResponse?: SocketAutoResponse
  /**
   * Unload an actor that has had nothing to do for this long: no request in flight, no response
   * still being read, no alarm running. Its sockets stay connected, its alarm stays armed and
   * its next use loads it again from its database, as a Durable Object's does. Without this an
   * actor stays in memory until the process ends, which hides what only being unloaded shows.
   * Default: never.
   */
  readonly idleMs?: number
  /**
   * What keeps a second copy of the files (`replication.ts`): told of each actor's file as it is
   * opened and when it is unloaded, and asked for a file that is not on disk before one is made.
   * A failure of it is reported and the actor carries on: a thread that cannot be copied for a
   * while is still a thread someone is using.
   */
  readonly replication?: Replication
  /**
   * How soon a statement an actor ran has to be in the second copy, where that is not the usual
   * time: `"ephemeral"` for a write nobody would miss (who has a socket open), `"soon"` for one
   * that must be found again rather than made again (a tool call that began). Asked once for
   * each statement's text, and only for statements that write. Default: every write is as any.
   */
  readonly writes?: (sql: string) => WriteKind | undefined
  /**
   * False for a namespace whose actors are never woken by the clock: an alarm that is set is
   * recorded and nothing more. For a copy of a deployment's data that must not act by itself
   * (a rehearsal): what would have polled, run on a schedule or carried a run on does not.
   * Default: true.
   */
  readonly timers?: boolean
}

/** The part of a `ws` WebSocket the namespace uses, so this package does not depend on `ws`. */
export interface SocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown
  on(event: "close", listener: (code: number, reason: unknown) => void): unknown
  on(event: "error", listener: (error: unknown) => void): unknown
}

const SOCKET_OPEN = 1

type Instance = {
  readonly actor: Actor
  readonly database: NodeSqliteDatabase
  /** Requests, alarms and socket calls in flight, and responses whose body is still being read. */
  busy: number
  /** When it last had something to do. */
  usedAt: number
}

type Alarm = {
  timer: ReturnType<typeof setTimeout> | undefined
  /** The pending wake-up. Null while its handler runs, unless the handler set a new one. */
  at: number | null
  /** Whether it keeps work going that is under way (`ActorHost.setAlarm`). */
  live: boolean
  /** What the index holds of it: what a server that starts again would read. */
  recorded: { at: number; live: boolean } | undefined
  firing: boolean
  failures: number
}

/**
 * Hosts actors in this process: one SQLite file each, loaded on first use.
 *
 * Alarms are recorded in an index database before they are armed, so a restart re-arms them with
 * `start()`. An alarm stays recorded until its handler resolves, which makes delivery at-least-once
 * across crashes, the same guarantee a Durable Object alarm gives. One recorded as `live` (work
 * under way) is fired at once by `start()`, whenever it was due: the work it kept going was cut by
 * the stop, and waits for it.
 */
export class NodeActorNamespace implements ActorNamespace {
  readonly #options: NodeActorNamespaceOptions
  readonly #instances = new Map<string, Promise<Instance>>()
  readonly #alarms = new Map<string, Alarm>()
  readonly #sockets = new Map<string, Map<string, { like: SocketLike; socket: ActorSocket }>>()
  /**
   * Actors being evicted to the replica. An opening of one waits for that to end, and says it
   * wants the actor, which stops the eviction before anything is deleted.
   */
  readonly #leaving = new Map<string, { wanted: boolean; done: Promise<void> }>()
  #socketCounter = 0
  readonly #index: DatabaseSync
  readonly #indexFile: string
  readonly #indexStatement: ReturnType<typeof statementCache>
  #closed = false
  #sweeper: ReturnType<typeof setInterval> | undefined
  /** What `writes` said of each statement's text: asked once. */
  readonly #kindOf = new Map<string, WriteKind | undefined>()
  readonly #kinds = (sql: string): WriteKind | undefined => {
    const writes = this.#options.writes
    if (writes === undefined) return undefined
    if (this.#kindOf.has(sql)) return this.#kindOf.get(sql)
    const kind = writes(sql)
    // Statements are fixed strings, but for a few that name their rows in their text.
    if (this.#kindOf.size >= 1_024) this.#kindOf.clear()
    this.#kindOf.set(sql, kind)
    return kind
  }

  constructor(options: NodeActorNamespaceOptions) {
    this.#options = options
    mkdirSync(options.directory, { recursive: true })
    // Files were once named with the `%` of their percent-encoding (see `actorFileName`): they
    // are given the names they are looked for under now. Nothing has them open yet.
    for (const entry of readdirSync(options.directory)) {
      if (entry.includes("%") && /\.sqlite(-wal|-shm)?$/.test(entry)) {
        renameSync(
          join(options.directory, entry),
          join(options.directory, entry.replaceAll("%", "=")),
        )
      }
    }
    const indexFile = join(options.directory, INDEX_FILE)
    options.replication?.restoreNow(indexFile)
    this.#index = new DatabaseSync(indexFile)
    this.#index.exec("PRAGMA journal_mode = WAL")
    for (const table of INDEX_TABLES) this.#index.exec(table)
    // An index from before alarms said whether they were live.
    const columns = this.#index.prepare("PRAGMA table_info(alarms)").all() as { name: string }[]
    if (!columns.some((column) => column.name === "live"))
      this.#index.exec("ALTER TABLE alarms ADD COLUMN live INTEGER NOT NULL DEFAULT 0")
    this.#indexStatement = statementCache(this.#index)
    this.#indexFile = indexFile
    void this.#replicated(indexFile, "opened")
    if (options.idleMs !== undefined) {
      const every = Math.max(Math.min(options.idleMs / 2, 30_000), 10)
      this.#sweeper = setInterval(() => void this.#sweep(), every)
      // Looking for idle actors must not keep the process from exiting.
      this.#sweeper.unref?.()
    }
  }

  /** Unload every actor that has been idle for long enough. */
  async #sweep(): Promise<void> {
    const idleMs = this.#options.idleMs
    if (idleMs === undefined || this.#closed) return
    for (const [name, loading] of this.#instances) {
      const instance = await loading.catch(() => undefined)
      if (instance === undefined) continue
      if (instance.busy === 0 && Date.now() - instance.usedAt >= idleMs) await this.evict(name)
    }
  }

  /**
   * Unload an actor now, or every actor, as a runtime may at any moment it is idle. Resolves
   * false for one that is busy or not loaded. Unfinished work stays in its database, and its
   * alarm and its sockets stay with the namespace, so the next use carries on. For tests that
   * want to see what only being unloaded shows.
   */
  async evict(name?: string): Promise<boolean> {
    if (name === undefined) {
      let any = false
      for (const loaded of [...this.#instances.keys()]) any = (await this.evict(loaded)) || any
      return any
    }
    const loading = this.#instances.get(name)
    if (loading === undefined) return false
    const instance = await loading.catch(() => undefined)
    if (instance === undefined || instance.busy > 0) return false
    // Work it started for itself, such as a run nobody is waiting on, is not to be cut off:
    // its database would be closed under it.
    if ((await instance.actor.idle?.()) === false) return false
    if (instance.busy > 0) return false
    // Whoever asks for it from here on gets a fresh one.
    if (this.#instances.get(name) !== loading) return false
    this.#instances.delete(name)
    try {
      await instance.actor.close?.()
    } finally {
      await instance.database.close()
      if (!this.#closed) this.#used(name)
      await this.#replicated(this.#file(name), "closed")
    }
    return true
  }

  /** Write down that an actor was used now: what being idle is counted from. */
  #used(name: string): void {
    this.#indexStatement(
      "INSERT INTO used (name, at) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at",
      (statement) => statement.run(name, this.#now()),
    )
    // A day more or less of being idle is nothing a copy has to hold at once.
    this.#indexWrote("ephemeral")
  }

  /** Tell the replication that the index was written. */
  #indexWrote(kind?: WriteKind): void {
    this.#options.replication?.wrote(this.#indexFile, kind)
  }

  /**
   * Have what an actor wrote sent to the second copy now: its work began (`live`) or ended.
   * That it began goes with it: a server made from a copy that had the work and not its
   * wake-up would leave it until someone opened the thread. That it ended can wait: one made
   * from a copy that still says it is under way wakes the actor, which finds nothing to do.
   * Not waited for, and what goes wrong is reported.
   */
  #flush(name: string, live: boolean): void {
    const replication = this.#options.replication
    if (replication === undefined) return
    for (const file of live ? [this.#file(name), this.#indexFile] : [this.#file(name)])
      replication.flush(file).catch((error: unknown) => this.#options.onError?.(error, name))
  }

  #evictedRecord(name: string): EvictedRecord | undefined {
    return this.#indexStatement(
      "SELECT name, at, position, digest, bytes, replica FROM evicted WHERE name = ?",
      (statement) => statement.get(name),
    ) as EvictedRecord | undefined
  }

  /** The actors evicted to the replica, as written down. */
  evicted(): EvictedRecord[] {
    return readEvicted(this.#index)
  }

  /** What is known of every actor whose file is on the disk, for deciding which are cold. */
  coldFacts(): ColdFacts[] {
    const sidecars = (file: string) => this.#options.replication?.sidecars(file) ?? []
    return readColdFacts(this.#options.directory, this.#index, sidecars).map((facts) => {
      const alarm = this.#alarms.get(facts.name)
      return {
        ...facts,
        // What is in memory is newer than the index while an alarm is being set or fired.
        ...(alarm === undefined
          ? {}
          : { alarmAt: alarm.firing ? this.#now() : alarm.at, live: alarm.live || alarm.firing }),
        loaded: this.#instances.has(facts.name) || this.#leaving.has(facts.name),
        watched: [...(this.#sockets.get(facts.name)?.values() ?? [])].some(
          ({ like }) => like.readyState === SOCKET_OPEN,
        ),
      }
    })
  }

  /**
   * Delete an actor's database from this disk, leaving it in the replica only, when it is safe
   * to: it is not loaded and nothing holds it (no request, no socket, no alarm firing or due
   * within `alarmMarginMs`, no live alarm), and the replication shows the replica holds it as it
   * is (`Replication.retire`). The eviction is written down before anything is deleted, so the
   * next opening restores it whatever was left on the disk; an opening that comes while this is
   * under way waits for it, and stops it if nothing was deleted yet. Resolves with why not when
   * it was not evicted; a file that stays is never a failure.
   */
  async evictToReplica(name: string, options: { alarmMarginMs: number }): Promise<EvictOutcome> {
    const no = (reason: string, detail?: string): EvictOutcome => ({
      evicted: false,
      reason,
      ...(detail === undefined ? {} : { detail }),
    })
    const replication = this.#options.replication
    if (replication === undefined) return no("no-replica")
    if (this.#closed) return no("closed")
    const file = this.#file(name)
    if (this.#leaving.has(name)) return no("leaving")
    if (this.#evictedRecord(name) !== undefined) return no("evicted")
    if (!existsSync(file)) return no("missing")
    if (this.#instances.has(name)) return no("loaded")
    const [facts] = readColdFacts(this.#options.directory, this.#index, (path) =>
      replication.sidecars(path),
    ).filter((each) => each.name === name)
    if (facts === undefined) return no("missing")
    if ((this.#sockets.get(name)?.size ?? 0) > 0) return no("watched")
    const alarm = this.#alarms.get(name)
    const alarmAt = alarm === undefined ? facts.alarmAt : alarm.firing ? this.#now() : alarm.at
    if ((alarm?.live ?? facts.live) || alarm?.firing === true) return no("alarm-soon")
    if (alarmAt !== null && alarmAt - this.#now() < options.alarmMarginMs) return no("alarm-soon")
    // Its idle time is kept as it was: retiring it touches its file, which is not a use.
    this.#indexStatement(
      "INSERT INTO used (name, at) VALUES (?, ?) ON CONFLICT (name) DO NOTHING",
      (statement) => statement.run(name, facts.usedAt),
    )
    this.#indexWrote("ephemeral")
    const done = Promise.withResolvers<void>()
    const leaving = { wanted: false, done: done.promise }
    this.#leaving.set(name, leaving)
    try {
      let retired: Retired
      try {
        retired = await replication.retire(file)
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        return no(error instanceof NotRetired ? error.reason : "replica-error", detail)
      }
      // Asked for while it was being retired, or the namespace closed: it stays.
      if (leaving.wanted || this.#instances.has(name)) return no("opened")
      if (this.#closed) return no("closed")
      if ((this.#sockets.get(name)?.size ?? 0) > 0) return no("watched")
      const bytes =
        DATABASE_SUFFIXES.reduce((sum, suffix) => sum + sizeOf(`${file}${suffix}`), 0) +
        replication.sidecars(file).reduce((sum, path) => sum + sizeOf(path), 0)
      // Written down first: from here on its next opening restores it from the replica, and
      // nothing that is left on the disk is read again.
      this.#indexStatement(
        "INSERT INTO evicted (name, at, position, digest, bytes, replica) VALUES (?, ?, ?, ?, ?, ?)",
        (statement) =>
          statement.run(
            name,
            this.#now(),
            retired.position,
            retired.digest,
            bytes,
            retired.replica,
          ),
      )
      this.#indexWrote()
      for (const suffix of DATABASE_SUFFIXES) rmSync(`${file}${suffix}`, { force: true })
      for (const path of replication.sidecars(file)) rmSync(path, { recursive: true, force: true })
      return { evicted: true, bytes }
    } finally {
      this.#leaving.delete(name)
      done.resolve()
    }
  }

  #file(name: string): string {
    return join(this.#options.directory, actorFileName(name))
  }

  /** Tell the replication of a file. What goes wrong there is reported, and nothing more. */
  async #replicated(file: string, what: "opened" | "closed"): Promise<void> {
    try {
      await this.#options.replication?.[what](file)
    } catch (error) {
      this.#options.onError?.(error, file)
    }
  }

  /** Run something of an actor's, counting it as busy until it is done. */
  async #use<T>(name: string, work: (actor: Actor) => Promise<T> | T): Promise<T> {
    const instance = await this.#load(name)
    instance.busy++
    try {
      return await work(instance.actor)
    } finally {
      instance.busy--
      instance.usedAt = Date.now()
    }
  }

  /**
   * A response whose body counts as work in flight until it has been read to its end or
   * dropped: a stream of events keeps its actor loaded for as long as someone is reading it.
   */
  #held(instance: Instance, response: Response): Response {
    let released = false
    const release = () => {
      if (released) return
      released = true
      instance.busy--
      instance.usedAt = Date.now()
    }
    if (response.body === null) {
      release()
      return response
    }
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            release()
            controller.close()
          } else controller.enqueue(value)
        } catch (error) {
          release()
          controller.error(error)
        }
      },
      cancel(reason) {
        release()
        return reader.cancel(reason)
      },
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now()
  }

  /**
   * Wake an actor now as its alarm would, loading it first if need be, and resolve when it has
   * been. The recorded alarm is left as it is. For tests that move a clock of their own and
   * want each wake-up to have happened before the next.
   */
  wake(name: string): Promise<void> {
    return this.#use(name, (actor) => actor.alarm())
  }

  get(name: string): ActorStub {
    return {
      fetch: async (request) => {
        let instance: Instance
        try {
          instance = await this.#load(name)
        } catch (error) {
          if (!(error instanceof ActorUnavailable)) throw error
          this.#options.onError?.(error, name)
          // The shape of an operation's error (`@do-code/plugin`'s `errorResponse`).
          return Response.json(
            { error: `${error.message}. Try again in a moment.`, code: "unavailable" },
            { status: 503, headers: { "retry-after": "5" } },
          )
        }
        instance.busy++
        let response: Response
        try {
          response = await instance.actor.fetch(request)
        } catch (error) {
          instance.busy--
          instance.usedAt = Date.now()
          throw error
        }
        return this.#held(instance, response)
      },
    }
  }

  /**
   * Attach an accepted WebSocket to the actor named `name`. The caller has already authenticated
   * `request`, the request that upgraded.
   */
  async connect(name: string, like: SocketLike, request: Request): Promise<void> {
    const { actor: first } = await this.#load(name)
    if (first.socketOpen === undefined) {
      like.close(1011, "This actor does not accept sockets")
      return
    }
    const id = `s${++this.#socketCounter}`
    const socket: ActorSocket = {
      id,
      send: (data) => {
        if (like.readyState !== SOCKET_OPEN) return false
        try {
          like.send(data)
          return true
        } catch {
          return false
        }
      },
      close: (code, reason) => like.close(code, reason),
    }
    let sockets = this.#sockets.get(name)
    if (sockets === undefined) this.#sockets.set(name, (sockets = new Map()))
    sockets.set(id, { like, socket })
    const report = (error: unknown) => this.#options.onError?.(error, name)
    const auto = this.#options.socketAutoResponse
    let closed = false
    const close = (code: number, reason: string) => {
      if (closed) return
      closed = true
      sockets.delete(id)
      // A socket that outlives the namespace (a daemon's, ended as its deployment closes) has
      // no actor left to tell.
      if (this.#closed) return
      // The actor may have been unloaded since the socket opened: whichever is loaded now hears.
      void this.#use(name, (actor) => actor.socketClose?.(socket, code, reason)).catch(report)
    }
    like.on("message", (data, isBinary) => {
      if (isBinary) return
      const text = typeof data === "string" ? data : String(data)
      if (auto !== undefined && text === auto.request) {
        socket.send(auto.response)
        return
      }
      void this.#use(name, (actor) => actor.socketMessage?.(socket, text)).catch(report)
    })
    like.on("close", (code, reason) => close(code, String(reason ?? "")))
    like.on("error", () => close(1006, "socket error"))
    await this.#use(name, (actor) => actor.socketOpen?.(socket, request))
  }

  /**
   * Re-arm every recorded alarm. Call once after constructing the namespace. One that kept work
   * going (`live`) goes off now: the work was cut when the process before this one ended, and
   * waiting for the time it was set for would leave it cut until then.
   */
  start(): void {
    const rows = this.#index.prepare("SELECT name, at, live FROM alarms").all() as {
      name: string
      at: number
      live: number
    }[]
    const now = this.#now()
    for (const row of rows) {
      const alarm = this.#alarm(row.name)
      alarm.recorded ??= { at: row.at, live: row.live === 1 }
      if (alarm.at === null) {
        alarm.live = row.live === 1
        alarm.at = alarm.live ? Math.min(row.at, now) : row.at
        this.#arm(row.name, alarm)
      }
    }
  }

  /** Stop timers and close every database. Recorded alarms stay recorded. */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    clearInterval(this.#sweeper)
    for (const alarm of this.#alarms.values()) clearTimeout(alarm.timer)
    for (const sockets of this.#sockets.values()) {
      for (const { like } of sockets.values()) like.close(1001, "Server is shutting down")
    }
    const instances = await Promise.allSettled(this.#instances.values())
    for (const instance of instances) {
      if (instance.status !== "fulfilled") continue
      try {
        await instance.value.actor.close?.()
      } finally {
        await instance.value.database.close()
      }
    }
    this.#instances.clear()
    this.#index.close()
  }

  #load(name: string): Promise<Instance> {
    if (this.#closed) return Promise.reject(new Error("Actor namespace is closed"))
    let instance = this.#instances.get(name)
    if (instance === undefined) {
      const leaving = this.#leaving.get(name)
      if (leaving !== undefined) leaving.wanted = true
      instance =
        leaving === undefined ? this.#open(name) : leaving.done.then(() => this.#open(name))
      this.#instances.set(name, instance)
      instance.catch(() => this.#instances.delete(name))
    }
    return instance
  }

  async #open(name: string): Promise<Instance> {
    const file = this.#file(name)
    const evicted = this.#evictedRecord(name)
    if (evicted !== undefined) await this.#recall(name, file, evicted)
    // On a machine that was made again, an actor's file is in the copy and not on the disk.
    else await this.#options.replication?.restore(file)
    if (this.#closed) throw new Error("Actor namespace is closed")
    this.#used(name)
    const opened = await openNodeSqliteDatabase(file)
    const replication = this.#options.replication
    const database =
      replication === undefined
        ? opened
        : closingWithoutWaiting(
            telling(opened, this.#kinds, (kind) => replication.wrote(file, kind)),
          )
    await this.#replicated(file, "opened")
    const host: ActorHost = {
      name,
      sql: database,
      blobs: this.#options.blobs(name),
      now: () => this.#now(),
      setAlarm: async (at, options) => this.#setAlarm(name, at, options?.live === true),
      getAlarm: async () => this.#alarm(name).at,
      sockets: () =>
        [...(this.#sockets.get(name)?.values() ?? [])]
          .filter(({ like }) => like.readyState === SOCKET_OPEN)
          .map(({ socket }) => socket),
      destroy: async () => {
        const alarm = this.#alarms.get(name)
        if (alarm !== undefined) clearTimeout(alarm.timer)
        this.#alarms.delete(name)
        this.#indexStatement("DELETE FROM alarms WHERE name = ?", (statement) =>
          statement.run(name),
        )
        this.#indexWrote()
        for (const { like } of this.#sockets.get(name)?.values() ?? []) {
          like.close(1001, "This actor was deleted")
        }
        this.#sockets.delete(name)
        // The next request for this name opens a new, empty actor.
        this.#instances.delete(name)
        await database.close()
        await this.#replicated(file, "closed")
        for (const suffix of DATABASE_SUFFIXES) rmSync(`${file}${suffix}`, { force: true })
        for (const path of this.#options.replication?.sidecars(file) ?? [])
          rmSync(path, { recursive: true, force: true })
        this.#indexStatement("DELETE FROM used WHERE name = ?", (statement) => statement.run(name))
        const blobs = this.#options.blobs(name)
        for (const object of await blobs.list("")) await blobs.delete(object.key)
      },
      reset: async () => {
        const loading = this.#instances.get(name)
        const current = await loading?.catch(() => undefined)
        // Only the actor this host was made for: a later one of the same name is left alone.
        if (current?.database !== database) return
        if (this.#instances.get(name) === loading) this.#instances.delete(name)
        // The next request for this name opens the same file again.
        await database.close().catch(() => undefined)
        await this.#replicated(file, "closed")
      },
    }
    return { actor: this.#options.factory(host), database, busy: 0, usedAt: Date.now() }
  }

  /**
   * Bring back an actor that was evicted to the replica. It must come back: a failure is
   * `ActorUnavailable`, and nothing is made in its place, since an empty database opened under
   * its name would be a new, empty thread, and copied over its history.
   */
  async #recall(name: string, file: string, evicted: EvictedRecord): Promise<void> {
    const replication = this.#options.replication
    if (replication === undefined) {
      throw new ActorUnavailable(
        `${name} was moved to a replica (${evicted.replica}), and this server has none to restore it from`,
      )
    }
    const began = performance.now()
    try {
      await replication.recall(file, evicted)
    } catch (error) {
      const said = error instanceof Error ? error.message : String(error)
      throw new ActorUnavailable(
        `${name} could not be restored from its replica (${evicted.replica}): ${said}`,
        {
          cause: error,
        },
      )
    }
    this.#indexStatement("DELETE FROM evicted WHERE name = ?", (statement) => statement.run(name))
    this.#indexWrote()
    // In the copy before the actor writes anything: a copy of the index that still said
    // "evicted, as it was then" beside a copy of the file that has moved on would refuse to
    // open it on the machine made from them (`recall` takes only what was written down).
    await replication.flush(this.#indexFile).catch((error: unknown) => {
      this.#options.onError?.(error, name)
    })
    console.log(
      `[restore] ${JSON.stringify({ name, bytes: sizeOf(file), ms: Math.round(performance.now() - began) })}`,
    )
  }

  #alarm(name: string): Alarm {
    let alarm = this.#alarms.get(name)
    if (alarm === undefined) {
      alarm = {
        timer: undefined,
        at: null,
        live: false,
        recorded: undefined,
        firing: false,
        failures: 0,
      }
      this.#alarms.set(name, alarm)
    }
    return alarm
  }

  #setAlarm(name: string, at: number | null, live: boolean): void {
    const alarm = this.#alarm(name)
    const was = alarm.live
    alarm.at = at
    alarm.live = at !== null && live
    alarm.failures = 0
    clearTimeout(alarm.timer)
    alarm.timer = undefined
    if (at === null) {
      // While the handler runs its own row is still recorded; `#fire` removes it on success.
      if (!alarm.firing) this.#unrecord(name, alarm)
    } else {
      this.#record(name, alarm)
      this.#arm(name, alarm)
    }
    // Work began, or what was under way is over: what was stored with it is sent to the second
    // copy now, and not with the next minute's. While its handler runs, an alarm is not live
    // by its own word yet: `#fire` says when that is over.
    if (was !== alarm.live && !alarm.firing) this.#flush(name, alarm.live)
  }

  /**
   * Write an alarm to the index, where what the index holds would not do. A server that starts
   * again fires a live alarm at once, whenever it was due (`start`), so one that stays live is
   * not written again as its time moves, which it does every second of a reply. One that is
   * put off is written, and is in no hurry to reach the second copy: fired at the time the
   * copy has, its handler finds nothing due and sets it again.
   */
  #record(name: string, alarm: Alarm): void {
    if (alarm.at === null) return
    const recorded = alarm.recorded
    if (recorded !== undefined) {
      if (recorded.live && alarm.live) return
      if (recorded.at === alarm.at && recorded.live === alarm.live) return
    }
    this.#indexStatement(
      "INSERT INTO alarms (name, at, live) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at, live = excluded.live",
      (statement) => statement.run(name, alarm.at, alarm.live ? 1 : 0),
    )
    const later = recorded !== undefined && !recorded.live && !alarm.live && alarm.at >= recorded.at
    alarm.recorded = { at: alarm.at, live: alarm.live }
    this.#indexWrote(later ? "ephemeral" : undefined)
  }

  #unrecord(name: string, alarm: Alarm): void {
    this.#indexStatement("DELETE FROM alarms WHERE name = ?", (statement) => statement.run(name))
    alarm.recorded = undefined
    this.#indexWrote()
  }

  #arm(name: string, alarm: Alarm): void {
    if (this.#closed || alarm.at === null || this.#options.timers === false) return
    clearTimeout(alarm.timer)
    const delay = Math.min(Math.max(alarm.at - this.#now(), 0), MAX_TIMER_MS)
    alarm.timer = setTimeout(() => {
      alarm.timer = undefined
      if (alarm.at !== null && alarm.at > this.#now()) this.#arm(name, alarm)
      else void this.#fire(name, alarm)
    }, delay)
    // A pending alarm must not keep the process from exiting.
    alarm.timer.unref?.()
  }

  async #fire(name: string, alarm: Alarm): Promise<void> {
    if (this.#closed || alarm.firing) return
    const failures = alarm.failures
    const wasLive = alarm.live
    alarm.firing = true
    alarm.at = null
    try {
      await this.#use(name, (actor) => actor.alarm())
      alarm.failures = 0
      // Delivered. Unless the handler set a new alarm, nothing is left to record.
      if (alarm.at === null) this.#unrecord(name, alarm)
      // Whether work is under way is what the handler left: it began, or it is over.
      if (alarm.at === null) alarm.live = false
      if (alarm.live !== wasLive) this.#flush(name, alarm.live)
    } catch (error) {
      this.#options.onError?.(error, name)
      // Retry unless the handler armed a new alarm before it failed.
      if (alarm.at === null && !this.#closed) {
        alarm.failures = failures + 1
        const backoff = Math.min(RETRY_BASE_MS * 2 ** failures, RETRY_MAX_MS)
        alarm.at = this.#now() + backoff
        this.#record(name, alarm)
      }
    } finally {
      alarm.firing = false
      if (alarm.at !== null && alarm.timer === undefined) this.#arm(name, alarm)
    }
  }
}

/**
 * A database that a replication is reading, as its actor and this namespace are given it: the
 * same database, but closing it does not wait.
 *
 * Closing checkpoints the write-ahead log, and a checkpoint waits for every other reader of the
 * file to be done. A replication reads the file for as long as it watches it, which is until
 * after it is closed (what an actor writes as it closes has to be copied too), so that wait was
 * always the whole busy timeout: five seconds a file, with nothing else running in the process
 * meanwhile, on every unload and every stop. The checkpoint is the replication's to make. Only
 * the close is given no time to wait; everything before it waits as it always did.
 */
function closingWithoutWaiting(database: NodeSqliteDatabase): NodeSqliteDatabase {
  return new Proxy(database, {
    get(target, property) {
      if (property === "close") {
        return async () => {
          // Refused where the database is closed already, which is nothing to say.
          await target.exec("PRAGMA busy_timeout = 0").catch(() => undefined)
          await target.close()
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

/** Statements that change nothing: what is not one of these is taken to write. */
const READS = /^\s*(?:SELECT|PRAGMA|EXPLAIN|BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i
/** Statements SQLite counts the rows of: one that changed none wrote nothing. */
const COUNTED = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i

/**
 * A database as its actor is given it: the same, and `wrote` is told of each statement that
 * wrote, with what `kinds` says of it, so that the replication knows what it owes the second
 * copy and how soon. A statement that inserts, updates or deletes and changed no row is not one
 * that wrote; anything else that is not a read is taken to have, and a replication that finds
 * the file as it was sends nothing.
 */
function telling<T extends SqliteExecutor>(
  target: T,
  kinds: (sql: string) => WriteKind | undefined,
  wrote: (kind: WriteKind | undefined) => void,
): T {
  const counted = async (sql: string, params: SqliteValue[]) => {
    const changes = await target.runCounted(sql, ...params)
    if (changes > 0 || !COUNTED.test(sql)) wrote(kinds(sql))
    return changes
  }
  const read = <R>(sql: string, result: R): R => {
    if (!READS.test(sql)) wrote(kinds(sql))
    return result
  }
  const told: SqliteExecutor & { transaction?: unknown } = {
    exec: async (sql) => read(sql, await target.exec(sql)),
    run: async (sql, ...params) => void (await counted(sql, params)),
    runCounted: (sql, ...params) => counted(sql, params),
    get: async <R extends object>(sql: string, ...params: SqliteValue[]) =>
      read(sql, await target.get<R>(sql, ...params)),
    all: async <R extends object>(sql: string, ...params: SqliteValue[]) =>
      read(sql, await target.all<R>(sql, ...params)),
  }
  if ("transaction" in target) {
    const database = target as unknown as SqliteDatabase
    told.transaction = <R>(callback: (transaction: SqliteExecutor) => Promise<R>) =>
      database.transaction((transaction) => callback(telling(transaction, kinds, wrote)))
  }
  return new Proxy(target, {
    get(target, property) {
      if (Object.hasOwn(told, property)) return Reflect.get(told, property)
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

function bindNode(value: SqlValue): null | number | string | Uint8Array {
  return value
}

/** How many prepared statements a database keeps: the app's queries are fixed strings, so few. */
const STATEMENT_CACHE_SIZE = 128

/**
 * Prepare SQL through a cache of the most recently used statements, keyed by the SQL's text, and
 * hand the statement to `use`.
 *
 * Preparing is most of the cost of a short query, and the same few are run all the time. Sharing
 * one statement between uses is safe here: `run`, `get` and `all` are synchronous and reset the
 * statement and clear its bindings each time, so no use overlaps another, none sees another's
 * parameters, and none leaves a read open. Iterators, which would hold a statement across uses,
 * are never handed out. Closing the database finalizes its statements: a closed database is
 * prepared on directly (and says it is closed, as before), and a statement finalized by a close
 * and reopen is dropped with the rest and prepared again; a finalized statement runs nothing.
 */
function statementCache(
  database: DatabaseSync,
  size = STATEMENT_CACHE_SIZE,
): <T>(sql: string, use: (statement: StatementSync) => T) => T {
  const statements = new Map<string, StatementSync>()
  const prepare = (sql: string) => {
    const statement = database.prepare(sql)
    statements.set(sql, statement)
    if (statements.size > size) statements.delete(statements.keys().next().value!)
    return statement
  }
  return (sql, use) => {
    if (!database.isOpen) {
      statements.clear()
      return use(database.prepare(sql))
    }
    const cached = statements.get(sql)
    if (cached === undefined) return use(prepare(sql))
    // Most recently used last, so the first key is the one to let go.
    statements.delete(sql)
    statements.set(sql, cached)
    try {
      return use(cached)
    } catch (error) {
      if (!isFinalized(error)) throw error
      statements.clear()
      return use(prepare(sql))
    }
  }
}

function isFinalized(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === "ERR_INVALID_STATE" &&
    error.message.includes("finalized")
  )
}

/**
 * `AppDatabase` over one SQLite file, using Node's built-in `node:sqlite`. `wrote` is told the
 * text of each statement that wrote (one that changed no row did not), for a replication to
 * know what it owes its copy.
 */
export function nodeAppDatabase(
  database: DatabaseSync,
  wrote?: (sql: string) => void,
): AppDatabase {
  const statement = statementCache(database)
  const run = (sql: string, params: readonly SqlValue[]) => {
    const { changes } = statement(sql, (prepared) => prepared.run(...params.map(bindNode)))
    if (wrote !== undefined && (Number(changes) > 0 || !COUNTED.test(sql))) wrote(sql)
  }
  const read = <R>(sql: string, result: R): R => {
    if (wrote !== undefined && !READS.test(sql)) wrote(sql)
    return result
  }
  return {
    run: async (sql, ...params) => run(sql, params),
    get: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      read(
        sql,
        statement(sql, (prepared) => prepared.get(...params.map(bindNode))),
      ) as T | undefined,
    all: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      read(
        sql,
        statement(sql, (prepared) => prepared.all(...params.map(bindNode))),
      ) as T[],
    batch: async (statements) => {
      if (statements.length === 0) return
      database.exec("BEGIN IMMEDIATE")
      try {
        for (const { sql, params } of statements) run(sql, params ?? [])
        database.exec("COMMIT")
      } catch (error) {
        database.exec("ROLLBACK")
        throw error
      }
    },
  }
}

/**
 * Open (or create) the app database file with the same durability settings as actor databases.
 * `wrote`: see `nodeAppDatabase`.
 */
export function openNodeAppDatabase(
  file: string,
  wrote?: (sql: string) => void,
): { database: DatabaseSync; app: AppDatabase } {
  const database = new DatabaseSync(file, { timeout: 5_000 })
  database.exec("PRAGMA journal_mode = WAL")
  database.exec("PRAGMA synchronous = NORMAL")
  database.exec("PRAGMA foreign_keys = ON")
  return { database, app: nodeAppDatabase(database, wrote) }
}

export function fileBlobs(directory: string): BlobStore {
  return new FileBlobStore(directory)
}
