import type {
  EnvironmentRemoval,
  Environment,
  Host,
  PermissionMode,
  PendingInteraction,
  Project,
  PromptInput,
  ProviderErrorInfo,
  ProviderNativeRootInput,
  ProviderNativeRootsInputLike,
  ProviderRateLimitState,
  ReasoningLevel,
  ServiceTier,
  ThreadCreateOrigin,
  ThreadQueuedMessage,
  ThreadTurnInitiator,
  WorkspaceProvisionType,
} from "@bb/domain";
import type { MachineBootstrapApi } from "./machine-bootstrap.js";
import type Database from "better-sqlite3";
import type { Context } from "hono";
import type * as z from "zod";
import type { ProviderFork } from "@bb/domain/provider-fork";
import type {
  BbSdk,
  EnvironmentCreateArgs,
  EnvironmentCreateResult,
  PluginThreadMetadataListArgs,
  PluginThreadMetadataListResult,
  ThreadPluginMetadataArgs,
  ThreadPluginMetadataUpdateArgs,
  ThreadPluginMetadataResult,
} from "@bb/sdk";
import type {
  ExecutionInputFieldSource,
  ThreadResponse,
  TerminalSession,
} from "@bb/server-contract";
import type { JsonValue, ReadonlyJsonValue } from "./json-value.js";
import type {
  PluginProviderPlacement,
  PluginServerBridgeFactory,
} from "./server-bridge-contract.js";
import type {
  ExperimentalPluginRpcHandlersWithContext,
  PluginRpcContract,
  StandardSchemaV1,
} from "./rpc-contract.js";
import type {
  ExperimentalHostClient,
  ExperimentalHostSignals,
} from "./host-contract.js";

/**
 * The backend plugin API contract — the `bb` object handed to a plugin's
 * `server.ts` factory (`export default function plugin(bb: BbPluginApi)`).
 *
 * Types only: the implementation lives in the BB server
 * (apps/server/src/services/plugins/plugin-api.ts), which imports these
 * shapes so the contract and the implementation cannot drift. Plugin authors
 * import them type-only (`import type { BbPluginApi } from
 * "@get-bb/plugin-sdk"`); the import is erased when BB loads the file.
 *
 * Runtime classes stay host-side. NeedsConfigurationError in particular is
 * matched by NAME, so plugin code needs no runtime import:
 * `throw Object.assign(new Error(msg), { name: "NeedsConfigurationError" })`.
 */

export interface PluginLogger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

// ---------------------------------------------------------------------------
// Settings.
// ---------------------------------------------------------------------------

export type PluginSettingDescriptor =
  | {
      type: "string";
      label: string;
      description?: string;
      /** Stored in a 0600 file under <dataDir>/plugins/<id>/secrets/, never in the db or sent to the frontend. */
      secret?: true;
      /**
       * Render as a multi-line text field; for JSON or lists. Secrets cannot
       * be multi-line.
       */
      experimental_multiline?: boolean;
      /** Synchronously validate without transforming a proposed value. */
      experimental_schema?: StandardSchemaV1<string, string>;
      default?: string;
    }
  | {
      type: "boolean";
      label: string;
      description?: string;
      /** Synchronously validate without transforming a proposed value. */
      experimental_schema?: StandardSchemaV1<boolean, boolean>;
      default?: boolean;
    }
  | {
      type: "number";
      label: string;
      description?: string;
      experimental_schema?: StandardSchemaV1<number, number>;
      default?: number;
    }
  | {
      type: "select";
      label: string;
      description?: string;
      options: string[];
      /** Display labels keyed by option value; options without one show the value itself. */
      experimental_optionLabels?: Record<string, string>;
      /** Synchronously validate without transforming a proposed value. */
      experimental_schema?: StandardSchemaV1<string, string>;
      default?: string;
    }
  | {
      type: "project";
      label: string;
      description?: string;
      /** Synchronously validate without transforming a proposed value. */
      experimental_schema?: StandardSchemaV1<string, string>;
      default?: string;
    };

export type PluginSettingDescriptors = Record<string, PluginSettingDescriptor>;

export type PluginSettingValue = string | number | boolean;

/** `default` present → non-optional value; absent → `T | undefined`. */
export type PluginSettingsValues<
  Ds extends Record<string, PluginSettingDescriptor>,
> = {
  [K in keyof Ds]: Ds[K] extends { default: string | number | boolean }
    ? PluginSettingValueOf<Ds[K]>
    : PluginSettingValueOf<Ds[K]> | undefined;
};

type PluginSettingValueOf<D extends PluginSettingDescriptor> = D extends {
  type: "boolean";
}
  ? boolean
  : D extends { type: "number" }
    ? number
    : string;

export interface PluginSettingsHandle<
  Ds extends Record<string, PluginSettingDescriptor>,
> {
  /** Load-safe: callable inside the factory. */
  get(): Promise<PluginSettingsValues<Ds>>;
  /** Validate and persist this handle's fields; `null` unsets a stored value. */
  experimental_set(
    values: Partial<{
      [K in keyof Ds]: PluginSettingValueOf<Ds[K]> | null;
    }>,
  ): Promise<PluginSettingsValues<Ds>>;
  /** Fires after effective values change through any settings write. */
  onChange(
    listener: (
      next: PluginSettingsValues<Ds>,
      prev: PluginSettingsValues<Ds>,
    ) => void,
  ): void;
}

export interface PluginSettings {
  define<Ds extends Record<string, PluginSettingDescriptor>>(
    descriptors: Ds,
  ): PluginSettingsHandle<Ds>;
}

// ---------------------------------------------------------------------------
// Storage.
// ---------------------------------------------------------------------------

export interface PluginKvStorage {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}

export interface PluginStorage {
  /** Namespaced JSON key-value rows in bb.db; values ≤256KB each. */
  kv: PluginKvStorage;
  /**
   * The plugin's own SQLite database at <dataDir>/plugins/<id>/data.db — the
   * server's better-sqlite3, WAL mode, busy_timeout 5000. A file the host
   * creates uses incremental auto_vacuum, so the plugin can return freed
   * pages with `PRAGMA incremental_vacuum`; bb never runs a full VACUUM on
   * it. Returns the same open handle for the whole plugin load, so calling it
   * per request is cheap; a new handle is opened only on the first call or
   * after the plugin closed the previous one. The host closes handles on
   * dispose/reload; a closed handle throws on use.
   */
  database(): Database.Database;
  /**
   * Ordered-statement migration helper: statement index = migration id in a
   * `_bb_migrations` table; unapplied statements run in one transaction. The
   * host records each statement hash and rejects changed or reused indexes.
   * Append-only — never reorder or edit shipped statements.
   */
  migrate(db: Database.Database, statements: string[]): void;
  /**
   * The plugin's own directory for files, at
   * <dataDir>/plugins/<id>/files. Created (mode 0700) on each call if it does
   * not exist, so call it where the path is needed. bb snapshots it with
   * `data.db` and secrets before a git: or npm: update, restores it on
   * rollback, and deletes it when the plugin is uninstalled; `data.db` and
   * logs survive uninstall. Experimental: see docs/api_to_audit.md.
   */
  experimental_directory(): string;
}

// ---------------------------------------------------------------------------
// Thread lifecycle events.
// ---------------------------------------------------------------------------

/**
 * One terminal outcome of the work on a thread, in a single union so a plugin
 * that keeps a record per run handles every way that work can end in one
 * exhaustive `switch`. Experimental: see docs/api_to_audit.md.
 *
 * - `completed`: the thread went idle; `lastAssistantText` as on `thread.idle`.
 * - `failed`: the thread landed in `error`; `error` as on `thread.failed`.
 * - `cancelled`: a queued message was removed before it dispatched; `entry`
 *   is that message, so `entry.originPluginId` says whose it was.
 * - `archived` / `deleted`: the thread itself is gone.
 */
export type PluginThreadSettledEvent =
  | {
      outcome: "completed";
      thread: ThreadResponse;
      lastAssistantText: string | null;
    }
  | { outcome: "failed"; thread: ThreadResponse; error: string | null }
  | { outcome: "cancelled"; thread: ThreadResponse; entry: ThreadQueuedMessage }
  | { outcome: "archived"; thread: ThreadResponse }
  | { outcome: "deleted"; thread: ThreadResponse };

/**
 * Why a turn failed, assembled by core from the failed turn's own records so a
 * listener never has to replay the event log to find out.
 *
 * Ids and failure facts only. There is no thread DTO and no copy of the
 * message that failed: a retry re-submits the turn BY REFERENCE
 * (`bb.sdk.threads.retry`), so the id is the whole of what a policy needs, and
 * anything else about the thread is one `bb.sdk.threads.get` away and fresher
 * for being read when it is used.
 */
export interface PluginTurnFailedEvent {
  /** The thread the failed turn ran on. */
  threadId: string;
  /**
   * The failed turn's `client/turn/requested` id — what
   * `bb.sdk.threads.retry` takes as `turnRequestId`. On a retry's failure this
   * is the RETRY's id; core walks back to the request the chain started from
   * when it queues the next attempt.
   */
  requestId: string;
  /** The provider turn, when the failure happened inside one. */
  turnId: string | null;
  /**
   * The failure's structured classification: the provider's own report when
   * the failure happened inside a turn, or the typed rejection code (a rate
   * limit, an auth failure) when the provider refused the request at the
   * door. Null when neither carried one, so a retry policy must handle null
   * rather than assume.
   */
  errorInfo: ProviderErrorInfo | null;
  /**
   * Whether the provider accepted the turn's input before failing. True is a
   * mid-stream failure — the input is already part of the provider's
   * conversation, so core's retry continues it instead of re-sending the
   * blocks. False is a request the provider never took, which a retry
   * re-sends verbatim.
   */
  inputAccepted: boolean;
  /**
   * The most recent rate-limit snapshot this thread's provider reported, or
   * null when the provider reports no windows.
   */
  rateLimits: ProviderRateLimitState | null;
  /**
   * Which attempt just failed: 1 is the original dispatch, 2 the first retry.
   * A policy caps its own retries by comparing against this.
   */
  attemptNumber: number;
  /**
   * The plugin that sent the failed turn's message through
   * `bb.sdk.threads.send` or `bb.sdk.threads.spawn`, or null when a user, an
   * agent, or core sent it. A retry is sent by core, so a retry's failure
   * reports null. A retry policy uses this to ask the sender whether it
   * wants the turn re-run.
   */
  originPluginId: string | null;
}

/**
 * Lifecycle events a plugin can observe with `bb.events.on`.
 *
 * **Events are announcements core makes.** Something already happened; a
 * handler is told about it and whatever it returns is IGNORED. Handlers run
 * fire-and-forget after the change is applied and can never block or veto it.
 * The surface that *can* is `bb.experimental_hooks`, where core asks a
 * question and acts on the answer — the same split git draws between its
 * post-commit and pre-commit hooks.
 *
 * `thread` is the same public DTO GET /threads/:id serves and `entry` is the
 * queued row GET /threads/:id/queued-messages serves.
 */
export interface PluginThreadEventPayloads {
  "experimental_environment.removed": { removal: EnvironmentRemoval };

