import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PluginDefinition } from "@do-code/plugin";
import { createComputerLinkActor } from "@do-code/computers";
import { PING_FRAME, PONG_FRAME } from "@do-code/protocol";
import {
  fileBlobs,
  NodeActorNamespace,
  openNodeAppDatabase,
  type SocketLike,
} from "@do-code/runtime/node";
import { migrateAppDatabase } from "./app/schema.ts";
import { readConfig } from "./config.ts";
import { createDeployment, type Deployment } from "./deployment.ts";
import { Drain, type DrainReport } from "./drain.ts";
import { createDeploymentModels, type DeploymentModels } from "./models.ts";
import { tellJobsEnded } from "./rpc.ts";
import type { DaemonBundle, Platform, SessionUser } from "./platform.ts";

export type NodeDeploymentOptions = {
  /** Where everything is kept: one SQLite file for accounts, and one per thread and workspace. */
  readonly dataDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The plugins compiled into the deployment. */
  readonly plugins: readonly PluginDefinition[];
  readonly authenticate?: (request: Request) => Promise<SessionUser | undefined>;
  readonly models?: DeploymentModels;
  readonly onReport?: (error: unknown) => void;
  /** What a page under its link is served as: see `Platform.decoratePage`. */
  readonly decoratePage?: (html: string) => string;
  /** The daemon to hand out at `/daemon.js`, where one was built. */
  readonly daemon?: () => Promise<DaemonBundle | undefined>;
  /**
   * Unload a thread or a workspace that has had nothing to do for this long. Default: `DOCODE_IDLE_MS` from the environment, else ten minutes.
   */
  readonly idleMs?: number;
  /**
   * For tests: what a thread's actor is given as its host, made from the one the runtime made,
   * so that a test can see the wake-ups a thread sets and make its store fail.
   */
  readonly threadHost?: (
    host: import("@do-code/runtime").ActorHost,
  ) => import("@do-code/runtime").ActorHost;
};

const DEFAULT_IDLE_MS = 10 * 60_000;

export type NodeDeployment = Deployment & {
  /** Attach an accepted WebSocket to a workspace's actor. Only a long-lived process holds sockets. */
  connectWorkspace(workspaceId: string, socket: SocketLike, request: Request): Promise<void>;
  /** Attach an accepted WebSocket that follows a thread to its actor, after `admitToThread`. */
  connectThread(threadId: string, socket: SocketLike, request: Request): Promise<void>;
  /** Attach a daemon's accepted WebSocket to its computer's link, after `admitDaemon`. */
  connectComputer(computerId: string, socket: SocketLike, request: Request): Promise<void>;
  /**
   * Unload every thread and workspace that is not in the middle of something, as a runtime may
   * at any moment. What they were doing carries on from their databases at their next use.
   */
  evict(): Promise<void>;
  /**
   * Hold every request to a model and tool call that starts from now on, and wait up to
   * `withinMs` for those under way to end (`drain.ts`). Then `close()`: what was held is made
   * when the thread runs again, and what was still under way is cut.
   */
  drain(withinMs: number): Promise<DrainReport>;
  /** Unload one thread as `evict` does. False when it was in the middle of something, or not loaded. */
  evictThread(threadId: string): Promise<boolean>;
  /** For tests: wake one thread now, as its alarm would. */
  wakeThread(threadId: string): Promise<void>;
  /**
   * Stop timers, let go of what the plugins hold (the daemons of sandboxes that are processes
   * of this one are ended) and close every database. Unfinished work stays pending for the
   * next start.
   */
  close(): Promise<void>;
};

