import type { InteractionMode } from "@do-code/protocol";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { Extension } from "@earendil-works/pi-durable";
import type { PluginVerbs } from "./kernel.ts";

type MaybePromise<T> = T | Promise<T>;

export type LogFields = Record<string, unknown>;
type LogMethod = (message: string, fields?: LogFields) => void;
export type Logger = Record<"debug" | "info" | "warn" | "error", LogMethod>;

export type Stop = () => MaybePromise<void>;

/** What every part of a plugin has, wherever it runs. */
export interface PluginBase extends PluginVerbs {
  readonly pluginId: string;
  readonly log: Logger;
  /** Runs once every plugin's entry has run. A function it returns runs on unload. */
  onStart(start: () => MaybePromise<void | Stop>): void;
  /** Runs on unload. Only for resources of the plugin's own; what a verb registered is undone. */
  onDispose(stop: Stop): void;
}

/**
 * Where a copy of a server part is running. A deployment has three kinds of place and loads a
 * plugin's server part in each: the gateway (`app`), a store's actor and a thread's actor.
 * The part is the same function everywhere; what it registers takes effect where it belongs.
 */
export type Realm = "app" | "store" | "thread";

/** A document: typed JSON that is committed with whatever else changes in the same step. */
export interface DocDef<T extends JsonObject = JsonObject> {
  readonly kind: string;
  readonly version: number;
  initial(): T;
}

/**
 * Declare a document. Its kind is the plugin's to choose and should start with the plugin's id
 * (`notes.items`); the host keeps one per thread or per store, by where it is opened.
 */
export function doc<T extends JsonObject>(
  kind: string,
  initial: () => T,
  options: { version?: number } = {},
): DocDef<T> {
  return { kind, version: options.version ?? 1, initial };
}

export interface DocHandle<T extends JsonObject> {
  get(): Promise<Readonly<T>>;
  /**
   * Change the document. `change` may run more than once: away from the document's home it is
   * applied to a copy and sent back, and tried again if the document moved on in between. So it
   * must do nothing but edit what it is given.
   */
  update<R>(change: (doc: T) => R): Promise<R>;
  /**
   * Call `listener` after every change. Resolves with how to stop. Only a document held where
   * this copy runs can be watched: a thread's own in its thread, a store's in its store.
   */
  watch?(listener: () => void): Promise<() => void>;
}

/** What an agent extension brings: pi-durable's `Extension` without its name, which is the plugin's id. */
export type AgentExtension = Omit<Extension, "name">;

export interface ThreadInfo {
  readonly id: string;
  readonly title: string;
  /**
   * The person who created it: the only one who writes in it, and the one it acts as, whatever
   * it does (a sub-thread and a schedule's run are their parent's creator's). Null only for a
   * thread the host started with no thread above it.
   */
  readonly createdBy: string | null;
  /** The thread that started this one, for a sub-thread. */
  readonly parentId: string | null;
  readonly private: boolean;
  /** The composer's mode: planning or doing. */
  readonly interactionMode: InteractionMode;
  /** `provider/model` it runs on now. */
  readonly model?: string;
}

/** A row of a plugin's own kind in a thread's timeline. */
export interface ReportInput {
  /** The entry's kind, prefixed with the plugin's id by the host. */
  kind: string;
  data: JsonValue;
  /**
   * What the agent is told, as a message that gives it a turn. Without it the entry is written
   * and the agent is not woken.
   */
  note?: string;
  /** Makes it happen once: a second report with the same key does nothing. */
  key: string;
}

/** The thread a copy of a server part is running in. */
export interface ThreadApi {
  readonly id: string;
  info(): Promise<ThreadInfo>;
  doc<T extends JsonObject>(def: DocDef<T>): DocHandle<T>;
  /** Report and nudge: how anything asynchronous comes back to a thread. */
  report(input: ReportInput): Promise<void>;
  /** Every tool the thread's agent has now, with the plugin each comes from. */
  tools(): Promise<ThreadTool[]>;
  /**
   * Whether someone has the thread open now. For what is only worth doing often under someone's
   * eyes: a plugin's `wake` is asked for its next time again when a thread is opened.
   */
  watched(): Promise<boolean>;
}

/** One of a thread's tools, and where it comes from. */
export type ThreadTool = {
  name: string;
  description: string;
  /**
   * The feature that adds it: `builtin` for one of the core, `plugin` for one of the features
   * beside it.
   */
  source: { kind: "builtin" | "plugin"; id: string; name: string };
};

/**
 * What is kept beyond one thread: the server's store, which every thread shares, or one
 * person's own, which goes with the threads they start.
 */
export interface StoreApi {
  readonly id: string;
  /** Whose own store this is. Null for the server's. */
  readonly person: string | null;
  doc<T extends JsonObject>(def: DocDef<T>): DocHandle<T>;
}

/**
 * The handle a server part is given. It holds verbs and the host's services and no feature:
 * everything a feature offers is a member of a contract.
 */
export interface ServerApi extends PluginBase {
  readonly realm: Realm;
  now(): number;
  /**
   * What this plugin adds to a thread's agent: tools, prompt sections, hooks, wraps and tasks, in
   * pi-durable's own vocabulary. It takes effect in a thread and is ignored anywhere else. Calling
   * it again replaces what was added before, which is how tools that come and go are kept current.
   */
  readonly agent: { extend(extension: AgentExtension): void };
  /** The thread this copy runs in. Null in the gateway and in a store's actor. */
  readonly thread: ThreadApi | null;
  /** The store this copy runs for; in a thread, the server's. Null in the gateway. */
  readonly store: StoreApi | null;
  /**
   * Do something after the current call, as the plugin itself with nobody behind it, and keep
   * this place loaded until it is done. For work that an operation sets off and must not carry
   * the caller's rights or wait for: starting a run, delivering a message.
   */
  background(work: () => Promise<void>): void;
  /**
   * A person by id: their name, for what is said to people and to the model about who did
   * something, whether they are a member here now (`member` false: the platform removed
   * them), and their role. Null for nobody the deployment knows.
   */
  person(userId: string): Promise<{
    id: string;
    name: string;
    email?: string;
    member?: boolean;
    role?: "owner" | "member";
  } | null>;
  /**
   * Ask to be called again: at a time, and for as long as `working` says something is in flight.
   * The host has one alarm per actor and this is a plugin's share of it.
   */
  wake(options: {
    tick(): MaybePromise<void>;
    /**
     * Whether something is still in flight. A thread with such work is not at rest. With a
     * time from `next` the actor is woken then, and may be unloaded meanwhile; with none it is
     * kept awake, as it is by a run.
     */
    working?(): MaybePromise<boolean>;
    /** When to be woken next, as a time in milliseconds, or null. */
    next?(): MaybePromise<number | null>;
  }): void;
}

export type ServerPart = (bb: ServerApi) => MaybePromise<void>;
