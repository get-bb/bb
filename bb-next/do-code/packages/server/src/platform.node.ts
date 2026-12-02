import { AsyncLocalStorage } from "node:async_hooks"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { PluginDefinition } from "@do-code/plugin"
import { createComputerLinkActor } from "@do-code/computers"
import { PING_FRAME, PONG_FRAME } from "@do-code/protocol"
import {
  fileBlobs,
  S3BlobStore,
  s3FromUrl,
  litestream,
  NodeActorNamespace,
  openNodeAppDatabase,
  type Replication,
  type SocketLike,
  type WriteKind,
} from "@do-code/runtime/node"
import { migrateAppDatabase } from "./app/schema.ts"
import { readConfig } from "./config.ts"
import { createDeployment, type Deployment } from "./deployment.ts"
import { Drain, type DrainReport } from "./drain.ts"
import {
  type EvictReport,
  evictionSettings,
  sweepCold,
  THREAD_STATE_SQL,
  type ThreadStateRow,
  threadStates,
} from "./eviction.ts"
import { inlineOffload, offloadProviders, type RequestContext } from "./model-offload.ts"
import { createDeploymentModels, type DeploymentModels } from "./models.ts"
import { tellJobsEnded } from "./rpc.ts"
import type { DaemonBundle, Platform, SessionUser } from "./platform.ts"

export type NodeDeploymentOptions = {
  /** Where everything is kept: one SQLite file for accounts, and one per thread and workspace. */
  readonly dataDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  /** The plugins compiled into the deployment. */
  readonly plugins: readonly PluginDefinition[]
  readonly authenticate?: (request: Request) => Promise<SessionUser | undefined>
  readonly models?: DeploymentModels
  /**
   * For tests: threads' requests to a model made off their actors, in this process, as a
   * Workflow makes them on Cloudflare (`model-offload.ts`). Also on with
   * `DOCODE_MODEL_OFFLOAD=inline`. `seen` is told of each request so made.
   */
  readonly offloadModels?: {
    readonly providers?: () => readonly import("@earendil-works/pi-ai/models").Provider[]
    readonly seen?: (job: string) => void
    /** Runs each request's making, so a test can tell what it does from what the thread does. */
    readonly run?: (make: () => Promise<void>) => Promise<void>
    /** Which requests the thread makes itself, as on Cloudflare (`startsReply`). Default: none. */
    readonly makesHere?: (context: RequestContext) => boolean
  }
  readonly onReport?: (error: unknown) => void
  /** What a page under its link is served as: see `Platform.decoratePage`. */
  readonly decoratePage?: (html: string) => string
  /** The daemon to hand out at `/daemon.js`, where one was built. */
  readonly daemon?: () => Promise<DaemonBundle | undefined>
  /**
   * Unload a thread or a workspace that has had nothing to do for this long, as Cloudflare
   * does. Default: `DOCODE_IDLE_MS` from the environment, else ten minutes.
   */
  readonly idleMs?: number
  /**
   * For tests: what a thread's actor is given as its host, made from the one the runtime made,
   * so that a test can see the wake-ups a thread sets and make its store fail.
   */
  readonly threadHost?: (
    host: import("@do-code/runtime").ActorHost,
  ) => import("@do-code/runtime").ActorHost
}

const DEFAULT_IDLE_MS = 10 * 60_000
const HOUR_MS = 60 * 60_000

/**
 * What a replication is told of a statement that wrote (`Replication.wrote`), where it is not
 * the usual: a write is in the second copy within a minute.
 *
 * - Who has a socket open on a thread or a workspace, and who has a stream of a thread's
 *   events, is written every time a page connects, and a page in the background connects again
 *   every minute. It is of no use to a server made again from the copy, where every socket is
 *   new: it goes with whatever is sent next (`"ephemeral"`).
 * - A task is a tool call (or a request to a model) that began: `bash` stores its command's job
 *   with it before the command runs, so that a call cut by a restart finds its job and runs
 *   nothing twice. A copy that did not have the task would have it run again on the machine
 *   made from it: it is sent sooner (`"soon"`).
 */