/** A self-hosted install should start without setup: mint the session secret once and keep it. */
function authSecret(directory: string): string {
  const file = join(directory, "auth-secret");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

/**
 * The deployment on Node: actors are objects in this process with a SQLite file each, the app
 * database is one more file, and alarms are timers that survive a restart.
 */
export function createNodeDeployment(options: NodeDeploymentOptions): NodeDeployment {
  const directory = resolve(options.dataDir);
  mkdirSync(directory, { recursive: true });
  const fromEnv = readConfig(options.env);
  const config = { ...fromEnv, authSecret: fromEnv.authSecret ?? authSecret(directory) };
  const report = options.onReport ?? ((error: unknown) => console.error(error));
  // Files (uploads, attachments) are kept under the data directory.
  const blobsOf = (kind: string, name?: string) =>
    fileBlobs(
      name === undefined
        ? join(directory, "blobs", kind)
        : join(directory, "blobs", kind, encodeURIComponent(name)),
    );
  const { database, app } = openNodeAppDatabase(join(directory, "app.sqlite"));
  const fromEnv_ = Number(options.env.DOCODE_IDLE_MS);
  const idleMs =
    options.idleMs ?? (Number.isFinite(fromEnv_) && fromEnv_ > 0 ? fromEnv_ : DEFAULT_IDLE_MS);
  const reconnectMs = Number(options.env.DOCODE_LINK_RECONNECT_MS) || 0;
  // The actors' factories need the deployment, which needs their namespaces: it is set below.
  let deployment: Deployment | undefined;
  const threads = new NodeActorNamespace({
    directory: join(directory, "threads"),
    blobs: (name) => blobsOf("threads", name),
    factory: (host) => deployment!.threadActor(options.threadHost?.(host) ?? host),
    idleMs,
    onError: (error, name) => report(new Error(`[thread ${name}] alarm failed`, { cause: error })),
  });
  const workspaces = new NodeActorNamespace({
    directory: join(directory, "workspaces"),
    blobs: (name) => blobsOf("workspaces", name),
    factory: (host) => deployment!.workspaceActor(host),
    idleMs,
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
    onError: (error, name) =>
      report(new Error(`[workspace ${name}] alarm failed`, { cause: error })),
  });
  // A link keeps almost nothing: whether its computer was removed, and what its daemon said of
  // itself. It is never unloaded for being idle, because the daemon's socket lives in it.
  const computers = new NodeActorNamespace({
    directory: join(directory, "computers"),
    blobs: (name) => blobsOf("computers", name),
    factory: (host) =>
      createComputerLinkActor(host, {
        daemonVersion: async () => (await options.daemon?.())?.version,
        onJobEnded: (scope, jobs) => tellJobsEnded(threads, scope, jobs),
        // For tests: how long a request about a job waits for a dropped connection to return.
        ...(reconnectMs > 0 ? { reconnectMs } : {}),
      }),
    socketAutoResponse: { request: PING_FRAME, response: PONG_FRAME },
    onError: (error, name) =>
      report(new Error(`[computer ${name}] alarm failed`, { cause: error })),
  });
  const models = options.models ?? createDeploymentModels(config);
  const drain = new Drain();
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
    plugins: options.plugins,
    drain,
    ...(options.authenticate === undefined ? {} : { authenticate: options.authenticate }),
    ...(options.decoratePage === undefined ? {} : { decoratePage: options.decoratePage }),
    onReport: report,
  };
  deployment = createDeployment(platform);
  // Wake threads whose work was interrupted by the last shutdown, once the app's tables are what
  // this build expects: a thread woken before that reads them as the last build left them (a
  // deploy that added a column had its first woken thread fail on it).
  const woken = migrateAppDatabase(app)
    .catch(report)
    .then(() => {
      threads.start();
      workspaces.start();
      computers.start();
    });
  return {
    ...deployment,
    connectWorkspace: (workspaceId, socket, request) =>
      workspaces.connect(workspaceId, socket, request),
    connectThread: async (threadId, socket, request) => {
      await threads.connect(threadId, socket, request);
      if (!(await deployment.stillAdmitted(threadId, request))) socket.close(4403, "Unauthorized");
    },
    connectComputer: (computerId, socket, request) =>
      computers.connect(computerId, socket, request),
    async evict() {
      await threads.evict();
      await workspaces.evict();
    },
    evictThread: (threadId) => threads.evict(threadId),
    drain: (withinMs) => drain.drain(withinMs),
    wakeThread: (threadId) => threads.wake(threadId),
    async close() {
      await woken;
      await threads.close();
      await workspaces.close();
      await computers.close();
      // After the actors, which may still call into it, and before its database goes.
      await deployment.dispose().catch(report);
      database.close();
    },
  };
}
