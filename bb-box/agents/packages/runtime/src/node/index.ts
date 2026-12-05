import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  type NodeSqliteDatabase,
  openNodeSqliteDatabase,
} from "@earendil-works/pi-durable/storage/sqlite/node";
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
  SqlValue,
} from "../index.ts";
import { FileBlobStore } from "./blobs.ts";
import {
  actorFileName,
  DATABASE_SUFFIXES,
  INDEX_FILE,
  INDEX_TABLES,
} from "./files.ts";

export { FileBlobStore } from "./blobs.ts";
export { actorFileName, actorNameOf } from "./files.ts";

/** Longest delay `setTimeout` takes; a later alarm is re-armed when this one fires. */
const MAX_TIMER_MS = 2_147_483_647;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;

export type NodeActorNamespaceOptions = {
  /** Directory holding one SQLite file per actor, and the alarm index. */
  readonly directory: string;
  readonly factory: ActorFactory;
  /** Blob storage for the actor named `name`. */
  readonly blobs: (name: string) => BlobStore;
  readonly now?: () => number;
  /** Receives alarm failures; an alarm that fails is retried with backoff. */
  readonly onError?: (error: unknown, name: string) => void;
  /** Answered here without calling the actor, so that keep-alive pings do not load it. */
  readonly socketAutoResponse?: SocketAutoResponse;
  /**
   * Unload an actor that has had nothing to do for this long: no request in flight, no response
   * still being read, no alarm running. Its sockets stay connected, its alarm stays armed and
   * its next use loads it again from its database. Without this an
   * actor stays in memory until the process ends, which hides what only being unloaded shows.
   * Default: never.
   */
  readonly idleMs?: number;
};

/** The part of a `ws` WebSocket the namespace uses, so this package does not depend on `ws`. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(
    event: "message",
    listener: (data: unknown, isBinary: boolean) => void,
  ): unknown;
  on(
    event: "close",
    listener: (code: number, reason: unknown) => void,
  ): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
}

const SOCKET_OPEN = 1;

type Instance = {
  readonly actor: Actor;
  readonly database: NodeSqliteDatabase;
  /** Requests, alarms and socket calls in flight, and responses whose body is still being read. */
  busy: number;
  /** When it last had something to do. */
  usedAt: number;
};

type Alarm = {
  timer: ReturnType<typeof setTimeout> | undefined;
  /** The pending wake-up. Null while its handler runs, unless the handler set a new one. */
  at: number | null;
  /** Whether it keeps work going that is under way (`ActorHost.setAlarm`). */
  live: boolean;
  /** What the index holds of it: what a server that starts again would read. */
  recorded: { at: number; live: boolean } | undefined;
  firing: boolean;
  failures: number;
};

/**
 * Hosts actors in this process: one SQLite file each, loaded on first use.
 *
 * Alarms are recorded in an index database before they are armed, so a restart re-arms them with
 * `start()`. An alarm stays recorded until its handler resolves, which makes delivery at-least-once
 * across crashes. One recorded as `live` (work
 * under way) is fired at once by `start()`, whenever it was due: the work it kept going was cut by
 * the stop, and waits for it.
 */
export class NodeActorNamespace implements ActorNamespace {
  readonly #options: NodeActorNamespaceOptions;
  readonly #instances = new Map<string, Promise<Instance>>();
  readonly #alarms = new Map<string, Alarm>();
  readonly #sockets = new Map<
    string,
    Map<string, { like: SocketLike; socket: ActorSocket }>
  >();
  #socketCounter = 0;
  readonly #index: DatabaseSync;
  readonly #indexStatement: ReturnType<typeof statementCache>;
  #closed = false;
  #sweeper: ReturnType<typeof setInterval> | undefined;