const EPHEMERAL =
  /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:docode_thread_sockets|docode_here|docode_thread_streams)\b/i
const TASK_BEGAN = /^\s*INSERT\s+INTO\s+tasks\b/i
export function writeKind(sql: string): WriteKind | undefined {
  if (EPHEMERAL.test(sql)) return "ephemeral"
  if (TASK_BEGAN.test(sql)) return "soon"
  return undefined
}

/** A request that may have stored something of a person's: anything that is not a reading. */
const READING = new Set(["GET", "HEAD", "OPTIONS"])

/** A setting in seconds or minutes from the environment, or undefined where it says nothing. */
const amount = (said: string | undefined): number | undefined => {
  const value = Number(said)
  return said !== undefined && said.trim() !== "" && Number.isFinite(value) && value >= 0
    ? value
    : undefined
}

export type NodeDeployment = Deployment & {
  /** Attach an accepted WebSocket to a workspace's actor. Only a long-lived process holds sockets. */
  connectWorkspace(workspaceId: string, socket: SocketLike, request: Request): Promise<void>
  /** Attach an accepted WebSocket that follows a thread to its actor, after `admitToThread`. */
  connectThread(threadId: string, socket: SocketLike, request: Request): Promise<void>
  /** Attach a daemon's accepted WebSocket to its computer's link, after `admitDaemon`. */
  connectComputer(computerId: string, socket: SocketLike, request: Request): Promise<void>
  /**
   * Unload every thread and workspace that is not in the middle of something, as a runtime may
   * at any moment. What they were doing carries on from their databases at their next use.
   */
  evict(): Promise<void>
  /**
   * Hold every request to a model and tool call that starts from now on, and wait up to
   * `withinMs` for those under way to end (`drain.ts`). Then `close()`: what was held is made
   * when the thread runs again, and what was still under way is cut.
   */
  drain(withinMs: number): Promise<DrainReport>
  /**
   * Sweep the threads' databases now: those that are cold (settled, or idle for a week) leave
   * the disk for the replica (`eviction.ts`). Undefined where eviction is off (no replica, or
   * `DOCODE_EVICT=off`). A sweep asked for while one runs is that one.
   */
  evictCold(options?: { dryRun?: boolean }): Promise<EvictReport | undefined>
  /** Unload one thread as `evict` does. False when it was in the middle of something, or not loaded. */
  evictThread(threadId: string): Promise<boolean>
  /**
   * Wake one thread now, as its alarm would. For a rehearsal, where no thread is woken by the
   * clock: it is how one thread's unfinished run is seen to be taken up again.
   */
  wakeThread(threadId: string): Promise<void>
  /**
   * Stop timers, let go of what the plugins hold (the daemons of sandboxes that are processes
   * of this one are ended) and close every database. Unfinished work stays pending for the
   * next start.
   */
  close(): Promise<void>
}

/** A self-hosted install should start without setup: mint the session secret once and keep it. */
function authSecret(directory: string): string {
  const file = join(directory, "auth-secret")
  if (existsSync(file)) return readFileSync(file, "utf8").trim()
  const secret = randomBytes(32).toString("base64url")
  writeFileSync(file, secret, { mode: 0o600 })
  return secret
}

/**
 * How often what is written is sent to the second copy (`replication.ts`), where the
 * environment says: `DOCODE_REPLICA_SYNC_S` (60), `DOCODE_REPLICA_TOOL_SYNC_S` for a tool call
 * that began (10; as large as the first for no sooner), and `DOCODE_REPLICA_COMPACT_MINUTES`,
 * which is the first of `levels` in Litestream's configuration (60).
 */
function replicationSettings(env: Readonly<Record<string, string | undefined>>) {
  const sync = amount(env.DOCODE_REPLICA_SYNC_S)
  const soon = amount(env.DOCODE_REPLICA_TOOL_SYNC_S)
  const compact = amount(env.DOCODE_REPLICA_COMPACT_MINUTES)
  return {
    ...(sync === undefined ? {} : { syncMs: Math.max(sync, 1) * 1_000 }),
    ...(soon === undefined ? {} : { soonMs: Math.max(soon, 1) * 1_000 }),
    ...(compact === undefined ? {} : { compactEveryMs: compact * 60_000 }),
  }
}