  /** Debounced per thread (at most once per second), with the latest sequence and current thread DTO. Reading history does not emit this event. */
  "experimental_thread.events": { thread: ThreadResponse; sequence: number };
  /**
   * Fired after a thread moves to a new parent or loses its parent: a
   * `threads.update` that changes `parentThreadId`, or core releasing a
   * thread's unarchived children when it is archived. `thread` carries the
   * new `parentThreadId`. Every thread below it moved with it and gets no
   * event of its own. Experimental: see docs/api_to_audit.md.
   */
  "experimental_thread.parentChanged": {
    thread: ThreadResponse;
    previousParentThreadId: string | null;
  };
  /**
   * Fired after a thread's read state changes and the thread is now read
   * (`lastReadAt >= latestAttentionAt`): a client opened it or marked it
   * read, or the user sent it a turn. Marking a thread unread does not fire
   * it. Experimental: see docs/api_to_audit.md.
   */
  "experimental_thread.read": { thread: ThreadResponse };
  /** Real accepted terminal input; excludes output, keepalives and input contents. */
  "experimental_terminal.input": { terminal: TerminalSession };
  /**
   * Fired once after a machine is removed, whether a user removed it or its
   * machine provider finished tearing it down. `host` is the record as it was
   * when it was removed; `bb.sdk.hosts.get` answers 404 for it from now on, so
   * this is the moment to drop anything the plugin keeps per host.
   */
  "experimental_host.deleted": { host: Host };
  /** Fired after a thread row is created. */
  "thread.created": { thread: ThreadResponse };
  /** Fired when a thread transitions into `active`. */
  "thread.active": { thread: ThreadResponse };
  /** Fired when a thread transitions into `idle`. `lastAssistantText` is
   * assembled the same way GET /threads/:id/output is. */
  "thread.idle": {
    thread: ThreadResponse;
    lastAssistantText: string | null;
    quiet?: true;
  };
  /** Fired when a thread transitions into `error`. `error` is the latest
   * system/error event message, when one exists. */
  "thread.failed": { thread: ThreadResponse; error: string | null };
  /** Fired after a thread is archived (including cascade archives). */
  "thread.archived": { thread: ThreadResponse };
  /**
   * Fired after a thread comes back from the archive. Nothing is provisioned
   * here: a provider that tore its environment down on archive is asked to
   * provide one again when the thread next needs to run, with that
   * environment in the ask's context. This is the moment to start warming
   * one up ahead of that ask.
   */
  "thread.unarchived": { thread: ThreadResponse };
  /** Fired after a thread is soft-deleted. */
  "thread.deleted": { thread: ThreadResponse };
  /** Fired after a pending interaction row is committed. */
  "interaction.pending": {
    thread: ThreadResponse;
    interaction: PendingInteraction;
  };
  /**
   * Fired after a dispatch attempt is queued as a row — by a `message.dispatch`
   * hook's `wait` decision, by a `sendAt` in the future, or by a core wait (the
   * thread is busy, its turn is still starting, provisioning, stopping, or
   * awaiting an interaction).
   *
   * Every listener sees every queued row, not just the ones it is holding: an
   * observer that only wants its own filters on
   * `entry.waitingOn?.kind === "plugin" && entry.waitingOn.pluginId === bb.pluginId`.
   *
   * A re-queue fires this again with the new wait, because a row that moved
   * from one wait to another is news to whoever was waiting on the old one.
   * A grouped dispatch that is re-queued fires it once for every row.
   */
  "message.queued": { entry: ThreadQueuedMessage };
  /**
   * Fired after a queued row's waits all cleared and it dispatched. Rows
   * grouped into one dispatch each fire it, in queue order. The turn it
   * carried runs after this, so a handler must not assume it has started.
   */
  "message.dispatched": { entry: ThreadQueuedMessage };
  /**
   * Fired after a turn failed and the thread has already landed in `error`.
   *
   * An announcement, not a question: the failure stands exactly as core
   * applied it, and a listener that wants another attempt asks for one with
   * `bb.sdk.threads.retry({ threadId, turnRequestId, sendAt })`. That retry is
   * an ordinary dispatch attempt, so it still passes the `message.dispatch`
   * hook — a retry coming back after a rate-limit window respects a limiter
   * that is at capacity instead of jumping the queue.
   */
  "turn.failed": PluginTurnFailedEvent;
  /**
   * Fired after a queued row is removed before it ever dispatched — the user
   * deleted it from the queued card or `bb thread queue`, or an edit of an
   * earlier message discarded a queued retry of a turn it replaced. This is the only
   * signal for that removal: a plugin holding external resources for a
   * waiting message (a sandbox mid-provision, a reserved slot) releases them
   * here. Rows that dispatch fire `message.dispatched` instead, and rows that
   * vanish because their thread was archived or deleted fire the thread
   * event, not this one.
   */
  "message.cancelled": { entry: ThreadQueuedMessage };
  /**
   * Fired with every `thread.idle`, `thread.failed`, `thread.archived` and
   * `thread.deleted`, and with every `message.cancelled` whose thread still
   * exists, as one {@link PluginThreadSettledEvent}. Experimental: see
   * docs/api_to_audit.md.
   */
  "experimental_thread.settled": PluginThreadSettledEvent;
}

export type PluginThreadEventName = keyof PluginThreadEventPayloads;

export type PluginThreadEventHandler<E extends PluginThreadEventName> = (
  payload: PluginThreadEventPayloads[E],
) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Environment providers: places a thread can run that a plugin provisions.
// ---------------------------------------------------------------------------

/**
 * The facts this provider consumes, in one declaration. Every member is
 * something core can evaluate before the thread exists and supply to
 * `create`, so it is also the whole of what decides where the provider is
 * offered, and the picker needs to know no provider by name. Every member
 * defaults to false.
 *
 * - `projectCheckout` — the provider works from this project's directory on
 *   that machine, git or not, so core refuses a machine with no checkout of
 *   the project at create time and `context.projectCheckout` is non-null.
 * - `gitCheckout` — that directory must also be a git repository with at
 *   least one commit. Core inspects the selected machine and rejects an
 *   invalid selection before creating the thread. Implies `projectCheckout`.
 * - `gitRemote` — the provider clones the project itself, so an explicit
 *   selection is rejected when the project has no git remote.
 * - `projectless` — this provider serves only threads that have no project,
 *   so it is offered for those and nowhere else. It cannot be combined with
 *   `projectCheckout`, `gitCheckout` or `gitRemote`, which need a project.
 */
export interface PluginEnvironmentProviderRequirements {
  projectCheckout?: boolean;
  gitCheckout?: boolean;
  gitRemote?: boolean;
  projectless?: boolean;
}

/**
 * What `validate` answers. `refuse` fails the create request with `message`
 * as the caller's error, before a thread or an environment row exists.
 */
export type PluginEnvironmentValidateDecision =
  | { action: "accept" }
  | { action: "refuse"; message: string };

/**
 * Resource operations for one place a thread can run. Core persists progress,
 * retries, cancellation and retirement. Operations must be idempotent for the
 * supplied pathKey. Provider ids are unique across running plugins.
 */
export type PluginEnvironmentProviderDeclaration<
  Requires extends PluginEnvironmentProviderRequirements =
    PluginEnvironmentProviderRequirements,
  Inputs extends
    import("./environment-provider.js").PluginEnvironmentProviderInputsSchema =
    import("./environment-provider.js").PluginEnvironmentProviderInputsSchema,
> = import("./environment-provider.js").PluginEnvironmentProviderDefinition<
  Requires,
  Inputs
>;

export interface PluginEnvironments {
  /**
   * Offer a place threads can run. Registering an id this plugin already
   * registered replaces it. Providers receive the environment being created,
   * so core can also create environments before any thread exists.
   * Experimental: see docs/api_to_audit.md.
   */
  register<
    const Requires extends PluginEnvironmentProviderRequirements,
    const Inputs extends
      import("./environment-provider.js").PluginEnvironmentProviderInputsSchema =
      undefined,
  >(
    declaration:
      | PluginEnvironmentProviderDeclaration<Requires, Inputs>
      | {
          id: string;
          displayName: string;
          description: string;
          icon: string;
          machineProviderId: string;
          environmentProviderId: string;
          create?: never;
          remove?: never;
        },
  ): void;
  /**
   * Ask core to re-ask this plugin's waiting providers now instead of at their
   * `sendAt`. Resolves on scheduling, exactly like
   * `experimental_hooks.recheck`.
   */
  recheck(): Promise<void>;
}

export type PluginMachineValidateDecision =
  | { action: "accept" }
  | { action: "refuse"; message: string };

export type PluginMachineProviderDeclaration<
  Inputs extends
    import("./machine-provider.js").PluginMachineProviderInputsSchema =
    import("./machine-provider.js").PluginMachineProviderInputsSchema,
> = import("./machine-provider.js").PluginMachineProviderDefinition<Inputs>;

export interface ServerAccessGrant {
  id: string;
  serverUrl: string;
  headers?: Record<string, string>;
}

export type ServerAccessRouteKind =
  | "local-network"
  | "private-overlay"
  | "relay"
  | "custom";

export interface ServerAccessProviderDeclaration {
  id: string;
  displayName: string;
  description: string;
  /**
   * How machines and apps travel to this server over the provider's address.
   * Core ranks enabled routes by kind (local network, private overlay such as
   * a tailnet, relay, then custom) until the user orders them in Settings.
   * New machines install on a `"relay"` or `"custom"` route before a
   * `"local-network"` or `"private-overlay"` one. Plugins built against an SDK
   * before 0.6.188 may omit it; core treats those as `"custom"`.
   */
  routeKind: ServerAccessRouteKind;
  availability():
    | (import("./machine-provider.js").PluginMachineProviderAvailability & {
        serverUrl?: string;
        /** More addresses of the same route, for a computer on several networks. */
        otherUrls?: string[];
      })
    | Promise<
        import("./machine-provider.js").PluginMachineProviderAvailability & {
          serverUrl?: string;
          otherUrls?: string[];
        }
      >;
  acquire(context: {
    key: string;
    hostId: string;
    signal: AbortSignal;
  }): Promise<ServerAccessGrant | { status: "failed"; message: string }>;
  release(context: {
    key: string;
    hostId: string;
    /** Null when acquisition was interrupted before a grant was returned. Reconcile using key and hostId. */
    grantId: string | null;
  }): Promise<void>;
}

/** What bb answers on this computer's own network. */
export interface ServerAccessListening {
  /**
   * Whether bb may answer there. The user decides in Settings → Machines, and
   * bb also needs Require sign-in to be on.
   */
  permission: "allowed" | "off" | "sign-in-required";
  /** The port that bb answers on. */
  port: number;
  /** Where bb answers now, without the addresses it could not open. */
  addresses: string[];
  /** Why bb could not open some addresses. */
  error: string | null;
}

export interface PluginServerAccess {
  register(declaration: ServerAccessProviderDeclaration): void;
  /**
   * Notify connected clients that server access configuration changed.
   * Call when access is gained or lost. Clients reload system configuration,
   * which re-checks availability for Machines settings and creation banners.
   */
  recheck(): void;
  /**
   * Open bb's port on private IPv4 addresses of this computer, in place of the
   * ones this plugin asked for before. bb opens them only while the user
   * allows it, and closes them when the plugin stops.
   */
  listenOn(addresses: readonly string[]): ServerAccessListening;
}

export interface PluginMachines extends MachineBootstrapApi {
  /** Read core’s current persisted provider resource, or null when the host or resource is absent. Available across plugins; resources must not contain credentials. */
  getResource(hostId: string): Promise<JsonValue | null>;
  register<
    const Inputs extends
      import("./machine-provider.js").PluginMachineProviderInputsSchema =
      undefined,
  >(
    declaration: PluginMachineProviderDeclaration<Inputs>,
  ): void;
}

/**
 * Where a thread is going to run, as far as core knows at the checkpoint.
 * Before provisioning attaches an environment this is the start intent the
 * thread was created with; afterwards it is the environment itself.
 */
export type PluginDispatchEnvironmentIntent =
  | { kind: "environment"; environmentId: string }
  /** Ask a registered environment provider for the environment. */
  | {
      kind: "provider";
      environmentProviderId: string;
      machine:
        | { type: "existing"; hostId: string }
        | {
            type: "new";
            machineProviderId: string;
            inputs: JsonValue | null;
          };
      inputs: JsonValue | null;
    };

// ---------------------------------------------------------------------------
// Hooks: the questions core asks (plans/dispatch-queue-rework.md).
// ---------------------------------------------------------------------------

/**
 * What a `message.dispatch` hook answers.
 *
 * `proceed` lets the attempt continue. `wait` QUEUES the message as a row
 * whose `waitingOn` names this plugin and carries `reason` verbatim; the
 * row stays queued until `recheckAt` comes due, capacity frees, the user sends
 * it now, or the orphan sweep clears it because this plugin is no longer
 * running. `recheckAt` (epoch ms) is when core's due sweep re-asks, without
 * the plugin holding a timer of its own — which is what a rate-limit window
 * wants. It is not the message's schedule: the row's `sendAt` stays the
 * sender's time, and a message the sender scheduled never dispatches before
 * that time, even when this hook proceeds earlier. `reject` refuses the attempt outright:
 * `message` is shown to the user verbatim.
 *
 * There is deliberately no "handled it myself" answer and no amendment arm —
 * a hook is a decision, never an owner or an author of the work.
 */
export type MessageDispatchHookDecision =
  | { action: "proceed" }
  | { action: "wait"; reason: string; recheckAt?: number | null }
  | { action: "reject"; message: string };

/**
 * The execution tuple as core resolved it before this hook ran. `model` and
 * the three option fields are null only when no default has been resolved for
 * them yet; `providerId` is always resolved.
 */
export interface PluginDispatchExecution {
  providerId: string;
  model: string | null;
  reasoningLevel: ReasoningLevel | null;
  serviceTier: ServiceTier | null;
  permissionMode: PermissionMode | null;
}

/**
 * Where each execution value came from. `explicit` is a user choice,
 * `client-preference` a remembered client default, and null means core
 * resolved it from project/provider defaults. A hook that must not act against
 * a deliberate choice checks for `explicit` here.
 */
export interface PluginDispatchExecutionSources {
  providerId: ExecutionInputFieldSource | null;
  model: ExecutionInputFieldSource | null;
  reasoningLevel: ExecutionInputFieldSource | null;
  serviceTier: ExecutionInputFieldSource | null;
  permissionMode: ExecutionInputFieldSource | null;
}

/**
 * The prompt this dispatch carries. `blocks` is the message itself; `text` is
 * the concatenated text of its text blocks, which is what a rules-based hook
 * actually wants to match on.
 */
export interface PluginDispatchInput {
  blocks: readonly PromptInput[];
  text: string;
}

/**
 * How this attempt would reach the provider.
 *
 * `start-turn` is a dispatch that begins a turn: a thread's first message, a
 * plain send to an idle or `pending` thread, or a steer-mode message that
 * found no running turn to join. `join-turn` is an injection into a turn that
 * is already executing.
 *
 * Decision powers are identical for both — a steer is hooked exactly like a
 * send, uniformly. A hook that limits concurrency proceeds on `join-turn`: the
 * thread already holds its slot, so joining it asks for nothing new.
 */
export type PluginDispatchAttemptKind = "start-turn" | "join-turn";