  constructor(options: NodeActorNamespaceOptions) {
    this.#options = options;
    mkdirSync(options.directory, { recursive: true });
    const indexFile = join(options.directory, INDEX_FILE);
    this.#index = new DatabaseSync(indexFile);
    this.#index.exec("PRAGMA journal_mode = WAL");
    for (const table of INDEX_TABLES) this.#index.exec(table);
    // An index from before alarms said whether they were live.
    const columns = this.#index.prepare("PRAGMA table_info(alarms)").all() as {
      name: string;
    }[];
    if (!columns.some((column) => column.name === "live"))
      this.#index.exec(
        "ALTER TABLE alarms ADD COLUMN live INTEGER NOT NULL DEFAULT 0",
      );
    this.#indexStatement = statementCache(this.#index);
    if (options.idleMs !== undefined) {
      const every = Math.max(Math.min(options.idleMs / 2, 30_000), 10);
      this.#sweeper = setInterval(() => void this.#sweep(), every);
      // Looking for idle actors must not keep the process from exiting.
      this.#sweeper.unref?.();
    }
  }

  /** Unload every actor that has been idle for long enough. */
  async #sweep(): Promise<void> {
    const idleMs = this.#options.idleMs;
    if (idleMs === undefined || this.#closed) return;
    for (const [name, loading] of this.#instances) {
      const instance = await loading.catch(() => undefined);
      if (instance === undefined) continue;
      if (instance.busy === 0 && Date.now() - instance.usedAt >= idleMs)
        await this.evict(name);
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
      let any = false;
      for (const loaded of [...this.#instances.keys()])
        any = (await this.evict(loaded)) || any;
      return any;
    }
    const loading = this.#instances.get(name);
    if (loading === undefined) return false;
    const instance = await loading.catch(() => undefined);
    if (instance === undefined || instance.busy > 0) return false;
    // Work it started for itself, such as a run nobody is waiting on, is not to be cut off:
    // its database would be closed under it.
    if ((await instance.actor.idle?.()) === false) return false;
    if (instance.busy > 0) return false;
    // Whoever asks for it from here on gets a fresh one.
    if (this.#instances.get(name) !== loading) return false;
    this.#instances.delete(name);
    try {
      await instance.actor.close?.();
    } finally {
      await instance.database.close();
    }
    return true;
  }

  /** Run something of an actor's, counting it as busy until it is done. */
  async #use<T>(
    name: string,
    work: (actor: Actor) => Promise<T> | T,
  ): Promise<T> {
    const instance = await this.#load(name);
    instance.busy++;
    try {
      return await work(instance.actor);
    } finally {
      instance.busy--;
      instance.usedAt = Date.now();
    }
  }

  /**
   * A response whose body counts as work in flight until it has been read to its end or
   * dropped: a stream of events keeps its actor loaded for as long as someone is reading it.
   */
  #held(instance: Instance, response: Response): Response {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      instance.busy--;
      instance.usedAt = Date.now();
    };
    if (response.body === null) {
      release();
      return response;
    }
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            release();
            controller.close();
          } else controller.enqueue(value);
        } catch (error) {
          release();
          controller.error(error);
        }
      },
      cancel(reason) {
        release();
        return reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  /** The pending wake-up of an actor, as this namespace has it; null when it has none. For tests. */
  alarmAt(name: string): number | null {
    return this.#alarms.get(name)?.at ?? null;
  }

  /**
   * Wake an actor now as its alarm would, loading it first if need be, and resolve when it has
   * been. The recorded alarm is left as it is. For tests that move a clock of their own and
   * want each wake-up to have happened before the next.
   */
  wake(name: string): Promise<void> {
    return this.#use(name, (actor) => actor.alarm());
  }

  get(name: string): ActorStub {
    return {
      fetch: async (request) => {
        const instance = await this.#load(name);
        instance.busy++;
        let response: Response;
        try {
          response = await instance.actor.fetch(request);
        } catch (error) {
          instance.busy--;
          instance.usedAt = Date.now();
          throw error;
        }
        return this.#held(instance, response);
      },
    };
  }

  /**
   * Attach an accepted WebSocket to the actor named `name`. The caller has already authenticated
   * `request`, the request that upgraded.
   */
  async connect(
    name: string,
    like: SocketLike,
    request: Request,
  ): Promise<void> {
    const { actor: first } = await this.#load(name);
    if (first.socketOpen === undefined) {
      like.close(1011, "This actor does not accept sockets");
      return;
    }
    const id = `s${++this.#socketCounter}`;
    const socket: ActorSocket = {
      id,
      send: (data) => {
        if (like.readyState !== SOCKET_OPEN) return false;
        try {
          like.send(data);
          return true;
        } catch {
          return false;
        }
      },
      close: (code, reason) => like.close(code, reason),
    };
    let sockets = this.#sockets.get(name);
    if (sockets === undefined) this.#sockets.set(name, (sockets = new Map()));
    sockets.set(id, { like, socket });
    const report = (error: unknown) => this.#options.onError?.(error, name);
    const auto = this.#options.socketAutoResponse;
    let closed = false;
    const close = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      sockets.delete(id);
      // A socket that outlives the namespace (a daemon's, ended as its deployment closes) has
      // no actor left to tell.
      if (this.#closed) return;
      // The actor may have been unloaded since the socket opened: whichever is loaded now hears.
      void this.#use(name, (actor) =>
        actor.socketClose?.(socket, code, reason),
      ).catch(report);
    };
    like.on("message", (data, isBinary) => {
      if (isBinary) return;
      const text = typeof data === "string" ? data : String(data);
      if (auto !== undefined && text === auto.request) {
        socket.send(auto.response);
        return;
      }
      void this.#use(name, (actor) =>
        actor.socketMessage?.(socket, text),
      ).catch(report);
    });
    like.on("close", (code, reason) => close(code, String(reason ?? "")));
    like.on("error", () => close(1006, "socket error"));
    await this.#use(name, (actor) => actor.socketOpen?.(socket, request));
  }

  /**
   * Re-arm every recorded alarm. Call once after constructing the namespace. One that kept work
   * going (`live`) goes off now: the work was cut when the process before this one ended, and
   * waiting for the time it was set for would leave it cut until then.
   */
  start(): void {
    const rows = this.#index
      .prepare("SELECT name, at, live FROM alarms")
      .all() as {
      name: string;
      at: number;
      live: number;
    }[];
    const now = this.#now();
    for (const row of rows) {
      const alarm = this.#alarm(row.name);
      alarm.recorded ??= { at: row.at, live: row.live === 1 };
      if (alarm.at === null) {
        alarm.live = row.live === 1;
        alarm.at = alarm.live ? Math.min(row.at, now) : row.at;
        this.#arm(row.name, alarm);
      }
    }
  }

  /** Stop timers and close every database. Recorded alarms stay recorded. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    clearInterval(this.#sweeper);
    for (const alarm of this.#alarms.values()) clearTimeout(alarm.timer);
    for (const sockets of this.#sockets.values()) {
      for (const { like } of sockets.values())
        like.close(1001, "Server is shutting down");
    }
    const instances = await Promise.allSettled(this.#instances.values());
    for (const instance of instances) {
      if (instance.status !== "fulfilled") continue;
      try {
        await instance.value.actor.close?.();
      } finally {
        await instance.value.database.close();
      }
    }
    this.#instances.clear();
    this.#index.close();
  }

  #load(name: string): Promise<Instance> {
    if (this.#closed)
      return Promise.reject(new Error("Actor namespace is closed"));
    let instance = this.#instances.get(name);
    if (instance === undefined) {
      instance = this.#open(name);
      this.#instances.set(name, instance);
      instance.catch(() => this.#instances.delete(name));
    }
    return instance;
  }

  async #open(name: string): Promise<Instance> {
    const file = join(this.#options.directory, actorFileName(name));
    const database = await openNodeSqliteDatabase(file);
    const host: ActorHost = {
      name,
      sql: database,
      blobs: this.#options.blobs(name),
      now: () => this.#now(),
      setAlarm: async (at, options) =>
        this.#setAlarm(name, at, options?.live === true),
      getAlarm: async () => this.#alarm(name).at,
      sockets: () =>
        [...(this.#sockets.get(name)?.values() ?? [])]
          .filter(({ like }) => like.readyState === SOCKET_OPEN)
          .map(({ socket }) => socket),
      destroy: async () => {
        const alarm = this.#alarms.get(name);
        if (alarm !== undefined) clearTimeout(alarm.timer);
        this.#alarms.delete(name);
        this.#indexStatement("DELETE FROM alarms WHERE name = ?", (statement) =>
          statement.run(name),
        );
        for (const { like } of this.#sockets.get(name)?.values() ?? []) {
          like.close(1001, "This actor was deleted");
        }
        this.#sockets.delete(name);
        // The next request for this name opens a new, empty actor.
        this.#instances.delete(name);
        await database.close();
        for (const suffix of DATABASE_SUFFIXES)
          rmSync(`${file}${suffix}`, { force: true });
        const blobs = this.#options.blobs(name);
        for (const object of await blobs.list(""))
          await blobs.delete(object.key);
      },
      reset: async () => {
        const loading = this.#instances.get(name);
        const current = await loading?.catch(() => undefined);
        // Only the actor this host was made for: a later one of the same name is left alone.
        if (current?.database !== database) return;
        if (this.#instances.get(name) === loading) this.#instances.delete(name);
        // The next request for this name opens the same file again.
        await database.close().catch(() => undefined);
      },
    };
    return {
      actor: this.#options.factory(host),
      database,
      busy: 0,
      usedAt: Date.now(),
    };
  }

  #alarm(name: string): Alarm {
    let alarm = this.#alarms.get(name);
    if (alarm === undefined) {
      alarm = {
        timer: undefined,
        at: null,
        live: false,
        recorded: undefined,
        firing: false,
        failures: 0,
      };
      this.#alarms.set(name, alarm);
    }
    return alarm;
  }

  #setAlarm(name: string, at: number | null, live: boolean): void {
    const alarm = this.#alarm(name);
    alarm.at = at;
    alarm.live = at !== null && live;
    alarm.failures = 0;
    clearTimeout(alarm.timer);
    alarm.timer = undefined;
    if (at === null) {
      // While the handler runs its own row is still recorded; `#fire` removes it on success.
      if (!alarm.firing) this.#unrecord(name, alarm);
    } else {
      this.#record(name, alarm);
      this.#arm(name, alarm);
    }
  }

  /**
   * Write an alarm to the index, where what the index holds would not do. A server that starts
   * again fires a live alarm at once, whenever it was due (`start`), so one that stays live is
   * not written again as its time moves, which it does every second of a reply.
   */
  #record(name: string, alarm: Alarm): void {
    if (alarm.at === null) return;
    const recorded = alarm.recorded;
    if (recorded !== undefined) {
      if (recorded.live && alarm.live) return;
      if (recorded.at === alarm.at && recorded.live === alarm.live) return;
    }
    this.#indexStatement(
      "INSERT INTO alarms (name, at, live) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET at = excluded.at, live = excluded.live",
      (statement) => statement.run(name, alarm.at, alarm.live ? 1 : 0),
    );
    alarm.recorded = { at: alarm.at, live: alarm.live };
  }

  #unrecord(name: string, alarm: Alarm): void {
    this.#indexStatement("DELETE FROM alarms WHERE name = ?", (statement) =>
      statement.run(name),
    );
    alarm.recorded = undefined;
  }

  #arm(name: string, alarm: Alarm): void {
    if (this.#closed || alarm.at === null) return;
    clearTimeout(alarm.timer);
    const delay = Math.min(Math.max(alarm.at - this.#now(), 0), MAX_TIMER_MS);
    alarm.timer = setTimeout(() => {
      alarm.timer = undefined;
      if (alarm.at !== null && alarm.at > this.#now()) this.#arm(name, alarm);
      else void this.#fire(name, alarm);
    }, delay);
    // A pending alarm must not keep the process from exiting.
    alarm.timer.unref?.();
  }

  async #fire(name: string, alarm: Alarm): Promise<void> {
    if (this.#closed || alarm.firing) return;
    const failures = alarm.failures;
    alarm.firing = true;
    alarm.at = null;
    try {
      await this.#use(name, (actor) => actor.alarm());
      alarm.failures = 0;
      // Delivered. Unless the handler set a new alarm, nothing is left to record.
      if (alarm.at === null) this.#unrecord(name, alarm);
      // Whether work is under way is what the handler left: it began, or it is over.
      if (alarm.at === null) alarm.live = false;
    } catch (error) {
      this.#options.onError?.(error, name);
      // Retry unless the handler armed a new alarm before it failed.
      if (alarm.at === null && !this.#closed) {
        alarm.failures = failures + 1;
        const backoff = Math.min(RETRY_BASE_MS * 2 ** failures, RETRY_MAX_MS);
        alarm.at = this.#now() + backoff;
        this.#record(name, alarm);
      }
    } finally {
      alarm.firing = false;
      if (alarm.at !== null && alarm.timer === undefined)
        this.#arm(name, alarm);
    }
  }
}

function bindNode(value: SqlValue): null | number | string | Uint8Array {
  return value;
}

/** How many prepared statements a database keeps: the app's queries are fixed strings, so few. */
const STATEMENT_CACHE_SIZE = 128;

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
  const statements = new Map<string, StatementSync>();
  const prepare = (sql: string) => {
    const statement = database.prepare(sql);
    statements.set(sql, statement);
    if (statements.size > size)
      statements.delete(statements.keys().next().value!);
    return statement;
  };
  return (sql, use) => {
    if (!database.isOpen) {
      statements.clear();
      return use(database.prepare(sql));
    }
    const cached = statements.get(sql);
    if (cached === undefined) return use(prepare(sql));
    // Most recently used last, so the first key is the one to let go.
    statements.delete(sql);
    statements.set(sql, cached);
    try {
      return use(cached);
    } catch (error) {
      if (!isFinalized(error)) throw error;
      statements.clear();
      return use(prepare(sql));
    }
  };
}

function isFinalized(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === "ERR_INVALID_STATE" &&
    error.message.includes("finalized")
  );
}