/**
 * The deployment on Node: actors are objects in this process with a SQLite file each, the app
 * database is one more file, and alarms are timers that survive a restart.
 */
export function createNodeDeployment(options: NodeDeploymentOptions): NodeDeployment {
  const directory = resolve(options.dataDir)
  mkdirSync(directory, { recursive: true })
  const fromEnv = readConfig(options.env)
  const config = { ...fromEnv, authSecret: fromEnv.authSecret ?? authSecret(directory) }
  const report = options.onReport ?? ((error: unknown) => console.error(error))
  // A second copy of every database, kept by a Litestream that runs beside the server
  // (`DOCODE_LITESTREAM_SOCKET`, `DOCODE_REPLICA_URL`): see `replication.ts` in the runtime.
  const socket = options.env.DOCODE_LITESTREAM_SOCKET
  const replica = options.env.DOCODE_REPLICA_URL
  const copying: Replication | undefined =
    socket && replica
      ? litestream({
          dataDir: directory,
          socket,
          replica,
          ...(options.env.DOCODE_LITESTREAM_BIN ? { bin: options.env.DOCODE_LITESTREAM_BIN } : {}),
          ...replicationSettings(options.env),
          onError: report,
        })
      : undefined
  // What a person sent cannot be made again: the files a request that is not a reading wrote
  // (their message, their setting, their answer) are sent to the second copy as it is answered,
  // and not with the next minute's. Which files those are is kept with the request: whatever
  // is written in the course of it, by whichever actor, says so here.
  const asked = new AsyncLocalStorage<Set<string>>()
  const replication: Replication | undefined =
    copying === undefined
      ? undefined
      : {
          ...copying,
          wrote(file, kind) {
            if (kind !== "ephemeral") asked.getStore()?.add(file)
            copying.wrote(file, kind)
          },
        }
  // Where files go: a bucket (`DOCODE_BLOBS_URL`, with the same keys in it as the Cloudflare
  // deployment's R2 bucket has, so the two can share one), else the data directory.
  const bucket = options.env.DOCODE_BLOBS_URL
    ? s3FromUrl(options.env.DOCODE_BLOBS_URL, {
        accessKeyId:
          options.env.DOCODE_BLOBS_ACCESS_KEY_ID ?? options.env.LITESTREAM_ACCESS_KEY_ID ?? "",
        secretAccessKey:
          options.env.DOCODE_BLOBS_SECRET_ACCESS_KEY ??
          options.env.LITESTREAM_SECRET_ACCESS_KEY ??
          "",
      })
    : undefined
  const blobsOf = (kind: string, name?: string) =>
    bucket === undefined
      ? fileBlobs(
          name === undefined
            ? join(directory, "blobs", kind)
            : join(directory, "blobs", kind, encodeURIComponent(name)),
        )
      : new S3BlobStore(
          bucket.options,
          `${bucket.prefix}${kind}/${name === undefined ? "" : `${encodeURIComponent(name)}/`}`,
        )
  // A copy of a deployment's data that must not act by itself: nothing is woken by the clock.
  const timers = (options.env.DOCODE_REHEARSAL ?? "") === "" ? {} : { timers: false }
  const appFile = join(directory, "app.sqlite")
  // A machine that was made again starts with no data: the app's database comes back first.
  if (replication?.restoreNow(appFile)) console.log(`Restored ${appFile} from its replica.`)
  const { database, app } = openNodeAppDatabase(
    appFile,
    replication === undefined ? undefined : (sql) => replication.wrote(appFile, writeKind(sql)),
  )
  void replication?.opened(appFile).catch(report)
  const fromEnv_ = Number(options.env.DOCODE_IDLE_MS)
  const idleMs =
    options.idleMs ?? (Number.isFinite(fromEnv_) && fromEnv_ > 0 ? fromEnv_ : DEFAULT_IDLE_MS)
  const reconnectMs = Number(options.env.DOCODE_LINK_RECONNECT_MS) || 0
  // The actors' factories need the deployment, which needs their namespaces: it is set below.
  let deployment: Deployment | undefined
  const threads = new NodeActorNamespace({
    directory: join(directory, "threads"),
    blobs: (name) => blobsOf("threads", name),
    ...timers,
    factory: (host) => deployment!.threadActor(options.threadHost?.(host) ?? host),
    idleMs,
    ...(replication === undefined ? {} : { replication, writes: writeKind }),
    onError: (error, name) => report(new Error(`[thread ${name}] alarm failed`, { cause: error })),
  })
  const workspaces = new NodeActorNamespace({
    directory: join(directory, "workspaces"),
    blobs: (name) => blobsOf("workspaces", name),
    ...timers,
    factory: (host) => deployment!.workspaceActor(host),
    idleMs,
    ...(replication === undefined ? {} : { replication, writes: writeKind }),
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
    onError: (error, name) =>
      report(new Error(`[workspace ${name}] alarm failed`, { cause: error })),
  })
  // A link keeps almost nothing: whether its computer was removed, and what its daemon said of
  // itself. It is never unloaded for being idle, because the daemon's socket lives in it.
  const computers = new NodeActorNamespace({
    directory: join(directory, "computers"),
    blobs: (name) => blobsOf("computers", name),
    ...timers,
    factory: (host) =>
      createComputerLinkActor(host, {
        daemonVersion: async () => (await options.daemon?.())?.version,
        onJobEnded: (scope, jobs) => tellJobsEnded(threads, scope, jobs),
        // For tests: how long a request about a job waits for a dropped connection to return.
        ...(reconnectMs > 0 ? { reconnectMs } : {}),
      }),
    ...(replication === undefined ? {} : { replication, writes: writeKind }),
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
    onError: (error, name) =>
      report(new Error(`[computer ${name}] alarm failed`, { cause: error })),
  })
  const models = options.models ?? createDeploymentModels(config)
  const drain = new Drain()
  const platform: Platform = {
    target: "node",
    config,
    // With the secret this deployment made for itself, where none was given: what a plugin
    // seals under the deployment's secret has to open again after a restart.
    env: { ...options.env, DOCODE_AUTH_SECRET: config.authSecret },
    db: app,
    authDatabase: database,
    threads,
    workspaces,
    computers,
    uploads: blobsOf("uploads"),
    ...(options.daemon === undefined ? {} : { daemon: options.daemon }),
    models,
    // For tests: requests to a model made off the thread's actor, as on Cloudflare.
    ...(options.offloadModels !== undefined || options.env.DOCODE_MODEL_OFFLOAD === "inline"
      ? {
          modelOffload: inlineOffload({
            threads: () => threads,
            providers: offloadProviders(models, options.offloadModels?.providers?.() ?? []),
            ...(options.offloadModels?.seen === undefined
              ? {}
              : { seen: options.offloadModels.seen }),
            ...(options.offloadModels?.run === undefined ? {} : { run: options.offloadModels.run }),
            ...(options.offloadModels?.makesHere === undefined
              ? {}
              : { makesHere: options.offloadModels.makesHere }),
            ...(Number(options.env.DOCODE_MODEL_IDLE_MS) > 0
              ? { idleMs: Number(options.env.DOCODE_MODEL_IDLE_MS) }
              : {}),
            onReport: report,
          }),
        }
      : {}),
    plugins: options.plugins,
    drain,
    ...(options.authenticate === undefined ? {} : { authenticate: options.authenticate }),
    ...(options.decoratePage === undefined ? {} : { decoratePage: options.decoratePage }),
    onReport: report,
  }
  deployment = createDeployment(platform)
  // Wake threads whose work was interrupted by the last shutdown, once the app's tables are what
  // this build expects: a thread woken before that reads them as the last build left them (a
  // deploy that added a column had its first woken thread fail on it).
  const woken = migrateAppDatabase(app)
    .catch(report)
    .then(() => {
      threads.start()
      workspaces.start()
      computers.start()
    })
  // What the second copy was sent, and what it is owed, every hour: a file owed for much longer
  // than a minute (an hour, where nothing but a socket's row was written) is one that is not
  // being sent.
  const tallying =
    replication === undefined
      ? undefined
      : setInterval(() => console.log(`[replica] ${JSON.stringify(replication.tally())}`), HOUR_MS)
  tallying?.unref?.()
  // Cold threads leave the disk for the replica, every hour; only where there is a replica, and
  // not in a rehearsal, which must not act by itself.
  const eviction = options.env.DOCODE_REHEARSAL
    ? undefined
    : evictionSettings(options.env, replication !== undefined)
  let sweeping: Promise<EvictReport> | undefined
  const evictCold = async (dryRun: boolean): Promise<EvictReport | undefined> => {
    if (eviction === undefined) return undefined
    if (sweeping !== undefined) return sweeping
    const sweep = (async () => {
      const rows = await app.all<ThreadStateRow>(THREAD_STATE_SQL)
      const report = await sweepCold({
        threads,
        states: threadStates(rows),
        settings: eviction,
        now: () => Date.now(),
        dryRun,
        log: (line) => console.log(line),
      })
      console.log(`[evict] ${JSON.stringify(report)}`)
      return report
    })()
    if (!dryRun) {
      sweeping = sweep
      void sweep.finally(() => (sweeping = undefined)).catch(() => undefined)
    }
    return sweep
  }
  let evictTimer: ReturnType<typeof setTimeout> | undefined
  const sweepLater = (after: number) => {
    if (eviction === undefined) return
    evictTimer = setTimeout(() => {
      void evictCold(false)
        .catch(report)
        .finally(() => {
          if (evictTimer !== undefined) sweepLater(eviction.everyMs)
        })
    }, after)
    evictTimer.unref?.()
  }
  // The first a few minutes after the start: what the last server left registered with
  // Litestream has been let go by then, and a deploy that is rolled back has been.
  if (eviction !== undefined) {
    console.log(`[evict] on: ${JSON.stringify(eviction)}`)
    sweepLater(Math.min(eviction.everyMs, 5 * 60_000))
  }
  const gateway = deployment
  const fetch =
    replication === undefined
      ? gateway.fetch
      : (request: Request) => {
          if (READING.has(request.method)) return gateway.fetch(request)
          const wrote = new Set<string>()
          return asked.run(wrote, async () => {
            const response = await gateway.fetch(request)
            for (const file of wrote) replication.flush(file).catch(report)
            return response
          })
        }
  return {
    ...deployment,
    fetch,
    connectWorkspace: (workspaceId, socket, request) =>
      workspaces.connect(workspaceId, socket, request),
    connectThread: async (threadId, socket, request) => {
      await threads.connect(threadId, socket, request)
      if (!(await deployment.stillAdmitted(threadId, request))) socket.close(4403, "Unauthorized")
    },
    connectComputer: (computerId, socket, request) =>
      computers.connect(computerId, socket, request),
    async evict() {
      await threads.evict()
      await workspaces.evict()
    },
    evictThread: (threadId) => threads.evict(threadId),
    evictCold: (options) => evictCold(options?.dryRun === true),
    // A server asked to stop sends what it has before it waits for what is under way, and what
    // that left once it is over: `close` sends the rest.
    async drain(withinMs) {
      replication?.flush().catch(report)
      const drained = await drain.drain(withinMs)
      replication?.flush().catch(report)
      return drained
    },
    wakeThread: (threadId) => threads.wake(threadId),
    async close() {
      await woken
      clearTimeout(evictTimer)
      evictTimer = undefined
      await threads.close()
      await workspaces.close()
      await computers.close()
      // After the actors, which may still call into it, and before its database goes.
      await deployment.dispose().catch(report)
      database.close()
      // What was written last is sent now, with every database closed. What is not sent in
      // time is on the disk, and the server that starts next sends it.
      clearInterval(tallying)
      await replication?.stop()
      if (replication !== undefined)
        console.log(`[replica] ${JSON.stringify({ stopped: true, ...replication.tally() })}`)
    },
  }
}