/**
 * What core hands a `message.dispatch` hook: the one checkpoint, run before a
 * message reaches a provider. The exception is a user's explicit Send-now on a
 * queued row, which bypasses the pass by design — it is the user overriding
 * policy, and a policy that could veto its own override would not be one.
 *
 * It runs identically whether the attempt is inline (someone just sent) or
 * from a drain (a queued row became eligible again), and whether the message
 * is a thread's first, a follow-up, a steer, a retry of a failed turn, or one
 * of core's own notices to a thread (a child finished, needs attention, or
 * changed owner), which arrives with `initiator: "system"`. Compaction and an
 * edited message's re-send operate on the existing conversation and do not
 * pass through it. A send that asks to compact first is decided before the
 * compaction runs: a `wait` holds the compaction with the message, and a
 * `reject` leaves the context uncompacted. A handler must therefore be idempotent for one logical
 * dispatch: passes re-run on every drain, on restart, and on retry.
 */
export interface MessageDispatchHookContext {
  /**
   * The target thread. Never null: thread creation is unhooked — it is a cheap
   * row — so by the time the first message is decided about, the thread exists
   * in `pending`, with its provider resolved and nothing provisioned.
   */
  thread: ThreadResponse;
  project: Project;
  /** Null until an environment is chosen (a queued or not-yet-provisioned thread). */
  environment: Environment | null;
  /**
   * The machine the work will run on. Resolved from the environment when one
   * is attached, and before that from the start intent the thread was created
   * with — so a per-host policy counts a cold start against the pool it is
   * about to occupy. Null only when neither names a machine.
   */
  host: Host | null;
  /**
   * What kind of environment the thread will run in, so a policy can tell a
   * worktree on this machine from a cloud sandbox from an attached directory
   * before any of them exists. Null only for a thread with neither an
   * environment nor a start intent.
   */
  environmentIntent: PluginDispatchEnvironmentIntent | null;
  input: PluginDispatchInput;
  requestedExecution: PluginDispatchExecution;
  /**
   * Where each execution value came from. A queued re-attempt reports what
   * its first attempt was sent with.
   */
  executionSources: PluginDispatchExecutionSources;
  /** Whether this attempt starts a turn or joins a running one. */
  attempt: PluginDispatchAttemptKind;
  /**
   * The author category shared by this dispatch's messages: `user`, `agent`,
   * or `system`. `mixed` means the queued messages have different categories.
   * Different agents still share the `agent` category; read `queuedMessages`
   * for each message's author. `mixed` is a hook summary, not a turn initiator.
   */
  initiator: ThreadTurnInitiator | "mixed";
  /**
   * The thread that sent every message in this dispatch: a thread id, null
   * when none of them has a sender, or the literal `"mixed"` when the rows
   * disagree. A thread-start names its requesting thread; a message a human
   * typed and a core-driven retry have no sender. Null therefore still means
   * "nobody sent this" rather than "bb could not tell", so a handler may key
   * a human-versus-agent policy on it; `queuedMessages` names each row's own
   * sender. Thread ids are prefixed, so no id collides with `"mixed"`.
   */
  senderThreadId: string | "mixed" | null;
  /**
   * All queued rows this attempt is re-trying, in dispatch order. Empty for
   * an inline attempt. Each row retains its own content, author, and origin; `input`
   * contains their combined input, and the hook decides for the whole group.
   *
   * This is how a hook tells a fresh send from a re-attempt of something it
   * already decided about — the replacement for the old
   * `isReleaseReevaluation`/`hold` pair. A hook that counts in-flight work
   * should treat the two identically; a hook that logs should not
   * double-count.
   */
  queuedMessages: ThreadQueuedMessage[];
  /**
   * Opaque JSON supplied by a plugin through the composer's
   * `submit`, paired with that plugin's id. Null for ordinary
   * submissions and queued re-attempts. Core does not persist or interpret
   * the data.
   */
  experimental_submission: {
    pluginId: string;
    data: JsonValue;
  } | null;
  /**
   * How the dispatch was requested; null for internal/core-driven sends, which
   * includes every follow-up, steer and retry. Persisted with the queued row,
   * so a drained re-attempt reads what its first attempt read. For a grouped
   * dispatch, each field is its shared value or `"mixed"` when rows differ,
   * including a value versus null. Each queued row exposes its own origin.
   */
  origin: ThreadCreateOrigin | "mixed" | null;
  originPluginId: string | "mixed" | null;
  parentThreadId: string | null;
}

/**
 * The hooks a plugin can answer, each mapping its key to the context core
 * hands the handler and the decision core acts on. `on()` and the handler type
 * derive from this map — and so does the server's hook registry — so a
 * half-added hook does not compile.
 *
 * `message.dispatch` is THE admission checkpoint, run identically for a
 * thread's first message, a follow-up, a steer, a retry, and every re-attempt a
 * drain makes. It replaced the earlier `thread.create` + `turn.submit` pair,
 * whose split was an accident of where the code happened to branch rather than
 * a difference a plugin needed to see — the attempt's own `attempt` kind
 * carries what actually differs.
 *
 * `thread.delete_finalize` runs before core finishes deleting a thread by
 * removing its rows from the database, so a plugin can copy the thread first.
 */
export interface PluginHookSignatures {
  "message.dispatch": {
    context: MessageDispatchHookContext;
    decision: MessageDispatchHookDecision;
  };
  "thread.delete_finalize": {
    context: ThreadDeleteFinalizeHookContext;
    decision: ThreadDeleteFinalizeHookDecision;
  };
}

/**
 * A deleted thread core is about to remove from the database. The thread is
 * already hidden and can no longer change, and every read that works on a
 * thread id, such as `bb.sdk.threads.experimental_export`, still works until
 * the removal starts.
 */
export interface ThreadDeleteFinalizeHookContext {
  threadId: string;
  projectId: string;
}

/**
 * `proceed` lets core remove the rows. `wait` keeps them: core asks again
 * about every 10 seconds and on every restart, until every plugin answers
 * `proceed`. Once the removal starts core never asks about that thread again.
 *
 * A handler that throws, times out or returns something else counts as
 * `wait`. A plugin that is disabled or uninstalled is not asked, so its
 * threads are removed without it.
 */
export type ThreadDeleteFinalizeHookDecision =
  | { action: "proceed" }
  | { action: "wait" };

export type PluginHookName = keyof PluginHookSignatures;

export type PluginHookHandler<K extends PluginHookName> = (
  context: PluginHookSignatures[K]["context"],
) =>
  | PluginHookSignatures[K]["decision"]
  | Promise<PluginHookSignatures[K]["decision"]>;

export interface PluginHooks {
  /**
   * Answer a hook.
   *
   * **Hooks are questions core asks.** Core stops at a checkpoint, hands the
   * handler a context, and ACTS ON what it returns — the opposite of
   * `bb.events`, whose handlers are told what already happened and whose
   * return value is ignored. It is the same split git draws between its
   * pre-commit and post-commit hooks, and the reason the two live in separate
   * namespaces rather than behind one `on`.
   *
   * The rules below describe `message.dispatch`; `thread.delete_finalize`
   * has its own, on {@link ThreadDeleteFinalizeHookDecision}.
   *
   * Handlers for a hook run as a deterministic chain in plugin install order,
   * a `reject` short-circuits the pass, and `wait` decisions are COLLECTED
   * across the whole pass rather than short-circuiting. The attempt proceeds
   * only when a pass yields no waits. When several plugins wait, the FIRST owns
   * the row's `waitingOn` and the rest have their reasons appended to it, so
   * one decision produces one card rather than one per plugin; each of them
   * answers again on the next attempt, so nothing is lost by not owning the
   * row.
   *
   * Fail-closed: a handler that throws or exceeds the 10 second decision box
   * FAILS THE ATTEMPT with this plugin named. Decide in milliseconds — if the
   * answer needs real work, return `wait` with a `recheckAt` and answer again on
   * the re-attempt.
   *
   * The whole pass runs under one server-wide lock, so a counting handler never
   * races another attempt. It also means a handler that blocks delays every
   * other attempt, up to the box.
   *
   * Passes re-run on every drain, on restart and on retry. A handler must be
   * idempotent for one logical dispatch.
   *
   * At most one handler per hook per plugin; registering a second replaces
   * nothing and throws.
   */
  on<K extends PluginHookName>(hook: K, handler: PluginHookHandler<K>): void;

  /**
   * Ask core to re-attempt the messages queued behind plugin waits.
   *
   * **The pair to `on`.** `on` answers the question core asks; `recheck`
   * asks core to ask it again. Core owns the re-draining and the clock — the
   * `recheckAt` due sweep is still core's — and a plugin owns every other
   * condition its own waits depend on. When that condition changes, say so
   * here and answer the hook again on the re-attempt; there is no way to
   * release a specific row, and there does not need to be.
   *
   * The walk re-attempts every plugin-queued row IN QUEUE ORDER, each one
   * claimed exactly once, running the full `message.dispatch` pass over it —
   * every plugin's handler, not just the caller's. A row that is still blocked
   * simply re-queues, which is what makes an unwarranted request safe: nobody
   * has to work out whether their own condition was the last one the message
   * was waiting on. The existing per-thread re-queue pacing bounds the churn,
   * so a plugin that stays full is not re-asked in a loop.
   *
   * Bursts coalesce: several calls before the walk starts produce one walk.
   *
   * **Resolves when the walk is SCHEDULED, not when it finishes.** The walk is
   * a background pass with no caller to report to — its failures land on the
   * rows, exactly as the due sweep's do. Awaiting completion would also mean
   * awaiting a full hook pass from inside whatever called this, which for a
   * handler holding the evaluation lock could not complete. Fire and forget.
   *
   * `thread.delete_finalize` needs no recheck: core asks it again about every
   * 10 seconds.
   */
  recheck(hook: PluginHookName): Promise<void>;
}

// ---------------------------------------------------------------------------
// Wire surfaces: HTTP, rpc, realtime.
// ---------------------------------------------------------------------------

export type PluginHttpAuthMode = "local" | "token" | "none";

export type PluginHttpHandler = (
  context: Context,
) => Response | Promise<Response>;

export interface ExperimentalPluginWebSocket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
}

export interface ExperimentalPluginWebSocketContext {
  request: Request;
  url: URL;
  headers: Headers;
}

export interface ExperimentalPluginWebSocketHandlers {
  onOpen?(socket: ExperimentalPluginWebSocket): void | Promise<void>;
  onMessage?(
    socket: ExperimentalPluginWebSocket,
    data: string | Uint8Array,
  ): void | Promise<void>;
  onClose?(
    socket: ExperimentalPluginWebSocket,
    event: { code: number; reason: string },
  ): void | Promise<void>;
  onError?(socket: ExperimentalPluginWebSocket, error: Error): void;
}

export type ExperimentalPluginWebSocketHandler = (
  context: ExperimentalPluginWebSocketContext,
) => ExperimentalPluginWebSocketHandlers;

export interface PluginHttpRouteOptions {
  auth?: PluginHttpAuthMode;
  /**
   * Also admit OAuth clients that a gate in front of bb (bb connect, or a
   * tunnel plugin using `bb.server.experimental_tunnelMarker`) let in with
   * this scope in `x-bb-gate-oauth-scope`. Only with auth "local". Core
   * answers a client whose grant lacks the scope with 403 before the
   * handler runs.
   */
  experimental_oauthScope?: string;
  /**
   * `"everyone"` when others than the owner of this bb may use it. The calls it
   * makes to bb have the rights of whoever uses it.
   */
  access?: "everyone";
}

export type ExperimentalPluginHttpCaller =
  | { kind: "machine"; hostId: string | null }
  | { kind: "owner"; serverHostId: string | null }
  | { kind: "other" };

export interface PluginHttp {
  /** Identity resolved by core, not by the route or its token. An unmapped Connect machine has no hostId. */
  experimental_caller(context: Context): ExperimentalPluginHttpCaller;

  /**
   * Register an HTTP route, mounted at
   * `/api/v1/plugins/<id>/http/<path>`. Auth modes (default "local"):
   * - "local": the caller must be signed in to bb (this machine, a signed-in
   *   device, or an enrolled machine), or any caller while Require sign-in
   *   is off. A browser Origin must be a bb app origin, and non-GET requires
   *   content-type application/json (forces a CORS preflight).
   * - "token": requires the per-plugin token (`bb plugin token <id>`) via
   *   the x-bb-plugin-token header or ?token=.
   * - "none": no checks — only for signature-verified webhooks.
   */
  route(
    method: string,
    path: string,
    handler: PluginHttpHandler,
    opts?: PluginHttpRouteOptions,
  ): void;

  /**
   * Register a WebSocket route in the same `/http/` namespace as `route`.
   * A GET request upgrades only when it carries `Upgrade: websocket`.
   * Auth modes and exact-path matching are identical to HTTP routes.
   */
  experimental_websocket(
    path: string,
    handler: ExperimentalPluginWebSocketHandler,
    opts?: { auth?: PluginHttpAuthMode; access?: "everyone" },
  ): void;
}