/** `AppDatabase` over one SQLite file, using Node's built-in `node:sqlite`. */
export function nodeAppDatabase(database: DatabaseSync): AppDatabase {
  const statement = statementCache(database);
  const run = (sql: string, params: readonly SqlValue[]) => {
    statement(sql, (prepared) => prepared.run(...params.map(bindNode)));
  };
  return {
    run: async (sql, ...params) => run(sql, params),
    get: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      statement(sql, (prepared) => prepared.get(...params.map(bindNode))) as
        | T
        | undefined,
    all: async <T extends object>(sql: string, ...params: SqlValue[]) =>
      statement(sql, (prepared) =>
        prepared.all(...params.map(bindNode)),
      ) as T[],
    batch: async (statements) => {
      if (statements.length === 0) return;
      database.exec("BEGIN IMMEDIATE");
      try {
        for (const { sql, params } of statements) run(sql, params ?? []);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** Open (or create) the app database file with the same durability settings as actor databases. */
export function openNodeAppDatabase(file: string): {
  database: DatabaseSync;
  app: AppDatabase;
} {
  const database = new DatabaseSync(file, { timeout: 5_000 });
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec("PRAGMA foreign_keys = ON");
  return { database, app: nodeAppDatabase(database) };
}

export function fileBlobs(directory: string): BlobStore {
  return new FileBlobStore(directory);
}
