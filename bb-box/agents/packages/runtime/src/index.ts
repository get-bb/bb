export {
  BlockedAddressError,
  checkAddress,
  type Fetch,
  type GuardOptions,
  guardedFetch,
  isPrivateHost,
} from "./guarded-fetch.ts";
import type { SqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite";

export type {
  SqliteDatabase,
  SqliteExecutor,
  SqliteValue,
} from "@earendil-works/pi-durable/storage/sqlite";
export { SerialQueue } from "./serial-queue.ts";

export type BlobMetadata = {
  readonly contentType?: string;
  /** The name the file had where it came from, to save it under again. */
  readonly name?: string;
  /** When whoever keeps it means to let go of it, if they said. */
  readonly expiresAt?: number;
};

export type BlobObject = {
  readonly key: string;
  readonly size: number;
  readonly contentType?: string;
  readonly name?: string;
  readonly expiresAt?: number;
  readonly uploadedAt: number;
};

/** A body taken into a store and not yet under a key (`BlobStore.receive`). */
export interface ReceivedBlob {
  readonly size: number;
  /** Keep it under this key, in place of anything there. */
  keep(key: string, metadata?: BlobMetadata): Promise<void>;
  /** Keep none of it. */
  drop(): Promise<void>;
}

/** Object storage for files that outlive a sandbox: library files, uploads, workspace saves. */
export interface BlobStore {
  put(key: string, data: Uint8Array, metadata?: BlobMetadata): Promise<void>;
  /**
   * Take a body in a piece at a time as it arrives, never holding all of it, under no key until
   * `keep`. A body that fails (cut off, or refused on the way) keeps nothing.
   */
  receive(body: ReadableStream<Uint8Array>): Promise<ReceivedBlob>;
  get(
    key: string,
  ): Promise<(BlobObject & { bytes(): Promise<Uint8Array> }) | undefined>;
  /**
   * `length` bytes of an object from `offset` (fewer at its end), without reading the rest of it:
   * a large file is served a piece at a time, and never held whole.
   */
  getRange(
    key: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array | undefined>;
  head(key: string): Promise<BlobObject | undefined>;
  delete(key: string): Promise<void>;
  /** Objects whose key starts with `prefix`, in key order. */
  list(prefix: string): Promise<BlobObject[]>;
}

/**
 * What an actor gets from the runtime it lives in: a Node process (`node/index.ts`), held to its
 * behavior by `registerHostConformance()`.
 */
export interface ActorHost {
  /** The name the actor is addressed by. Stable for the life of its storage. */
  readonly name: string;
  /** The actor's private database. One writer: this actor. */
  readonly sql: SqliteDatabase;
  readonly blobs: BlobStore;
  now(): number;
  /**
   * Set or clear the actor's single wake-up. When it is due the runtime calls `Actor.alarm()`,
   * loading the actor first if it is not in memory, and retries a rejected call. Setting an alarm
   * replaces the previous one.
   *
   * `live`: the wake-up keeps work going that is under way now (a run), and `at` is only how long
   * it may go unlooked-at. A runtime that starts again after stopping, or after a crash, wakes
   * such an actor at once rather than at `at`: whatever was under way was cut, and is waiting to
   * be carried on.
   */
  setAlarm(
    at: number | null,
    options?: { readonly live?: boolean },
  ): Promise<void>;
  /** The pending wake-up, or null. Null inside `alarm()` unless a new one was set. */
  getAlarm(): Promise<number | null>;
  /** WebSockets attached to this actor that are still open. */
  sockets(): ActorSocket[];
  /**
   * Delete everything this actor has: its database, its blobs, its alarm and its sockets. The
   * actor must have stopped using the database first, and must not use the host afterwards. The
   * name can be used again later and finds nothing.
   */
  destroy(): Promise<void>;
  /**
   * Let go of this actor as it is in memory, keeping everything it has stored: the next request
   * for its name builds a new actor over the same database. For an actor whose state in memory
   * is no longer good, such as one whose store failed under it. The actor must not use the host
   * afterwards, except to set the wake-up that loads the next actor.
   */
  reset(): Promise<void>;
}

/**
 * The actor's end of a WebSocket. A runtime may unload the actor while the socket stays open, so
 * an actor identifies a socket by `id`, never by object identity, and keeps no state on it.
 */
export interface ActorSocket {
  readonly id: string;
  /** False when the socket is no longer open and the message was not sent. */
  send(data: string): boolean;
  close(code?: number, reason?: string): void;
}

export interface Actor {
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
  /**
   * Whether the actor has nothing under way that unloading would cut off. A runtime that
   * unloads idle actors asks first, and leaves one that says no. Left out, an actor is taken
   * to be idle whenever no call to it is in flight.
   */
  idle?(): boolean | Promise<boolean>;
  /**
   * Stop work and release the host's database before the process exits. Only a runtime that
   * shuts down in order calls it; unfinished work must survive not being told.
   */
  close?(): Promise<void>;
  /** A WebSocket was attached; `request` is the request that upgraded. Text frames only. */
  socketOpen?(socket: ActorSocket, request: Request): void | Promise<void>;
  socketMessage?(socket: ActorSocket, data: string): void | Promise<void>;
  socketClose?(
    socket: ActorSocket,
    code: number,
    reason: string,
  ): void | Promise<void>;
}

/**
 * A fixed reply the runtime sends for a fixed message without involving the actor, so keep-alive
 * pings do not wake it.
 */
export type SocketAutoResponse = {
  readonly request: string;
  readonly response: string;
};

export type ActorFactory = (host: ActorHost) => Actor;

export interface ActorStub {
  fetch(request: Request): Promise<Response>;
}

/** Addresses actors by name: an in-process map. */
export interface ActorNamespace {
  get(name: string): ActorStub;
}

export type SqlValue = null | number | string | Uint8Array;

/**
 * The deployment-wide database (accounts, agents, sessions): one SQLite file. `batch` is its
 * only atomic unit.
 */
export interface AppDatabase {
  run(sql: string, ...params: SqlValue[]): Promise<void>;
  get<T extends object>(
    sql: string,
    ...params: SqlValue[]
  ): Promise<T | undefined>;
  all<T extends object>(sql: string, ...params: SqlValue[]): Promise<T[]>;
  /** Run every statement, or none. */
  batch(
    statements: readonly { sql: string; params?: readonly SqlValue[] }[],
  ): Promise<void>;
}

/** Header a gateway sets so an actor that cannot read its own name learns it. */
export const ACTOR_NAME_HEADER = "x-agents-actor-name";

export type { SqliteDatabase as ActorDatabase };

export { DeadlineError, within, withTimeout } from "./deadline.ts";
export { isTransientError } from "./transient.ts";