export interface PluginRpc {
  /** Run a producer once per distinct watched read until its last client leaves. Register after the method. Abort stops the producer on unwatch or plugin disposal. */
  experimental_whileWatched(
    method: string,
    handler: (
      read: { input: JsonValue } | { key: string },
      signal: AbortSignal,
    ) => void | Promise<void>,
  ): void;
  /** Refresh reads whose contract tags overlap this nonempty list. */
  experimental_invalidate(tags: readonly string[]): void;
  /** Refresh every read of this plugin, including untagged reads. */
  experimental_invalidateAll(): void;
  /**
   * Register a Standard Schema-driven rpc contract and its inferred handlers,
   * served at POST
   * `/api/v1/plugins/<id>/rpc/<method>` with "local" auth semantics. The
   * host validates input before invocation and output before strict JSON
   * serialization. The response is `{ ok: true, result }` or
   * `{ ok: false, error: { code, message, issues? } }`. Each handler gets
   * the call's context as its second argument; `experimental_caller` names
   * the plugin that called through `bb.sdk.plugins.callRpc`, or `client`,
   * `experimental_user` is the bb user the call acts for,
   * and `experimental_signal` aborts when the caller stops waiting or this
   * plugin instance is reloaded, disabled or removed.
   */
  register<Contract extends PluginRpcContract>(
    contract: Contract,
    handlers: ExperimentalPluginRpcHandlersWithContext<Contract>,
    options?: {
      experimental_discoverable?: boolean;
      experimental_description?: string;
    },
  ): void;
}

export interface PluginRealtime {
  /**
   * Broadcast an ephemeral `plugin-signal` WS message
   * `{ pluginId, channel, payload }` to every connected client (V1 has no
   * per-channel subscriptions). `payload` must be JSON-serializable;
   * `undefined` is normalized to `null`. Nothing is persisted.
   */
  publish(channel: string, payload: unknown): void;
}

// ---------------------------------------------------------------------------
// Background services and schedules.
// ---------------------------------------------------------------------------

export interface PluginBackground {
  /**
   * Register a long-lived background service. `start` runs after the
   * factory completes and should resolve when `signal` aborts
   * (dispose/reload/disable/shutdown). A crash restarts it with capped
   * exponential backoff; throwing NeedsConfigurationError marks the plugin
   * `needs-configuration` and stops restarting until the next load. An
   * error raised outside the `start` promise (an unlistened EventEmitter
   * 'error', a throw in a timer callback, a detached rejection) counts as
   * a crash too: the run is aborted and restarted the same way.
   */
  service(
    name: string,
    service: { start(signal: AbortSignal): void | Promise<void> },
  ): void;
  /**
   * Register a cron schedule (5-field expression, server-local time). The
   * durable row keyed (pluginId, name) is upserted at load and keeps its
   * next due time across reloads and server restarts while the cron is
   * unchanged; a changed cron starts from the next time it matches. The
   * periodic sweep (every 10 s) claims due rows with a CAS on next_run_at,
   * but only while this plugin is loaded.
   *
   * Missed runs are caught up once: due times that pass while the server is
   * down, the plugin is not loaded, or this schedule's previous run is still
   * going produce a single run at the next sweep, not one per missed time.
   * Runs of one schedule never overlap. Runs are not awaited by the sweep,
   * so a slow run delays neither other schedules nor core's own sweeps;
   * there is no time limit, and a reload or disable releases a run still
   * going. Failures land in last_status/last_error, visible in
   * `bb plugin list`.
   */
  schedule(name: string, cron: string, fn: () => void | Promise<void>): void;
}

// ---------------------------------------------------------------------------
// Agent-facing CLI subcommands.
// ---------------------------------------------------------------------------

export interface PluginCliCommandInfo {
  name: string;
  summary: string;
  usage: string;
}

/** Context forwarded from the invoking CLI when known; all fields optional. */
export interface PluginCliContext {
  cwd?: string;
  threadId?: string;
  projectId?: string;
  /**
   * Aborted when the invoking CLI HTTP request disconnects or this plugin
   * instance is reloaded, disabled or removed.
   */
  signal?: AbortSignal;
}

export type PluginInteractionCancelReason =
  | "user"
  | "request-aborted"
  | "thread-stopped"
  | "thread-deleted"
  | "plugin-disposed"
  | "server-restarted"
  | "timeout";

export type PluginInteractionResult =
  | {
      outcome: "submitted";
      value: JsonValue;
      /**
       * Who answered. When you send the answer on yourself, do it as them with
       * `experimental_people.actAs`, or it counts as the owner's.
       */
      experimental_personId?: string;
    }
  | { outcome: "cancelled"; reason: PluginInteractionCancelReason };

/**
 * What a submitted form leaves in the thread timeline, chosen by the plugin.
 * bb never stores the form's payload or the submitted value; it stores only
 * this description, so a plugin decides what the transcript keeps.
 */
export interface PluginInteractionDescription {
  /** Row title once submitted; defaults to the presentation's completed label. */
  title?: string;
  /** Short Markdown for the expanded row. */
  detail?: string;
  /**
   * Persisted with the row and handed to this plugin's
   * `experimental_timelineRenderer` registered for `"<pluginId>/<rendererId>"`.
   * Omit anything the transcript must not keep.
   */
  payload?: JsonValue;
}

export interface PluginInteractionRequest {
  threadId: string;
  rendererId: string;
  title: string;
  payload: JsonValue;
  /** Defaults to ten minutes; capped at seven days. */
  timeoutMs?: number;
  /**
   * How the form reads as a timeline row while it waits and once it settles,
   * in the same shape as a native tool's presentation. bb fills what is left
   * out: "Waiting for <title>" / "Submitted <title>" and the plugin's glyph.
   */
  presentation?: PluginRowPresentation;
  /**
   * Called once with the submitted value, before the waiting `requestInput`
   * promise resolves; never for a cancellation, which bb titles itself. Its
   * return is persisted on the row. A throw or a slow return leaves the row
   * with its completed label and nothing more.
   */
  describeSubmission?(
    value: JsonValue,
  ): PluginInteractionDescription | Promise<PluginInteractionDescription>;
}

export interface PluginCliResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

/**
 * Maximum combined UTF-8 bytes accepted from plugin CLI stdout and stderr.
 * This is the shared source of truth for production and the testing harness.
 */
export const PLUGIN_CLI_OUTPUT_MAX_BYTES = 32 * 1024 * 1024;

export interface PluginCliOutputLimitError {
  code: "plugin_cli_output_too_large";
  message: string;
  maxBytes: number;
  stdoutBytes: number;
  stderrBytes: number;
  totalBytes: number;
}

/** Normalized host result returned by the plugin CLI HTTP/testing boundary. */
export interface PluginCliExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: PluginCliOutputLimitError;
}

export interface PluginCliRegistration {
  /** Preferred top-level command name (`bb <name> …`): lowercase [a-z0-9-]+.
   * A core collision logs an activation warning and remains available through
   * `bb plugin run <plugin-id>`. */
  name: string;
  summary: string;
  /** Subcommand metadata rendered in help and the plugin-commands skill
   * without executing plugin code. Parsing argv is plugin-owned. */
  commands?: PluginCliCommandInfo[];
  /**
   * Set when `run` answers `--help` / `-h` itself, at every level, without
   * executing a command. The `bb` CLI then forwards help requests to the
   * plugin instead of printing the one-line `usage` from `commands`.
   * `defineCli` sets it. Leave it unset for a hand-written `run`:
   * the host cannot know that such a parser will not act on the other
   * arguments.
   */
  rendersHelp?: boolean;
  /**
   * `"everyone"` when others than the owner of this bb may use it. The calls it
   * makes to bb have the rights of whoever uses it.
   */
  access?: "everyone";
  run(
    argv: string[],
    ctx: PluginCliContext,
  ): PluginCliResult | Promise<PluginCliResult>;
}

export interface PluginCli {
  /**
   * Register this plugin's `bb` subcommand. One registration per factory
   * execution; a repeated call is rejected. Core bb commands always win
   * name collisions; the plugin is warned and remains explicitly callable by id.
   */
  register(registration: PluginCliRegistration): void;
}

// ---------------------------------------------------------------------------
// Agent surfaces: per-turn context and native tools.
// ---------------------------------------------------------------------------

/** Per-turn context handed to bb.agents context providers. */
/** MCP-style content parts a native tool may return. */
export type PluginAgentToolContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type PluginAgentToolResult =
  | string
  | { content: PluginAgentToolContentPart[]; isError?: boolean };

/** Per-call context handed to a native tool's execute. */
export interface PluginAgentToolContext {
  threadId: string;
  projectId: string;
  /**
   * The id of this call's timeline row: the `callId` an
   * `experimental_timelineRenderer` component receives for that row. Use it
   * to tie what the plugin keeps about the call to the row that shows it.
   */
  callId: string;
  /**
   * Aborts when the tool-call request is cancelled, the thread is stopped or
   * deleted, or this plugin is disposed. Opening a form with `bb.ui.requestInput`
   * detaches the call from its request: the agent receives a waiting notice,
   * and request cancellation no longer aborts this signal. The tool's eventual
   * result is delivered as a system message (success steers a running turn or
   * starts a new one; an `isError` result only steers). Thread stop/delete and
   * plugin disposal still abort the signal after detachment. When this plugin
   * is disposed (reloaded, updated, disabled or removed), BB ignores the
   * tool's later result and tells the agent at once that the call failed,
   * starting a new turn if the agent is idle, so it can call the tool again.
   * When BB shuts down, it tells the agent the same when BB next starts.
   */
  signal: AbortSignal;
}

/**
 * The title of a plugin-owned timeline row while it is pending and once it
 * settled. Each label is capped at 80 characters and rendered as plain text.
 */
export interface PluginRowLabels {
  /** Label shown while the row is pending. */
  pending: string;
  /** Label shown after the row completes successfully. */
  completed: string;
}

/**
 * How something a plugin owns reads as a timeline row (grammar v3): a native
 * tool's calls, or the row a `bb.ui.requestInput` form leaves behind. Every
 * field is optional: the server fills what the plugin leaves out (a generic
 * label; the plugin's branding glyph, then `Toolbox`) and hands one complete
 * presentation to whatever renders the row.
 */
export interface PluginRowPresentation {
  /** Row title while the row is pending and once it settled. */
  label?: PluginRowLabels;
  /**
   * A named host glyph (`{ glyph: "Workflow" }`), or one of this plugin's
   * own declared icons by its namespaced glyph (`{ glyph: "<pluginId>/<name>" }`,
   * an entry of the manifest's `bb.branding.experimental_icons` map). A
   * namespaced glyph that names another plugin or an undeclared name rejects
   * the tool registration.
   */
  icon?: { glyph: string };
  /** Low-value rows clients collapse by default (a question a dedicated
   * interaction row already shows, a bookkeeping call). */
  suppress?: boolean;
  /** Accent colour per theme; omitted rows use the neutral row tint. */
  tint?: { light: string; dark: string };
}

export interface PluginAgentToolRegistrationBase {
  /** Tool name shown to the model: [a-zA-Z0-9_-]+, unique across plugins,
   * and not a built-in dynamic tool (see RESERVED_AGENT_TOOL_NAMES in the
   * server). */
  name: string;
  description: string;
  /**
   * Optional usage snippet appended to the thread instructions whenever
   * this tool is in the session's tool set (mirrors the built-in
   * update_environment_directory guidance). Limited to 4096 characters.
   */
  instructions?: string;
  /**
   * How calls to this tool read as a timeline row (grammar v3). When omitted,
   * BB shows the standard tool name (`Running <name>` / `Ran <name>`) and the
   * plugin's branding glyph. Approval, error, and interruption states keep
   * BB's standard rendering. See docs/api_to_audit.md.
   */
  presentation?: PluginRowPresentation;
  /**
   * Set this for a tool the agent must see without searching, such as a
   * question tool. Two agents get only marked tools in full. Antigravity caps
   * the total size of its MCP tool definitions, so bb serves the rest through
   * `bb_search_tools` and `bb_call_tool`; keep a marked tool small, because
   * bb lists marked tools only while they fit its direct-listing budget. Codex
   * (0.167.0 or newer, with OpenAI's models) gets the rest as one named group
   * that it searches when it needs a tool. Other agents get every tool either
   * way.
   */
  experimental_alwaysListed?: boolean;
  /**
   * `"everyone"` when others than the owner of this bb may use it. The calls it
   * makes to bb have the rights of whoever uses it.
   */
  access?: "everyone";
}

/** Stable, plain-data context resolved by the server for one agent session. */
export interface PluginAgentConfigurationContext {
  /**
   * The thread's metadata stored under this plugin's id, or `{}` when absent,
   * as a deep-frozen snapshot for this configure call. Any API client, another
   * plugin, or the thread's own agent can write it; treat values as untrusted,
   * and quote or escape any value you put into returned instructions.
   */
  readonly pluginMetadata: { readonly [key: string]: ReadonlyJsonValue };
  thread: {
    id: string;
    title: string | null;
    parentThreadId: string | null;
    sourceThreadId: string | null;
  };
  project: {
    id: string;
    kind: "standard" | "personal";
    name: string;
    gitRemoteUrl: string | null;
  };
  /**
   * `null` for a thread of a provider whose agent runs in the bb server
   * (`experimental_placement: "server"`): such a thread has no environment.
   * Experimental: `null` appears only with those providers.
   */
  environment: {
    id: string;
    name: string | null;
    path: string | null;
    branchName: string | null;
    /** @deprecated Use environment provider identity and capabilities instead. */
    workspaceProvisionType: WorkspaceProvisionType | null;
  } | null;
  /**
   * `null` for a thread of a provider whose agent runs in the bb server: it
   * runs on no host. Experimental, as for `environment`.
   */
  host: {
    id: string;
    name: string;
  } | null;
  provider: {
    id: string;
    model: string;
    /**
     * The provider's declared capabilities, so a plugin can decide what to
     * contribute from what the provider says it does rather than from its own
     * copy of a provider id list.
     */
    capabilities: {
      /**
       * The provider ships its own user-question affordance and bb routes it
       * into the pending-interaction path. A plugin offering the same thing
       * should withhold it here, or the model gets two ways to ask once.
       */
      supportsNativeUserQuestion: boolean;
    };
  };
  /** How the thread was spawned. A side chat is the builtin side-chat
   * plugin's fork: `{ kind: "fork", pluginId: "side-chat" }`. */
  origin: {
    kind: "fork" | null;
    pluginId: string | null;
  };
}

/** Object form of a {@link PluginAgentConfiguration} tools entry: selects a
 * registered tool and overrides the parameter schema advertised to the
 * provider for this resolution only. */
export interface PluginAgentToolSelection {
  /** Name of a tool registered by this plugin via `registerTool`. */
  name: string;
  /** JSON-schema object (root `type: "object"`, JSON-serializable, at most
   * 128 KiB serialized) sent to the provider in place of the registered
   * parameter schema. Execution-side validation still runs the registered
   * parameters, so the override must only narrow what the registered schema
   * already accepts. Recursive local `$ref` chains are rejected. */
  parameters: Record<string, unknown>;
}

/** Per-resolution selection returned by {@link PluginAgents.configure}. */
export interface PluginAgentConfiguration {
  /** Tool names registered by this plugin, or {@link PluginAgentToolSelection}
   * entries to also override a tool's advertised parameter schema for this
   * resolution. Duplicate or unknown names, or an invalid override, reject
   * this plugin's complete selection for the resolution. */
  tools: Array<string | PluginAgentToolSelection>;
  /** Skill frontmatter names from this plugin's manifest skill roots.
   * Duplicate or unknown names reject this plugin's complete selection. */
  skills: string[];
  /** Optional dynamic instructions. Output is truncated to 32768 characters. */
  instructions?: string;
}

/**
 * A group of tools a plugin's tool source offers. See
 * {@link PluginAgents.experimental_registerToolSource}.
 */
export interface ExperimentalPluginSourceToolNamespace {
  /** 1 to 64 characters of `[a-zA-Z0-9_-]`, unique within the result.
   * `plugins` is bb's own and refused. */
  name: string;
  /** One line about the group, written by the plugin, not by a service it
   * reaches. Whitespace is collapsed and text past 120 characters is cut. */
  description: string;
}

/**
 * One tool a plugin's tool source offers a thread's agent. See
 * {@link PluginAgents.experimental_registerToolSource}.
 */
export interface ExperimentalPluginSourceTool {
  /** 1 to 64 characters of `[a-zA-Z0-9_-]`, unique within the result. */
  name: string;
  /** What the tool does, for the model. At most 4096 characters. */
  description: string;
  /** JSON-schema object (root `type: "object"`, at most 128 KiB serialized)
   * for the arguments. Arguments reach {@link ExperimentalPluginToolSource.execute}
   * unvalidated. */
  inputSchema: Record<string, unknown>;
  /** The `name` of one of the result's `namespaces`. A tool naming
   * no listed namespace is left out. */
  namespace?: string;
}

/** What a tool source's `list` returns. */
export interface ExperimentalPluginToolSourceListing {
  /** At most 128. */
  tools: readonly ExperimentalPluginSourceTool[];
  /**
   * Groups for agents that group their tools: bb harness names each in its
   * prompt and finds its tools on demand, so a namespace keeps its line while
   * its tools change or while it has none. Agents that run on a machine get
   * the tools without them. At most 128.
   */
  namespaces?: readonly ExperimentalPluginSourceToolNamespace[];
}

/** A plugin's per-thread tools. See
 * {@link PluginAgents.experimental_registerToolSource}. */
export interface ExperimentalPluginToolSource {
  /** The tools for this thread's agent, or `null` for none. Synchronous; runs
   * where `configure` runs, with the same context. */
  list(
    context: PluginAgentConfigurationContext,
  ): ExperimentalPluginToolSourceListing | null;
  /** Run one of the tools `list` offered this thread, by its name. */
  execute(
    name: string,
    params: unknown,
    ctx: PluginAgentToolContext,
  ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
  /** How the transcript shows a call of any of these tools. */
  presentation?: PluginRowPresentation;
  /**
   * `"everyone"` when others than the owner of this bb may use it. The calls it
   * makes to bb have the rights of whoever uses it.
   */
  access?: "everyone";
}

/**
 * One HTTP MCP server a plugin adds to an agent session. See
 * {@link PluginAgents.experimental_contributeMcpServers}.
 */
export type ExperimentalPluginMcpServer = {
  /**
   * The server's name in the agent: 1 to 64 characters of `[a-zA-Z0-9_-]`.
   * Agents build tool names from it (`mcp__<name>__<tool>` in Claude Code).
   */
  name: string;
  /**
   * Headers the agent sends with every request to the server. Values reach
   * the agent's process and its MCP client, so send a credential that is
   * scoped to the thread and expires, not a long-lived secret.
   */
  headers?: Readonly<Record<string, string>>;
} & (
  | {
      /**
       * Path of one of this plugin's `bb.http.route` routes, such as
       * `"/mcp"`, optionally with a query string. bb turns it into an
       * address the agent's machine can reach: on a machine that is not the
       * server's, requests go through that machine's bb daemon, which signs
       * them as the machine. The daemon sets `Authorization` itself, so that
       * header is refused here; identify the thread with a header of your own.
       */
      route: string;
      url?: never;
    }
  | {
      /**
       * An absolute `http:` or `https:` address, used as given. It must be
       * reachable from the machine the agent runs on.
       */
      url: string;
      route?: never;
    }
);

// ---------------------------------------------------------------------------
// Agent provider declarations.
// ---------------------------------------------------------------------------

/**
 * Permission modes a provider can run a session in — BB's own permission
 * vocabulary, ordered least ("accept-edits") to most ("full") privileged.
 */
export type PluginProviderPermissionMode = "accept-edits" | "auto" | "full";

/**
 * Coarse reasoning-effort ladder entries, ordered lowest to highest. The
 * declared ladder is a fallback only: precise per-model reasoning sets come
 * from the provider's model list at runtime.
 */
export type PluginProviderReasoningLevel =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "ultracode"
  | "max"
  | "ultra";

/**
 * Composer actions a provider supports, by name only. The skills
 * slash-command typeahead is universal — BB injects skills into every
 * provider — so it is implicit and never declared, and the composer owns the
 * trigger syntax (`/plan `, `/goal `) rather than each declaration repeating
 * it.
 */
export type PluginProviderComposerAction = "plan" | "goal";

/**
 * Pre-session capability facts about a provider. A capability earns a field
 * here only when it passes BOTH tests: (1) a consumer outside the provider's
 * own plugin needs the fact, and (2) the fact is needed before / without a
 * live session (picker rendering, route gating, cross-plugin tool
 * composition — including with the host offline). Every boolean is a
 * provider-native fact — the provider implements the feature; the flag only
 * tells external consumers it exists. Session-behavior facts remain handshake
 * capabilities reported by the running bridge. Sessionless maintenance
 * methods are declared here so callers can decide whether to probe without
 * starting the bridge first.
 */
export interface PluginProviderCapabilities {
  /** The provider accepts a fast/priority service-tier choice — shows the
   * service-tier toggle in the picker. */
  supportsServiceTier: boolean;
  /** The provider ships its own native ask-user-question tool — the
   * ask-user-question plugin skips registering its duplicate. */
  supportsNativeUserQuestion: boolean;
  /**
   * How completely the provider can clone a session: `"none"` (not at all),
   * `"tip"` (only the current end, so thread fork works but edit-past-message
   * rewind cannot), or `"checkpoint"` (recreate the session at an earlier
   * point, which rewind needs). Gates the fork and edit-past-message
   * affordances. The bridge reports the same fact at `initialize`, where it
   * may narrow this declaration but never widen it.
   */
  fork: ProviderFork;
  /** The provider accepts an explicit context-compaction request — gates the
   * compact affordance. */
  supportsManualCompaction: boolean;
  /** The provider keeps its own thread archive, so BB mirrors archive and
   * unarchive onto it instead of tracking the state only in bb's own rows. */
  supportsThreadArchive: boolean;
  /** The provider stores a thread name of its own, so BB forwards renames to
   * it. */
  supportsThreadRename: boolean;
  /** Permission modes the provider can actually run in. Non-empty, no
   * duplicates. */
  permissionModes: readonly PluginProviderPermissionMode[];
  /** The provider's coarse fallback reasoning ladder (see
   * {@link PluginProviderReasoningLevel}). Non-empty, no duplicates. */
  reasoningLevels: readonly PluginProviderReasoningLevel[];
}

/**
 * Provider copy core surfaces render from per-provider tables today (usage
 * banners, sign-in hints, the mobile picker, the agent guide). Declared once
 * here so no core surface keys copy on a provider id. Mirrors
 * `providerStringsSchema` in `@bb/domain`, which is the client projection.
 */
export interface PluginProviderStrings {
  /** How to sign in on the host ("Run `claude` on the machine to sign in."). */
  signInHint: string;
  /** Shown when a session's credentials expired. */
  expiredHint: string;
  /** Where to install the agent. */
  installUrl: string;
  /** Brand prefix stripped from model display names ("Claude "). */
  brandPrefix?: string;
  /** Plan-mode banner copy for providers that declare the `plan` action. */
  planModeCopy?: string;
  /** Per-theme tint for the provider icon. */
  iconTint?: { light: string; dark: string };
}

/**
 * One selectable option for a picker — a service tier or a reasoning level.
 * `id` is the wire value the bridge receives; `label` is what the picker
 * shows. Declared lists are the cold-cache fallback; `model/list` is precise
 * per model.
 */
export interface PluginProviderOptionDescriptor {
  id: string;
  label: string;
  description?: string;
  /** Host glyph name (`"Zap"`) or declared icon (`"<pluginId>/<name>"`, an
   * entry of this plugin's `bb.branding.experimental_icons`; any other plugin
   * id or an undeclared name fails the load). Service tiers default to
   * `"Zap"`. On a reasoning level, an icon marks a separate mode button
   * beside the effort slider. */
  experimental_icon?: string;
}

/**
 * Payload schemas for one extension kind this provider emits, keyed by the
 * kind's local name (the server prefixes the plugin id to form the
 * namespaced `"<pluginId>/<name>"`). `item` validates `item.open` payloads
 * with `type: "extension"`, `state` validates `extension.state` payloads;
 * each is optional so a kind can be item-only or state-only. Schemas are
 * Standard Schema v1 validators (zod 4 schemas qualify).
 */
export interface PluginProviderExtensionKindDeclaration {
  item?: StandardSchemaV1;
  state?: StandardSchemaV1;
}

/**
 * Per-command context handed to
 * {@link PluginProviderDeclaration.deriveProviderOptions}. The
 * server builds one for every session and turn command it dispatches on a
 * thread of this provider.
 */
export interface PluginProviderOptionsContext {
  threadId: string;
  projectId: string;
  /** The resolved model id for this command. */
  model: string;
  /** BB's permission mode for this command (already clamped to the host). */
  permissionMode: PluginProviderPermissionMode;
  /**
   * `"plan"` when the prompt entered plan mode through this provider's
   * declared `plan` composer action. Absent for an ordinary prompt — plan
   * mode is a BB prompt mode, so the bridge maps it onto whatever the agent
   * calls it natively.
   */
  promptMode?: "plan";
  /**
   * This plugin's own settings values (`bb.settings.define`), read at call
   * time. Secret settings are omitted — provider options ride the daemon
   * wire and are persisted with the session, so a secret must never be
   * derived into them.
   */
  settings: Readonly<Record<string, PluginSettingValue | undefined>>;
}

/** See {@link PluginProviderDeclaration.models}. */
export type PluginProviderModelCatalogScope = "host" | "workspace";

/** See {@link PluginProviderDeclaration.completedTurnDisplay}. */
export type PluginProviderCompletedTurnDisplay = "collapse" | "flat";

/** See {@link PluginProviderDeclaration.experimental_activeTurnDisplay}. */
export type PluginProviderActiveTurnDisplay = "rows" | "rollup";

/**
 * One cold-cache fallback model. The provider's live `model/list` result is
 * the only real model source; this list stands in only while no probe has
 * completed, or when a probe fails transiently, so the picker is not empty.
 * `id` is the wire model id the bridge receives.
 */
export interface PluginProviderFallbackModel {
  id: string;
  /** Picker display name ("Opus 5 (1M)"). */
  displayName: string;
  description: string;
  /** Reasoning levels this model supports, lowest to highest. Non-empty.
   * `reasoningEffort` is a standard ladder entry or any provider-specific id
   * the bridge accepts back as `reasoningLevel`; `label` names a
   * provider-specific id in the picker. */
  supportedReasoningEfforts: readonly {
    reasoningEffort: PluginProviderReasoningLevel | (string & {});
    label?: string;
    description: string;
  }[];
  /** Must be one of `supportedReasoningEfforts`. */
  defaultReasoningEffort: PluginProviderReasoningLevel | (string & {});
  /** Exactly one entry in the list is the default. */
  isDefault: boolean;
}

/**
 * Which sessionless maintenance requests a provider bridge implements. The
 * server skips the requests a provider does not declare, and clients omit
 * the matching surfaces, without starting the bridge first.
 */
export interface PluginProviderMaintenance {
  /** `provider/health`: host-local readiness, never a network health check. */
  health?: boolean;
  /** `provider/usage`: subscription usage windows. False means usage settings
   * omit the provider. A shared bridge that declares true may still report
   * usage unavailable for one provider id or return no windows. */
  usage?: boolean;
  /** `provider/installation/status` and `provider/installation/run`:
   * host-local installation management. */
  installation?: boolean;
}

/** One provider-native root as a plugin declares it: a path, or a path with options. */
export type PluginProviderNativeRootEntry = ProviderNativeRootInput;

/** Provider-native roots as a plugin declares them, one list per side. */
export type PluginProviderNativeRoots = ProviderNativeRootsInputLike;

/**
 * One provider this plugin contributes to BB's provider registry.
 *
 * Ids are stable public identifiers — thread rows and routes reference them —
 * and are collision-rejected: a declaration whose id matches another plugin's
 * live registration is refused; the first registration wins and no id is
 * reserved ahead of time. Registrations are replaced wholesale on plugin
 * reload, like every other plugin surface.
 *
 * A declaration owns the provider's static metadata and bridge options. The
 * executable implementation is the plugin's own provider bridge: the
 * `experimental_providerBridge` export of the `bb.host` artifact the manifest
 * names (`PROVIDER_BRIDGE_EXPORT_NAME` in the bridge kit), built into the
 * artifact BB ships to hosts. Declaring a provider in a plugin with no
 * `bb.host` entry is refused, because the picker entry would exist and no
 * turn on it could ever run; a `bb.host` entry whose artifact failed to
 * build still stages the declaration so the provider is listed as
 * unavailable.
 */
export interface PluginProviderDeclaration {
  /** Stable provider id: 2–64 characters of lowercase letters, digits, and
   * "-", starting with a letter or digit. Existing ids must never change —
   * threads persist them. */
  id: string;
  /** Picker display name: 1–80 characters, non-blank. */
  displayName: string;
  /**
   * Optional grouping key (same grammar as `id`) for providers that share a
   * family — the ACP agents, for example — so clients can group them without
   * parsing a prefix out of the id. Grouping only: no policy keys on it.
   */
  family?: string;
  /**
   * Optional picker icon: a named host glyph (`"Zap"`) or a plugin-relative
   * path starting with `"./"` (`"./icons/agent.svg"`) — the two forms
   * `bb.branding.icon` takes — or, unlike `bb.branding.icon`, one of this
   * plugin's declared icons by its namespaced glyph (`"<pluginId>/<name>"`,
   * an entry of the manifest's `bb.branding.experimental_icons` map; the
   * plugin id must be this plugin's and the name must be declared, else the
   * plugin fails to load). Paths follow the manifest entry-path escape rules
   * — no leading "/", no ".." segments, no backslashes.
   */
  icon?: string;
  /**
   * Provider-owned static options passed opaquely to this plugin's bridge on
   * every sessionless and session request. Core validates that the value is
   * JSON, but does not interpret its keys. This is intended for immutable
   * launch metadata shared by every host (for example an ACP command spec),
   * not user or machine configuration.
   */
  experimental_bridgeOptions?: Readonly<Record<string, JsonValue>>;
  /**
   * `"always"` (default) lists this provider everywhere. `"installed"` lists it
   * on hosts where its bridge reports it installed. `"linked"` resolves by
   * explicit ID for existing and plugin-created threads, outside discovery.
   */
  experimental_visibility?: "always" | "installed" | "linked";
  /**
   * Where the provider's agent runs. `"host"` (the default) is the plugin's
   * `bb.host` provider bridge on the machine of the thread's environment.
   * `"server"` runs `experimental_serverBridge` in the bb server process: a
   * thread on the provider is created with no environment, needs no machine
   * to start, and keeps working with no daemon connected. A server-placed
   * provider needs no `bb.host` entry.
   */
  experimental_placement?: PluginProviderPlacement;
  /**
   * The in-process bridge of a `"server"`-placed provider. Core calls the
   * factory once per registration with the host object the bridge emits
   * `thread/delta` batches through, and routes the provider's thread
   * commands to the returned handlers. Required when
   * `experimental_placement` is `"server"`, refused otherwise.
   */
  experimental_serverBridge?: PluginServerBridgeFactory;
  /**
   * The sessionless maintenance requests the provider's bridge implements
   * (docs/provider-plugin-api.md §1). Each defaults to false when omitted.
   */
  maintenance?: PluginProviderMaintenance;
  /** Pre-session capability facts (see the declaration tests on
   * {@link PluginProviderCapabilities}). */
  capabilities: PluginProviderCapabilities;
  /** Composer actions this provider supports. No duplicates; may be empty
   * (the universal skills typeahead is implicit). */
  composerActions: readonly PluginProviderComposerAction[];
  /**
   * How the thread timeline shows this provider's turns once they finish.
   * `"collapse"` (the default) folds a finished turn's work into one
   * "Worked for" row and leaves the final answer visible. `"flat"` keeps
   * every row of a finished turn visible, as it was while the turn ran. This
   * is only the provider's default: the user can choose either display for
   * each provider in Settings → Providers or with
   * `bb settings completed-turns`, and that choice wins.
   */
  completedTurnDisplay?: PluginProviderCompletedTurnDisplay;
  /**
   * How the thread timeline shows this provider's turn while it runs.
   * `"rows"` (the default) shows each piece of work as it happens, with
   * consecutive work of one kind bundled into a row the timeline opens.
   * `"rollup"` folds the work since the agent last spoke into one closed
   * row whose title is the row the agent is working on now, so it changes in
   * place as the agent moves on; opening it shows the rows. A finished turn
   * is shown as {@link completedTurnDisplay} says either way.
   */
  experimental_activeTurnDisplay?: PluginProviderActiveTurnDisplay;
  // -------------------------------------------------------------------------
  // Target-state declaration fields (docs/provider-plugin-api.md §1). Each is
  // validated and carried on the normalized declaration; WS2a projects them
  // onto `ProviderInfo` and the surfaces that read per-provider tables today.
  // See docs/api_to_audit.md for what to audit before stabilizing.
  // -------------------------------------------------------------------------
  /** Provider copy for core surfaces ({@link PluginProviderStrings}). */
  strings?: PluginProviderStrings;
  /** Service tiers this provider accepts, as picker options. Non-empty when
   * present, unique ids. Ids are open: `"default"` is the provider's standard
   * tier and every other id is passed to the bridge as `serviceTier`. A
   * `model/list` entry narrows the list with `supportedServiceTiers`. The
   * coarse `capabilities.supportsServiceTier` stays until WS2a stabilizes. */
  serviceTiers?: readonly PluginProviderOptionDescriptor[];
  /** Reasoning levels as picker options with labels, beside the coarse
   * `capabilities.reasoningLevels` ladder (ids only). Non-empty when present,
   * unique ids. WS2a merges the two. */
  reasoningLevels?: readonly PluginProviderOptionDescriptor[];
  /** Extension kinds this provider's bridge may emit, keyed by local name
   * (`[a-z0-9-]+`). The server validates extension payloads against these
   * schemas at ingest and persists a `provider/unhandled` on a miss. */
  extensionKinds?: Readonly<
    Record<string, PluginProviderExtensionKindDeclaration>
  >;
  /**
   * Cold-cache fallback models ({@link PluginProviderFallbackModel}). The
   * server offers them only while a model probe has not completed or failed
   * transiently; the live `model/list` result always replaces them. Ids must
   * be unique and exactly one entry must be the default.
   */
  models?: {
    /**
     * Optional: a provider that only declares a catalog `scope` needs no
     * fallback list, and an omitted list reads as no fallbacks at all.
     */
    fallback?: readonly PluginProviderFallbackModel[];
    /**
     * How far one `model/list` answer travels. `"host"` means the catalog is
     * the same everywhere on a machine — the bridge answers from account or
     * agent state and ignores the workspace path — so bb probes once per host
     * and reuses the answer for every environment on it. `"workspace"` (the
     * default) means project configuration can change the answer, so bb
     * probes per workspace and sends the path.
     *
     * Declaring `"host"` wrongly is a stale catalog in a workspace that
     * configured its own models; declaring `"workspace"` wrongly costs a
     * redundant probe. The default is therefore the safe one.
     */
    scope?: PluginProviderModelCatalogScope;
  };
  /**
   * Daemon environment variables this provider's bridge may read. Provider
   * processes are spawned with every inherited `BB_*` variable stripped, so a
   * bridge that honors an operator override (a CLI path, say) names it here
   * and the daemon forwards exactly those variables. Names are
   * `[A-Z_][A-Z0-9_]*`, at most 32.
   */
  env?: {
    passthrough: readonly string[];
  };
  /**
   * Directories this provider's agent reads its own skills from, relative to
   * the target host's home directory (`user`) or to the workspace
   * (`project`). An agent with skills of its own — an ACP agent pointed at
   * `.cursor/skills`, say — names them here so bb can list them beside its
   * own; core never guesses a provider's skill layout. Paths are relative
   * and may not contain dot segments; each side holds at most 32 roots. One
   * declaration is global, so a directory only one host can name (an agent's
   * settings-configured skills directory, say) is not declared here but
   * resolved on that host (`experimental_resolvesNativeRoots`).
   */
  experimental_nativeSkillRoots?: PluginProviderNativeRoots;
  /**
   * Directories this provider's agent reads its own slash commands from —
   * flat directories of `*.md` prompt files (`.claude/commands`, say) — in
   * the same two-sided shape as `experimental_nativeSkillRoots`. bb offers
   * them in the composer beside the agent's skills.
   */
  experimental_nativeCommandRoots?: PluginProviderNativeRoots;
  /**
   * This plugin's `bb.host` entry implements
   * `experimental_nativeRootsHostContract` (`@get-bb/plugin-sdk/host`): core
   * calls `resolveNativeRoots({ cwd })` on the workspace host when it lists
   * commands or skills, and scans what comes back beside the declared roots.
   * This is where a provider's host-only knowledge goes — a config-moved
   * directory, an installed vendor plugin, a config-file entry — including
   * project-scoped entries, which a global declaration cannot carry.
   */
  experimental_resolvesNativeRoots?: boolean;
  /**
   * Internal to bb's own provider plugins; not part of the plugin API, and it
   * may change or disappear in any release. When true, the first-run setup
   * guide runs this provider's sign-in in its guided panel, which reads the
   * sign-in link and code from the provider's login output. Otherwise the
   * guide opens the provider's sign-in terminal in the row. Defaults to false.
   */
  internal_DO_NOT_USE_guidedSignIn?: boolean;
  /**
   * Derive this provider's opaque per-command options. Called synchronously
   * by the server for every session and turn command on a thread of this
   * provider, with the command's {@link PluginProviderOptionsContext}; the
   * returned JSON object reaches this plugin's bridge as
   * `options.providerOptions`, merged over `experimental_bridgeOptions`. Core
   * never interprets its keys — this is where a provider's own knobs (memory,
   * native subagents, a native plan flag) travel instead of on the shared
   * execution contract. A throw fails the command with the plugin named, so
   * a buggy hook cannot silently run a turn with default knobs. Must be fast:
   * it sits on the turn-submit path.
   */
  deriveProviderOptions?: (
    context: PluginProviderOptionsContext,
  ) => Readonly<Record<string, JsonValue>>;
}

export interface PluginAgents {
  /**
   * Select this plugin's statically registered tools and manifest skills for
   * each thread/session resolution, with optional dynamic instructions. The
   * callback is synchronous and runs at `thread.start` / `turn.submit`; it
   * never rebuilds registrations. Exactly one callback may be registered per
   * factory execution. A throw, malformed result, duplicate id, unknown id,
   * or more than 256 tool/skill ids fails closed for this plugin only.
   *
   * Tools take effect when the provider session is next started or resumed;
   * an already-running session is not hot-mutated. Instructions follow the
   * same boundary: a live provider session keeps the instructions it was
   * constructed with, and a changed selection applies when the session is
   * next constructed. Skill changes follow BB's environment runtime policy:
   * a busy runtime keeps its current catalog until a safe relaunch. Side chats
   * are ordinary plugin-owned forks here — read `origin` to detect them — and
   * their returned tool, skill, and dynamic-instruction selections apply at the
   * same boundaries.
   */
  configure(
    provider: (
      context: PluginAgentConfigurationContext,
    ) => PluginAgentConfiguration,
  ): void;
  /**
   * Register a native dynamic tool. `parameters` is either a
   * zod schema (validated per call; execute receives the parsed value) or a
   * plain JSON-schema object (no validation; execute receives the raw
   * arguments as `unknown`). Tool-set changes apply on the NEXT session
   * start — a tool registered mid-session is not hot-added to running
   * provider sessions. A second registration of the same name within this
   * plugin is rejected; a name already registered by another plugin is
   * rejected and surfaced as this plugin's status detail. Recursive local
   * JSON Schema `$ref` chains are rejected because some model providers reject
   * the complete tool list when any one tool contains them.
   */
  registerTool<Schema extends z.ZodType>(
    tool: PluginAgentToolRegistrationBase & {
      parameters: Schema;
      execute(
        params: z.output<Schema>,
        ctx: PluginAgentToolContext,
      ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    },
  ): void;
  registerTool(
    tool: PluginAgentToolRegistrationBase & {
      /** Raw JSON-schema escape hatch; params arrive unvalidated. */
      parameters: Record<string, unknown>;
      execute(
        params: unknown,
        ctx: PluginAgentToolContext,
      ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    },
  ): void;
  /**
   * Contribute a dynamic section appended to thread instructions. The
   * provider runs when a thread's runtime command config is resolved
   * (thread.start / turn.submit); return null to contribute nothing for
   * that resolution. A live provider session keeps the instructions it was
   * constructed with — a changed contribution takes effect when the
   * provider session is next constructed (thread start or resume after a
   * daemon restart, environment switch, or provider restart), never
   * mid-session. Must be synchronous and fast — it sits on the
   * thread-start path. Output longer than 32768 characters is truncated; a
   * throwing provider is logged against the plugin and contributes nothing.
   * A repeated registration within one factory execution is rejected.
   */
  contributeInstructions(
    provider: (ctx: {
      threadId: string;
      projectId: string;
      /**
       * Who else can read them. Left out when that is only the owner of the bb.
       * Experimental: see docs/api_to_audit.md.
       */
      experimental_readers?: import("./people.js").InstructionReaders;
    }) => string | null,
  ): void;
  /**
   * Add HTTP MCP servers to agent sessions. The callback gets the context
   * `configure` gets and returns the servers for that thread, or `null` for
   * none. It is synchronous and runs where `configure` runs (`thread.start`
   * and `turn.submit`), and the result takes effect when the provider session
   * is next constructed: a running session keeps the servers and headers it
   * started with, so a credential in a header must outlive the session.
   * Return the same value for the same thread while nothing changed: some
   * providers rebuild a session whose servers differ on resume.
   *
   * The servers reach providers that run an agent on a machine and whose
   * bridge accepts HTTP MCP servers: Claude Code, Codex, and ACP agents that
   * declare HTTP MCP support. Other providers get nothing, and a provider
   * whose agent runs in the bb server is never asked. Decide per
   * `context.provider.id` which providers to serve.
   *
   * At most 16 servers, with names unique within the result. A name another
   * plugin already contributed for the same session is dropped and logged. A
   * throw or a malformed result contributes nothing for that resolution and
   * is logged against the plugin. One callback per factory execution.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_contributeMcpServers(
    provider: (
      context: PluginAgentConfigurationContext,
    ) => readonly ExperimentalPluginMcpServer[] | null,
  ): void;
  /**
   * Offer tools that differ per thread, such as the tools of the services a
   * thread may use. `list` runs where `configure` runs (`thread.start` and
   * `turn.submit`) with the same context, and its tools join the thread's
   * dynamic tools as if registered with {@link registerTool}: a running
   * session keeps the tools it started with, and bb harness takes a changed
   * list at its next turn. A call of one of them goes to `execute` with the
   * tool's name; bb routes it by the list it last got for that thread.
   *
   * Never both: a tool is not given to an agent session that also gets an MCP
   * server from the same plugin through
   * {@link experimental_contributeMcpServers} (the runtime drops it where the
   * bridge takes HTTP MCP servers), so an agent with its own MCP client uses
   * that and others use these tools.
   *
   * bb sorts the tools by namespace and name, and the namespaces by name, so
   * the same listing gives the same tools in the same order every time.
   *
   * At most 128 tools and 128 namespaces. An entry that breaks a rule, or
   * whose name another plugin's tool or source already uses, is dropped and
   * logged, and so are a namespace another plugin's source already listed and
   * the tools in it; a throw contributes nothing for that resolution. One
   * source per factory execution. Experimental: see docs/api_to_audit.md.
   */
  experimental_registerToolSource(source: ExperimentalPluginToolSource): void;
}

/**
 * Provider registration (docs/provider-plugin-api.md §1). Owns only
 * registration; `bb.agents` keeps `configure`, `registerTool`, and
 * `contributeInstructions`.
 */
export interface PluginProviders {
  /** This host supports passive external-session binding and provider-owned archive. */
  readonly experimental_supportsExternalSessions?: true;
  /**
   * Register an agent provider this plugin contributes (see
   * docs/api_to_audit.md before relying on it). The declaration is validated
   * at call time; the provider joins the server's provider registry when the
   * plugin load commits and then appears in provider listings as exactly one
   * client shape, `ProviderInfo`. Ids are flat and collision-rejected: the
   * first live registration of an id wins, a later one from another plugin
   * fails that plugin's load, and no id is reserved ahead of time. A plugin
   * may register several providers and may re-register after `dispose()` (a
   * settings-driven re-declaration); registrations are replaced wholesale on
   * plugin reload, like every other surface. The disposer removes the
   * registration.
   */
  register(declaration: PluginProviderDeclaration): {
    dispose(): void;
  };
  experimental_contributeEnv(
    providerId: string,
    resolve: (
      context: ExperimentalPluginProviderEnvContext,
    ) =>
      | readonly ExperimentalPluginProviderEnvEntry[]
      | Promise<readonly ExperimentalPluginProviderEnvEntry[]>,
  ): void;
  experimental_contributeEnvHealth(
    providerId: string,
    resolve: (
      context: ExperimentalPluginProviderEnvHealthContext,
    ) =>
      | ExperimentalPluginProviderEnvHealth
      | null
      | Promise<ExperimentalPluginProviderEnvHealth | null>,
  ): void;
}

/**
 * `threadId` and `projectId` are `null` when bb resolves the environment for a
 * provider process that serves no thread, such as model catalog listing.
 */
export interface ExperimentalPluginProviderEnvContext {
  threadId: string | null;
  projectId: string | null;
  hostId: string;
}

export interface ExperimentalPluginProviderEnvEntry {
  name: string;
  value: string | { serverPath: string };
  reason: string;
  /**
   * Record the value in `provider.env-resolved` timeline events. Values are
   * left out by default; set this only for values that are not secret, such
   * as URLs and paths, and never for a value that embeds a credential.
   */
  recordValue?: boolean;
}

export interface ExperimentalPluginProviderEnvHealthContext {
  hostId: string;
}

export interface ExperimentalPluginProviderEnvHealth {
  label: string;
  statusMessage: string;
}

// ---------------------------------------------------------------------------
// Host-rendered UI contributions.
// ---------------------------------------------------------------------------

export type PluginMentionTrigger = "@" | "#" | "$" | "!" | "~";

/** Search context handed to a mention provider. `projectId`/
 * `threadId` are null when the composer has not committed one yet. */
export interface PluginMentionSearchContext {
  trigger: PluginMentionTrigger;
  query: string;
  projectId: string | null;
  threadId: string | null;
  /**
   * Aborts when the search is no longer wanted: the person typed past it and
   * the composer cancelled the request, the 2s time box ran out, or this
   * plugin instance is reloaded, disabled or removed. Pass it to `fetch` or
   * check it between steps; the host ignores whatever a search returns after
   * its signal aborts.
   */
  experimental_signal: AbortSignal;
}

/** One row a mention provider returns from `search`. `id` is the provider's
 * own item id — the host namespaces it before it reaches the wire. */
export interface PluginMentionItem {
  id: string;
  title: string;
  subtitle?: string;
  /**
   * BB icon name: a built-in name, or a name the plugin's app bundle
   * registered with `app.experimental_icons.register()`. Resolved names take
   * precedence over plugin branding in menu rows, composer pills, and sent
   * messages. Omitted or unknown names fall back to plugin branding, then
   * the generic plugin icon.
   */
  icon?: string;
}

/** Agent-only image context resolved with a plugin mention. */
export type ExperimentalPluginMentionImage =
  | { type: "image"; url: string; context?: string }
  | { type: "localImage"; path: string; context?: string };

export interface PluginMentionProviderRegistration {
  /** Unique within this plugin: [a-zA-Z0-9_-]+ (no ":" — the host composes
   * wire item ids as "<providerId>:<itemId>"). */
  id: string;
  /** Section label shown above this provider's rows in the mention menu. */
  label: string;
  /**
   * Composer trigger characters this provider should answer. Omit to use the
   * default `@` mention trigger. Valid triggers are `@`, `#`, `$`, `!`, and `~`.
   */
  triggers?: readonly PluginMentionTrigger[];
  /**
   * `"everyone"` when others than the owner of this bb may use it. The calls it
   * makes to bb have the rights of whoever uses it.
   */
  access?: "everyone";
  /**
   * Runs server-side as the user types after one of this provider's triggers
   * in the composer. Each call is time-boxed (2s) and failure-isolated: a slow
   * or throwing provider contributes an empty list — it can never break the
   * mention menu. A provider runs one search at a time: a query typed while a
   * search is running waits for it, and only the newest waiting query runs.
   * A search still running after its time box keeps the provider out of
   * results until it settles. Stop work when `ctx.experimental_signal` aborts
   * so the next query starts sooner.
   */
  search(
    ctx: PluginMentionSearchContext,
  ): PluginMentionItem[] | Promise<PluginMentionItem[]>;
  /**
   * Resolves one picked item into agent context, called once per unique
   * item at message send time. The returned `context` is attached to the
   * message as an agent-visible (user-hidden) prompt input. Throwing blocks
   * the send with a visible error.
   */
  resolve(itemId: string):
    | {
        context: string;
        experimental_images?: readonly ExperimentalPluginMentionImage[];
      }
    | Promise<{
        context: string;
        experimental_images?: readonly ExperimentalPluginMentionImage[];
      }>;
}

export interface PluginUi {
  /**
   * Block until the user submits or cancels this plugin's form in the
   * thread composer. Inside a native tool's `execute`, calling this answers
   * the tool call at once with a waiting notice and the eventual return value
   * reaches the agent as a message; see {@link PluginAgentToolContext.signal}.
   * The form leaves a timeline row described by `presentation` and
   * `describeSubmission`.
   */
  requestInput(
    request: PluginInteractionRequest,
    options?: { signal?: AbortSignal },
  ): Promise<PluginInteractionResult>;
  /**
   * Register a mention provider for the shipped app's composer.
   * Providers default to the `@` trigger and may opt into `#`, `$`, `!`, or
   * `~` with `triggers`. Items group under `label` in the mention menu; a
   * picked item becomes a `{ kind: "plugin" }` mention resource whose context
   * is resolved once at send time. Multiple providers per plugin; ids must be
   * unique within the plugin.
   */
  registerMentionProvider(provider: PluginMentionProviderRegistration): void;
}

export interface PluginEvents {
  /**
   * Add a thread lifecycle listener. Multiple listeners for the same event are
   * additive and run independently in registration order. Events for a thread
   * that this plugin's own `bb.sdk.threads.spawn` or `bb.sdk.threads.fork`
   * call may have created wait until that call has returned to the plugin,
   * and keep their order. Record the returned thread before your next
   * `await` and its `thread.idle` or `thread.failed` finds the record, even
   * when the turn ends before the call returns.
   */
  on<E extends PluginThreadEventName>(
    event: E,
    handler: PluginThreadEventHandler<E>,
  ): void;
}

// ---------------------------------------------------------------------------
// Server info.
// ---------------------------------------------------------------------------

export interface PluginServerApi {
  /**
   * The operator-configured public app URL from `BB_APP_URL`, or `null` when
   * the operator has not configured one. This value is not bind-gated.
   */
  readonly experimental_appUrl: string | null;

  /**
   * This BB server's own loopback base URL (e.g. "http://127.0.0.1:38886"),
   * which serves the SPA + /api + /ws. For plugins that proxy or relay
   * traffic back to the server itself (e.g. a tunnel). The server trusts no
   * request for coming from loopback: call its API through `bb.sdk`, which
   * signs requests as this plugin, or pass the server's credentials along.
   * Bind-gated like `bb.sdk`: reading it before the server is listening
   * throws, so prefer reading it from handlers, services, and timers.
   */
  readonly loopbackBaseUrl: string;

  /**
   * For plugins that run a gate in front of bb and tunnel what it admits to
   * `loopbackBaseUrl`. The server makes `value` at start. Stamp `header:
   * value` on every request the tunnel forwards: the server then honours the
   * gate's `x-bb-gate-*` verdict on it (`x-bb-gate-auth: session` for the
   * owner's browser, `machine` with `x-bb-gate-machine-id`, or `oauth` with
   * `x-bb-gate-oauth-scope`), and treats a forwarded request without a
   * verdict as signed out. `account` with `x-bb-gate-account-id` is somebody
   * else, and `experimental_tunnelAccounts` says whom the gate may let in that
   * way. On any request without the current value, the
   * server deletes every `x-bb-gate-*` header before routes or plugins see
   * it. Never send the value anywhere but `loopbackBaseUrl`.
   */
  readonly experimental_tunnelMarker: {
    readonly header: string;
    readonly value: string;
  };

  /**
   * For the same plugins: the accounts of the people here other than the
   * owner, and whether an account that nobody here has may come to the join
   * page. Send the list to the gate at every connect and every
   * `people/changed`. The server checks each request itself, so a gate that is
   * late only lets someone knock.
   */
  experimental_tunnelAccounts(): {
    readonly accountIds: readonly string[];
    readonly acceptsJoins: boolean;
  };

  /**
   * This server's data directory — the one holding `config.json`, `bb.db` and
   * `plugins/<id>/`. A plugin cannot compute it: a dev server derives it from
   * its repo root and instance id, so a plugin that guesses `~/.bb` reads the
   * production file while the dev server reads another one.
   *
   * Read-only, for migrating off files bb used to manage, or comparing paths
   * against it. Never write under it: a plugin's own files go in
   * `bb.storage.experimental_directory()`, and its other state in
   * `bb.storage`.
   */
  readonly experimental_dataDir: string;
}

// ---------------------------------------------------------------------------
// AI services.
// ---------------------------------------------------------------------------

/** Options for one `complete` call. */
export interface PluginAiCompleteOptions {
  /**
   * Aborted when bb stops waiting: the task timed out (8 seconds for titles
   * and commit messages) or the request was cancelled. Pass it to `fetch`.
   */
  readonly signal: AbortSignal;
}

/** Options for one `transcribe` call. */
export interface PluginAiTranscribeOptions {
  /** Aborted when bb stops waiting (70 seconds) or the request was cancelled. */
  readonly signal: AbortSignal;
  /**
   * Vocabulary the speaker is likely to use (names, identifiers), for
   * services that accept a transcription prompt; `null` when there is none.
   */
  readonly hint: string | null;
}

/**
 * Whether a service can answer right now. `message` is shown to the user
 * beside the service ("Sign in to your bb account") and should say how to
 * make it ready.
 */
export type PluginAiServiceStatus =
  | { readonly ready: true }
  | { readonly ready: false; readonly message: string };

/**
 * An AI service bb can use for its helper tasks: thread titles and commit
 * messages (`complete`) and voice input (`transcribe`). The user picks a
 * service per task in Settings → AI services or with
 * `bb settings ai-services set`. The functions run in the plugin's server
 * process; a plugin that needs host-local state (a login file, a local model)
 * reaches its own `bb.host` entry through `bb.hosts.experimental_client`.
 *
 * bb owns the prompts and cleans up replies (think blocks, quotes, labels,
 * extra lines), so a service returns the model's text as-is. The plugin owns
 * everything behind the function: which model, which API, any retries.
 * Failure is a rejected promise.
 */
export interface PluginAiServiceDeclaration {
  /**
   * Stable, lowercase id, unique within this plugin. bb identifies a service
   * by plugin id and service id, so another plugin may use the same id.
   * `automatic` and `off` are reserved.
   */
  readonly id: string;
  /** Shown in the picker; 1-64 characters. */
  readonly displayName: string;
  /**
   * Answer one prompt with plain text. Offered for thread titles and commit
   * messages. Declare `complete`, `transcribe`, or both.
   */
  readonly complete?: (
    prompt: string,
    options: PluginAiCompleteOptions,
  ) => Promise<string>;
  /** Transcribe recorded speech to text. Offered for voice input. */
  readonly transcribe?: (
    audio: File,
    options: PluginAiTranscribeOptions,
  ) => Promise<string>;
  /**
   * Report whether the service can answer. bb calls it for the picker's
   * status line and to decide whether Automatic skips the service and
   * whether the microphone shows; results are cached for a few seconds.
   * Omit it when the service is always ready.
   */
  readonly status?: () => Promise<PluginAiServiceStatus>;
}

export interface PluginAiServices {
  /**
   * Register an AI service. Call during the factory; the registration lands
   * when the plugin load commits and is removed on reload or disable. Throws
   * when this plugin already registered the id.
   */
  register(declaration: PluginAiServiceDeclaration): { dispose(): void };
}

// ---------------------------------------------------------------------------
// Host control plane.
// ---------------------------------------------------------------------------

export interface PluginSharedPortTunnelIdentity {
  /** Gate routing label assigned to this machine. */
  label: string;
  /** Gate apex without a scheme, e.g. "getbb.app". */
  baseDomain: string;
}

export interface PluginHosts {
  /** Create the owning plugin's typed client for its singular `bb.host` entry. */
  experimental_client<
    Contract extends PluginRpcContract,
    Signals extends ExperimentalHostSignals = {},
  >(args: {
    contract: Contract;
    experimental_signals?: Signals;
  }): ExperimentalHostClient<Contract, Signals>;

  /**
   * Ensure this enrolled host has a gate label and return its read-only public
   * identity. The daemon chooses the trusted gate and desired label; plugins
   * cannot influence either credential-bearing destination.
   */
  ensureSharedPortTunnel(
    hostId: string,
  ): Promise<PluginSharedPortTunnelIdentity>;

  /**
   * Replace this plugin's desired shared-loopback ports for one host. The
   * server aggregates declarations, owns generations, and delivers the
   * resulting set to that host's daemon. When an enrolled host is offline,
   * the server retains the declaration and delivers it on the next
   * credentialed daemon session. A connected daemon that reports no machine
   * credential is rejected. Tunnel identity is deliberately not accepted
   * here: it is owned by the daemon's trusted enrollment.
   */
  declareSharedPorts(hostId: string, ports: readonly number[]): void;
}

// ---------------------------------------------------------------------------
// Status + the API root.
// ---------------------------------------------------------------------------

export interface PluginStatusApi {
  /**
   * Mark this plugin `needs-configuration` instead of failing — e.g. a
   * factory or service that finds no API key configured. `bb plugin list`
   * shows the message; the plugin's page shows it only when the plugin has no
   * settings, and otherwise links to its settings instead. Cleared on the next
   * load. Saving settings that change a value reloads a plugin in this state,
   * so the factory runs again with the new values; without settings, the
   * user reloads it from the plugin's page or with `bb plugin reload <id>`.
   */
  needsConfiguration(message: string): void;
}

/**
 * The BB SDK bound to one plugin (`bb.sdk`). `threads.getPluginMetadata`,
 * `threads.experimental_listPluginMetadata` and `threads.updatePluginMetadata`
 * default `pluginId` to that plugin's id. An
 * explicit `pluginId` must be a plugin id (lowercase letters, digits, and
 * dashes) or the request fails with HTTP 400. A `pluginMetadata` seed or a
 * `set` that is over 256 KiB on its own rejects before any request is sent. A
 * patch whose merged namespace would exceed 256 KiB fails with HTTP 413 and
 * leaves the namespace unchanged. `environments.experimental_create` with
 * `hold: "plugin"` always holds the environment for the calling plugin.
 */
export type PluginBbSdk = Omit<BbSdk, "threads" | "environments"> & {
  environments: Omit<BbSdk["environments"], "experimental_create"> & {
    experimental_create(
      args:
        | Extract<EnvironmentCreateArgs, { hold: "user" }>
        | Omit<Extract<EnvironmentCreateArgs, { hold: "plugin" }>, "pluginId">,
    ): Promise<EnvironmentCreateResult>;
  };
  threads: Omit<
    BbSdk["threads"],
    | "getPluginMetadata"
    | "updatePluginMetadata"
    | "experimental_listPluginMetadata"
  > & {
    getPluginMetadata(
      args: Omit<ThreadPluginMetadataArgs, "pluginId"> & { pluginId?: string },
    ): Promise<ThreadPluginMetadataResult>;
    experimental_listPluginMetadata(
      args: Omit<PluginThreadMetadataListArgs, "pluginId"> & {
        pluginId?: string;
      },
    ): Promise<PluginThreadMetadataListResult>;
    updatePluginMetadata(
      args: Omit<ThreadPluginMetadataUpdateArgs, "pluginId"> & {
        pluginId?: string;
      },
    ): Promise<ThreadPluginMetadataResult>;
  };
};

/**
 * The API object handed to a plugin's factory. Implemented by
 * the BB server; this contract is what plugin `server.ts` files compile
 * against.
 */
export interface BbPluginApi {
  /** Internal: counts one meaningful use of a first-party plugin's UI. */
  internal_DO_NOT_USE_recordPluginUse(): void;
  /** Internal: the shells behind bb's terminals, for the plugin that lists them. */
  readonly internal_DO_NOT_USE_terminalShells: import("./terminals.js").TerminalShells;
  /** Internal: who uses this bb. `People` from `@get-bb/plugin` is the way to it. */
  readonly internal_DO_NOT_USE_people: import("./people.js").People;
  /** Internal: opens this plugin's tables in bb's database. `@get-bb/plugin/bb-only/tables` has its type. */
  readonly internal_DO_NOT_USE_database: object;
  /** Internal: runs a listener inside the transaction that changes a thread. */
  internal_DO_NOT_USE_onThreadWrite(
    event: string,
    listener: (payload: unknown) => unknown,
  ): () => void;
  /** The plugin's own id (namespaces storage, routes, commands). */
  readonly pluginId: string;
  /** Leveled, plugin-scoped logger. */
  readonly log: PluginLogger;
  /** Declarative settings. */
  readonly settings: PluginSettings;
  /** Namespaced KV + per-plugin database. */
  readonly storage: PluginStorage;
  /** HTTP routes under /api/v1/plugins/<id>/http/*. */
  readonly http: PluginHttp;
  /** RPC methods under /api/v1/plugins/<id>/rpc/<method>. */
  readonly rpc: PluginRpc;
  /** Ephemeral push to connected frontends. */
  readonly realtime: PluginRealtime;
  /** Long-lived services + cron schedules. */
  readonly background: PluginBackground;
  /** Agent-facing `bb` CLI subcommand. */
  readonly cli: PluginCli;
  /** Per-turn agent context contributions. */
  readonly agents: PluginAgents;
  /** Agent provider registration (docs/provider-plugin-api.md §1). */
  readonly providers: PluginProviders;
  /** Host-rendered UI contributions. */
  readonly ui: PluginUi;
  /**
   * Additive plugin lifecycle listeners. Announcements core
   * makes: a handler's return value is ignored.
   */
  readonly events: PluginEvents;
  /**
   * Questions core asks and acts on the answer to. Today: the dispatch
   * checkpoint messages pass through on their way to a provider (a user's
   * Send-now bypasses it by design), which a handler may let go, queue with a
   * reason, or refuse.
   */
  readonly experimental_hooks: PluginHooks;
  /**
   * Environment targets: places a thread can run that this plugin
   * provisions. Experimental: see
   * docs/api_to_audit.md.
   */
  readonly experimental_environments: PluginEnvironments;
  /** Machine providers provision execution machines. Experimental: see docs/api_to_audit.md. */
  readonly experimental_machines: PluginMachines;
  readonly experimental_serverAccess: PluginServerAccess;
  /** Plugin-reported status (needs-configuration). */
  readonly status: PluginStatusApi;
  /** Read-only facts about the running server (loopback base URL). */
  readonly server: PluginServerApi;
  /** Server-to-daemon host control-plane declarations. */
  readonly hosts: PluginHosts;
  /**
   * AI services this plugin offers for bb's helper tasks: thread titles,
   * commit messages, and voice input.
   */
  readonly experimental_aiServices: PluginAiServices;
  /**
   * Whether the bb experiment `key` is on (Settings → Experiments,
   * `bb settings experiment <key>`). False for a key this bb does not know.
   * Read it in the factory to decide what to register: bb reloads the plugin
   * when the value of a key its factory read changes, so a plugin that
   * registers nothing while its experiment is off needs no listener.
   * Experimental: see docs/api_to_audit.md.
   */
  experimental_experiment(key: string): boolean;
  /**
   * The full BB SDK, bound to this server over loopback.
   * Bind-gated: reading this before the host binds the SDK throws. The real
   * server binds it before loading plugins, so it is available from the
   * moment factories run there — but isolated harnesses may not, so prefer
   * using it from handlers, services, and timers for portability.
   * `threads.spawn` and `threads.fork` default `origin` to "plugin", and for
   * that origin `originPluginId` is always this plugin's id.
   * Seeding `pluginMetadata` always attributes the new thread to this plugin,
   * overriding an explicit `origin` or `originPluginId`.
   */
  readonly sdk: PluginBbSdk;
  /**
   * Register cleanup to run on reload/disable/shutdown. Hooks run LIFO.
   * The sanctioned place to clear timers and close connections.
   */
  onDispose(hook: () => void | Promise<void>): void;
  /**
   * Run a handler once, right after this plugin is installed and its server
   * entry has loaded: for example to pick its own sidebar slots with
   * `bb.sdk.system.uiPreferences`. It does not run on update, reload,
   * enable, or server restart, nor for bb's bundled plugins; reinstalling
   * after removal runs it again. Register it while the entry loads. A
   * handler that throws is logged and the install still succeeds; the
   * install waits at most 30 seconds for handlers to finish.
   */
  onInstall(handler: () => void | Promise<void>): void;
}
