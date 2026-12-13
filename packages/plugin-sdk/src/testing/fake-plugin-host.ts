import { createContextRuntime } from "../internal/context-runtime.js";
import { readTags } from "../internal/read-tags.js";
import { createWatch } from "../internal/stream-owner.js";
import type { definePlugin } from "../next.js";
import { testApply, testProducts } from "../injection.js";
import { createProducts } from "../internal/thread-service.js";
import { experimental_PluginRpcCallError } from "../rpc-contract.js";
import {
  rpcInvalidationTags,
  rpcResponseTags,
  type ContractTagDeclarations,
} from "../internal/rpc-tags.js";
import {
  canonicalPluginReadInput,
  deepFreezePluginMetadata,
  validatePluginMetadata,
} from "@bb/domain";
import {
  environmentCompositionSchema,
  validateServerAccessProviderDeclaration,
  type NormalizedPluginEnvironmentComposition,
  adoptHttpRouteResponse,
  aiServiceAlreadyRegisteredMessage,
  pluginHookAlreadyRegisteredMessage,
  coerceStoredPluginSettingValue,
  enforcePluginCliOutputLimit,
  pluginCliFailureResult,
  isStandardSchema,
  storePluginHook,
  validatePluginEnvironmentProviderDeclaration,
  type AnyPluginEnvironmentProviderDeclaration,
  validatePluginMachineProviderDeclaration,
  type NormalizedPluginEnvironmentProvider,
  type NormalizedPluginMachineProvider,
  KV_VALUE_MAX_BYTES,
  normalizeAgentToolRegistration,
  normalizeCliRegistration,
  normalizeHttpRouteRegistration,
  normalizeInteractionRequest,
  normalizeMentionProviderRegistration,
  normalizePluginAgentConfiguration,
  normalizePluginMcpServers,
  normalizePluginSourceTools,
  normalizePluginToolSourceRegistration,
  type NormalizedPluginMcpServer,
  type NormalizedPluginSourceTool,
  type NormalizedPluginSourceToolNamespace,
  type NormalizedPluginToolSource,
  normalizeRealtimePayload,
  normalizeRpcJsonResult,
  readPluginRpcRefusal,
  normalizeRpcRegistration,
  publishRpcMethod,
  normalizeWebSocketRouteRegistration,
  pluginCliCollisionWarning,
  providerAlreadyRegisteredMessage,
  providerDeclarationIconRefusal,
  providerIconRefusalMessage,
  providerWithoutBridgeMessage,
  registerSettingDescriptors,
  runPluginStorageMigrations,
  undeclaredIconProblem,
  createBackgroundRegistrar,
  validatePluginAiServiceDeclaration,
  validatePluginProviderDeclaration,
  validatePluginProviderEnvEntries,
  validateProviderEnvContribution,
  validateRpcValue,
  validateSettingsUpdate,
  type NormalizedPluginProviderDeclaration,
} from "../internal/host-policy.js";
import type { MachineBootstrapApi } from "../machine-bootstrap.js";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { CronExpressionParser } from "cron-parser";
import { Hono, type Context } from "hono";
import type {
  BbPluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
  PluginRowPresentation,
  PluginAgentToolResult,
  PluginAgents,
  PluginCli,
  PluginCliCommandInfo,
  PluginCliContext,
  PluginCliExecutionResult,
  PluginCliResult,
  PluginHookHandler,
  PluginEnvironments,
  PluginMachines,
  PluginHookName,
  PluginHooks,
  PluginEvents,
  ExperimentalPluginHttpCaller,
  PluginHttp,
  PluginHttpAuthMode,
  PluginHttpHandler,
  PluginHosts,
  PluginSharedPortTunnelIdentity,
  PluginInteractionRequest,
  PluginInteractionResult,
  PluginKvStorage,
  PluginLogger,
  PluginMentionItem,
  PluginMentionProviderRegistration,
  PluginMentionSearchContext,
  PluginMentionTrigger,
  PluginAiServiceDeclaration,
  PluginAiServices,
  PluginProviderDeclaration,
  ExperimentalPluginProviderEnvContext,
  ExperimentalPluginMcpServer,
  ExperimentalPluginProviderEnvEntry,
  ExperimentalPluginProviderEnvHealth,
  ExperimentalPluginProviderEnvHealthContext,
  ExperimentalPluginWebSocket,
  ExperimentalPluginWebSocketHandler,
  ExperimentalPluginWebSocketHandlers,
  PluginProviders,
  PluginRealtime,
  PluginRpc,
  PluginServerApi,
  PluginSettingDescriptors,
  PluginSettingValue,
  PluginSettings,
  PluginSettingsValues,
  PluginStatusApi,
  PluginStorage,
  PluginThreadEventHandler,
  PluginThreadEventName,
  PluginThreadEventPayloads,
  PluginThreadSettledEvent,
  PluginUi,
  PluginRpcError,
  ExperimentalPluginRpcCaller,
  ExperimentalPluginRpcUser,
  ExperimentalPluginRpcHandlerContext,
  StandardSchemaV1,
  JsonValue,
} from "@get-bb/plugin-sdk";
import {
  createFakeSdk,
  type FakeSdkHarness,
  type FakeSdkOverrides,
} from "./fake-sdk.js";
import {
  createThreadEventGate,
  threadOfEvent,
} from "../internal/thread-event-gate.js";

/**
 * `createFakePluginHost` — an in-process stand-in for the BB server's plugin
 * runtime (apps/server/src/services/plugins/plugin-api.ts), for unit-testing
 * a plugin's `server.ts` without a server. `bb` satisfies {@link BbPluginApi};
 * `harness` drives and inspects it.
 *
 * Faithful where a plugin can observe it: registration name validation and
 * error messages, the kv 256KB cap, append-only database migrations, settings
 * read/update semantics (including onChange), schema-validated rpc/cli
 * invocation shapes (strict JSON boundaries, exit-code normalization), `threads.spawn`
 * attribution, atomic reload, and dispose order (services aborted, hooks LIFO,
 * database closed, stale handles throw). New tests can keep host inputs,
 * assertions, and shutdown explicit through `harness.behavior`,
 * `harness.inspection`, and `harness.lifecycle`; direct members remain aliases.
 *
 * Deliberately different from the real host:
 * - storage is process-local: kv in a Map, `storage.database()` one shared
 *   better-sqlite3 handle in a temp directory (same data across calls, like
 *   the host's shared file), `storage.experimental_directory()` a `files`
 *   folder in that temp directory rather than under `server.experimental_dataDir`,
 *   secret settings alongside plain values (no files).
 *   The `bb-fake-plugin-host-*` directory in `os.tmpdir()` is created on
 *   the first `database()` or `experimental_directory()` call and removed
 *   by `dispose()`. A host that is never disposed leaves it behind; add
 *   `@get-bb/plugin-sdk/testing/vitest-global-setup` to Vitest's
 *   `globalSetup`, which removes the whole temp dir sandbox at teardown.
 * - `bb.sdk` is always bound (no listen gate) and every unstubbed method
 *   throws instead of hitting a server.
 * - http auth modes are recorded but not enforced — signature checks and
 *   token handling inside handlers still run.
 * - background services/schedules never run on timers; `harness.runService`
 *   and `harness.runSchedule` invoke them deterministically.
 */

/** Same shape (and name) the real host throws for stale API handles. */
export class PluginContextStaleError extends Error {
  constructor(pluginId: string) {
    super(
      `plugin "${pluginId}" used a stale API handle — it was reloaded or disabled; ` +
        `re-entry happens via a fresh factory call`,
    );
    this.name = "PluginContextStaleError";
  }
}

export type FakeLogLevel = "debug" | "info" | "warn" | "error";

export interface FakeLogEntry {
  level: FakeLogLevel;
  message: string;
}

export interface FakeHttpRouteRecord {
  method: string;
  path: string;
  auth: PluginHttpAuthMode;
  oauthScope: string | null;
  handler: PluginHttpHandler;
}

export interface ExperimentalFakeWebSocketRouteRecord {
  path: string;
  auth: PluginHttpAuthMode;
  handler: ExperimentalPluginWebSocketHandler;
}

export interface ExperimentalFakeWebSocketSession {
  readonly sent: readonly (string | Uint8Array)[];
  readonly closeCalls: readonly {
    code: number | null;
    reason: string | null;
  }[];
  readonly readyState: number;
  receive(data: string | Uint8Array): Promise<void>;
  close(code?: number, reason?: string): Promise<void>;
  error(error: Error): Promise<void>;
}

export interface FakeScheduleRecord {
  name: string;
  cron: string;
  fn: () => void | Promise<void>;
}

export interface FakeServiceRecord {
  name: string;
  start: (signal: AbortSignal) => void | Promise<void>;
}

export interface FakeCliRecord {
  name: string;
  summary: string;
  commands: PluginCliCommandInfo[];
  run: (
    argv: string[],
    ctx: PluginCliContext,
  ) => PluginCliResult | Promise<PluginCliResult>;
}

export interface FakeAgentToolRecord {
  name: string;
  description: string;
  instructions: string | null;
  /**
   * The plugin's declared row presentation, null when it declared none.
   * Parsed by the shared `parsePluginRowPresentation`, so the record
   * holds exactly what the production host stores and a presentation bb
   * rejects is rejected here with the same message.
   */
  presentation: PluginRowPresentation | null;
  /** JSON-schema object the host would send providers. */
  inputSchema: unknown;
  parse(
    input: unknown,
  ): { ok: true; value: unknown } | { ok: false; error: string };
  execute(
    params: unknown,
    ctx: PluginAgentToolContext,
  ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
}

export interface FakeMentionProviderRecord {
  id: string;
  label: string;
  triggers: readonly PluginMentionTrigger[];
  search: (
    ctx: PluginMentionSearchContext,
  ) => PluginMentionItem[] | Promise<PluginMentionItem[]>;
  resolve: PluginMentionProviderRegistration["resolve"];
}

export interface FakeRealtimeSignal {
  channel: string;
  /** JSON-round-tripped, like the WS broadcast; `undefined` → `null`. */
  payload: unknown;
}

export interface ExperimentalFakeHostRpcCall {
  method: string;
  input: unknown;
  hostId: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Everything the plugin registered, exposed raw for assertions. */
export interface FakePluginRegistrations {
  settingsDescriptors: PluginSettingDescriptors;
  httpRoutes: FakeHttpRouteRecord[];
  websocketRoutes: ExperimentalFakeWebSocketRouteRecord[];
  experimental_publishedRpcMethods: Array<
    NonNullable<ReturnType<typeof publishRpcMethod>>
  >;
  rpcMethods: string[];
  services: FakeServiceRecord[];
  schedules: FakeScheduleRecord[];
  cli: FakeCliRecord | null;
  agentTools: FakeAgentToolRecord[];
  /** Provider from bb.agents.configure, or null when none registered. */
  agentConfigurationProvider:
    | ((context: PluginAgentConfigurationContext) => PluginAgentConfiguration)
    | null;
  /** Provider from contributeInstructions, or null when none registered. */
  instructionProvider:
    | ((ctx: { threadId: string; projectId: string }) => string | null)
    | null;
  /** Provider from experimental_contributeMcpServers, or null when none
   * registered. */
  experimental_mcpServersProvider:
    | ((
        context: PluginAgentConfigurationContext,
      ) => readonly ExperimentalPluginMcpServer[] | null)
    | null;
  threadEventHandlers: Record<PluginThreadEventName, number>;
  /** The handler registered per hook by `bb.experimental_hooks.on`. */
  hooks: {
    [K in PluginHookName]: PluginHookHandler<K> | null;
  };
  environmentCompositions: ReadonlyMap<
    string,
    NormalizedPluginEnvironmentComposition
  >;
  environmentProviders: ReadonlyMap<
    string,
    NormalizedPluginEnvironmentProvider
  >;
  machineProviders: ReadonlyMap<string, NormalizedPluginMachineProvider>;
  serverAccessProviders: ReadonlyMap<
    string,
    import("../backend-contract.js").ServerAccessProviderDeclaration
  >;
  mentionProviders: FakeMentionProviderRecord[];
  /** Live provider registrations from `bb.providers.register`
   * (normalized declarations, registration order; dispose removes). */
  providerRegistrations: NormalizedPluginProviderDeclaration[];
  providerEnvResolvers: ReadonlyMap<
    string,
    (
      context: ExperimentalPluginProviderEnvContext,
    ) =>
      | Promise<readonly ExperimentalPluginProviderEnvEntry[]>
      | readonly ExperimentalPluginProviderEnvEntry[]
  >;
  providerEnvHealthResolvers: ReadonlyMap<
    string,
    (
      context: ExperimentalPluginProviderEnvHealthContext,
    ) =>
      | ExperimentalPluginProviderEnvHealth
      | null
      | Promise<ExperimentalPluginProviderEnvHealth | null>
  >;
  /** Live AI-service registrations from `experimental_aiServices.register`
   * (normalized declarations, registration order; dispose removes). */
  aiServiceRegistrations: PluginAiServiceDeclaration[];
}

/** Read-only state for assertions after a plugin registers or handles work. */
export interface FakePluginInspectionState {
  readonly pluginId: string;
  /** Every `bb.log` line, in order. */
  readonly logEntries: FakeLogEntry[];
  /**
   * Call `listener` on every `bb.rpc.experimental_invalidate` and
   * `experimental_invalidateAll`; returns the unsubscribe function.
   */
  experimental_onRpcInvalidation(listener: () => void): () => void;
  /**
   * The tags of every `bb.rpc.experimental_invalidate`, in order; `null`
   * records an `experimental_invalidateAll`.
   */
  readonly experimental_rpcInvalidations: (readonly string[] | null)[];
  /** Every `bb.realtime.publish`, payload normalized like the wire. */
  readonly realtimeSignals: FakeRealtimeSignal[];
  /** Every `bb.status.needsConfiguration` message, in order. */
  readonly needsConfigurationMessages: string[];
  /**
   * How many times the plugin called
   * `bb.experimental_hooks.recheck()` — the wake it asks core for when a
   * condition its own waits depend on has changed.
   */
  readonly recheckCount: number;
  /** Recorded `bb.sdk` calls + stub control. */
  readonly sdk: FakeSdkHarness;
  readonly registrations: FakePluginRegistrations;
  readonly sharedPortDeclarations: Array<{
    hostId: string;
    ports: number[];
  }>;
  /** Calls made through bb.hosts.experimental_client, after input validation. */
  readonly experimental_hostRpcCalls: readonly ExperimentalFakeHostRpcCall[];
  readonly pendingInteractions: readonly (PluginInteractionRequest & {
    id: string;
  })[];
}

/** Deterministic inputs that stand in for behavior normally driven by BB. */
export interface FakePluginBehaviorDrivers {
  /** Deliver an unexpected host-worker exit to every registered client. */
  experimental_emitHostWorkerExit(hostId: string): Promise<void>;
  /** Deliver a host signal through its registered payload schema. */
  experimental_emitHostSignal(
    hostId: string,
    signal: string,
    payload: unknown,
  ): Promise<void>;
  submitInteraction(id: string, value: JsonValue): void;
  cancelInteraction(id: string): void;
  /**
   * Apply a settings update the way the host's settings save does:
   * validate against the declared descriptors (`null` unsets), store, and
   * fire `onChange` listeners when effective values changed. Throws on
   * unknown keys or wrong value types.
   */
  setSettings(values: Record<string, PluginSettingValue | null>): Promise<void>;
  /**
   * Invoke a registered rpc method with host semantics: input/output schemas,
   * strict JSON result normalization, and structured failure codes. Rejects
   * with the same message/code/issues the frontend client surfaces. The
   * handler sees `options.experimental_caller` as its caller, `{ kind:
   * "client" }` by default; pass `{ kind: "plugin", pluginId }` to act as
   * another plugin calling through `bb.sdk.plugins.callRpc`. The handler
   * sees `options.experimental_user`, `{ id: "usr_fake_owner" }` by default,
   * as the user the call acts for. The handler's
   * `experimental_signal` aborts when `options.signal` aborts or the fake
   * host is disposed.
   */
  callRpc(
    method: string,
    input?: unknown,
    options?: {
      experimental_caller?: ExperimentalPluginRpcCaller;
      experimental_user?: ExperimentalPluginRpcUser;
      signal?: AbortSignal;
    },
  ): Promise<unknown>;
  /**
   * Start a client watch of one read, as the first client of a watched read
   * does: runs the method's `experimental_whileWatched` producer. The returned
   * function releases one viewer; the last release aborts the producer. Disposing the
   * plugin aborts every watch still running.
   */
  experimental_watchRpc(
    method: string,
    read: { input: JsonValue } | { key: string },
  ): () => void;
  /**
   * Invoke the plugin's CLI command with host semantics: the result's
   * exitCode must be a number, stdout/stderr default to "", and a throwing
   * run() becomes `{ exitCode: 1, stderr: "bb <name> failed: …" }`.
   */
  runCli(
    argv: string[],
    ctx?: PluginCliContext,
  ): Promise<PluginCliExecutionResult>;
  /**
   * Dispatch a request to a registered `bb.http` route (exact method+path
   * match, like the host's V1 router) through a real Hono context. Auth
   * modes are not enforced. A throwing handler yields the host's 500
   * `{ ok: false, error: "plugin route failed: …" }` response.
   */
  fetchHttp(
    method: string,
    path: string,
    init?: RequestInit & { experimental_caller?: ExperimentalPluginHttpCaller },
  ): Promise<Response>;
  /** Open and drive an exact-match `bb.http.experimental_websocket` route. */
  experimental_openWebSocket(
    path: string,
    init?: RequestInit,
  ): Promise<ExperimentalFakeWebSocketSession>;
  /**
   * Start a registered background service once, deterministically. `done`
   * settles when `start` returns; abort `controller` to signal shutdown.
   * A thrown NeedsConfigurationError (matched by name, like the host) is
   * recorded via needsConfiguration and resolves `done`; other errors
   * reject it.
   */
  runService(name: string): {
    controller: AbortController;
    done: Promise<void>;
  };
  /** Run a registered schedule's function once (no timers, no cron sweep). */
  runSchedule(name: string): Promise<void>;
  /**
   * Deliver a thread lifecycle event to every `bb.events.on` handler. Handlers run
   * sequentially; errors are caught and logged like the host's
   * fire-and-forget dispatch, and returned for assertions. As on the server,
   * an event for a thread whose `createdAt` is at or after the start of a
   * pending `bb.sdk.threads.spawn` or `bb.sdk.threads.fork` waits until that
   * call has returned to the plugin, and the promise resolves once the
   * handlers have run. `thread.idle`, `thread.failed`, `thread.archived` and
   * `thread.deleted` are followed by their `experimental_thread.settled`
   * event as on the server; `message.cancelled` is not, because the fake has
   * no thread to attach, so emit the `cancelled` outcome directly.
   */
  emitThreadEvent<E extends PluginThreadEventName>(
    event: E,
    payload: PluginThreadEventPayloads[E],
  ): Promise<{ errors: unknown[] }>;
  /**
   * Call a registered agent tool the way a provider tool-call would:
   * arguments go through the tool's parse step (zod-validated for zod
   * registrations; a parse failure throws), then execute. `ctx` fields
   * default to "thread-test"/"project-test"/"call-test" and a fresh signal.
   * A name that is no registered tool goes to the tool source when the last
   * `experimental_resolveToolSource` listed it, as bb routes it.
   */
  callAgentTool(
    name: string,
    input: unknown,
    ctx?: Partial<PluginAgentToolContext>,
  ): Promise<PluginAgentToolResult>;
  /** Evaluate `bb.agents.configure` with production validation/fail-closed
   * semantics. With no callback, every registered tool/declared test skill is
   * selected. The callback receives a copy of `context` whose `pluginMetadata`
   * is a validated, deep-frozen clone; invalid metadata rejects instead of
   * reaching the callback. Callback failures are logged and return empty
   * selections. */
  resolveAgentConfiguration(context: PluginAgentConfigurationContext): Promise<{
    tools: FakeAgentToolRecord[];
    skills: string[];
    instructions: string | null;
  }>;
  /** Evaluate `bb.agents.experimental_contributeMcpServers` with production
   * validation: a route becomes `{ serverPath }` under this plugin's HTTP
   * prefix, as the server hands it to a machine. With no callback, a throw or
   * a malformed result the answer is `[]`, and failures are logged. The
   * callback receives `pluginMetadata` as `resolveAgentConfiguration` does. */
  experimental_resolveMcpServers(
    context: PluginAgentConfigurationContext,
  ): Promise<NormalizedPluginMcpServer[]>;
  /** Evaluate `bb.agents.experimental_registerToolSource`'s `list` with
   * production validation and order: entries that break a rule are left out
   * and logged; with no source, a throw or a malformed result the answer is
   * empty. The listed names become callable with `callAgentTool`. */
  experimental_resolveToolSource(
    context: PluginAgentConfigurationContext,
  ): Promise<{
    tools: NormalizedPluginSourceTool[];
    namespaces: NormalizedPluginSourceToolNamespace[];
  }>;
  resolveProviderEnv(
    providerId: string,
    context: ExperimentalPluginProviderEnvContext,
  ): Promise<ExperimentalPluginProviderEnvEntry[]>;
  resolveProviderEnvHealth(
    providerId: string,
    context: ExperimentalPluginProviderEnvHealthContext,
  ): Promise<ExperimentalPluginProviderEnvHealth | null>;
}

/** Reload/shutdown controls, kept separate from behavior and inspection. */
export interface FakePluginLifecycleControls {
  /**
   * Load a replacement against the same persisted settings, kv, and database.
   * The current host remains live when the factory throws; on success its
   * services/hooks are disposed and the returned host becomes current.
   */
  reload(
    factory: (bb: BbPluginApi) => void | Promise<void>,
  ): Promise<FakePluginHost>;
  /**
   * Dispose like a host reload/disable: abort services started via
   * runService, run onDispose hooks LIFO (isolated), close database handles,
   * then poison the `bb` handle (further use throws
   * PluginContextStaleError). Idempotent.
   */
  dispose(): Promise<void>;
  /**
   * Run every handler registered with `bb.onInstall`, in
   * registration order, as bb does right after a fresh install. A handler
   * that throws is logged at warn level and the rest still run.
   */
  install(): Promise<void>;
}

/**
 * Complete fake-host harness. Direct members are retained for compatibility;
 * the named views make intent explicit in new tests.
 */
export interface FakePluginHarness
  extends
    FakePluginInspectionState,
    FakePluginBehaviorDrivers,
    FakePluginLifecycleControls {
  readonly behavior: FakePluginBehaviorDrivers;
  readonly inspection: FakePluginInspectionState;
  readonly lifecycle: FakePluginLifecycleControls;
}

export interface CreateFakePluginHostOptions {
  /**
   * The bb experiments that are on, as `bb.experimental_experiment` answers.
   * Defaults to none.
   */
  experiments?: readonly string[];
  machineBootstrap?: MachineBootstrapApi;
  machineResource?: (hostId: string) => Promise<JsonValue | null>;
  /** Defaults to "test-plugin". */
  pluginId?: string;
  /**
   * Value served by `bb.server.experimental_appUrl`. Defaults to `null`.
   */
  appUrl?: string | null;
  /**
   * Value served by `bb.server.loopbackBaseUrl` (always bound here, like
   * `bb.sdk`). Defaults to "http://127.0.0.1:38886".
   */
  loopbackBaseUrl?: string;
  /**
   * Value served by `bb.server.experimental_dataDir`. Defaults to
   * "/tmp/bb-fake-data-dir".
   */
  dataDir?: string;
  /**
   * Pre-seeded stored settings values (as if saved before this load) —
   * including secret ones, which the fake keeps in memory instead of
   * files. Values with the wrong type for their descriptor fall back to
   * the descriptor default on read, like the host.
   */
  settings?: Record<string, PluginSettingValue>;
  /** Initial `bb.sdk` stubs; extend later via `harness.sdk.stub`. */
  sdk?: FakeSdkOverrides;
  /** Static manifest skill ids available to configure() in this fake host. */
  agentSkillIds?: readonly string[];
  /** Read-only identities returned by bb.hosts.ensureSharedPortTunnel. */
  sharedPortTunnelIdentities?: Record<string, PluginSharedPortTunnelIdentity>;
  /**
   * Whether the plugin's manifest declares a `bb.host` entry. Production
   * refuses `bb.providers.register` without one (the provider would have no
   * bridge to run on); the fake applies the same rule. Defaults to true.
   */
  experimental_hostEntry?: boolean;
  /**
   * The icon names the plugin's manifest declares under
   * `bb.branding.experimental_icons`. Production refuses a provider `icon`
   * or a tool `presentation.icon.glyph` that is a namespaced glyph
   * (`"<pluginId>/<name>"`) naming another plugin or a name not declared
   * there; the fake applies the same rule against this list. Defaults to
   * none declared, so every namespaced glyph is refused until the test
   * names the icons the manifest would.
   */
  experimental_declaredIconNames?: readonly string[];
  /** Deterministic stand-in for the targeted daemon host entry. */
  experimental_callHostRpc?: (
    call: ExperimentalFakeHostRpcCall,
  ) => unknown | Promise<unknown>;
}

export interface FakePluginHost {
  bb: BbPluginApi;
  harness: FakePluginHarness;
}

/** Effective typed values: stored value when valid, else the default, else undefined. */
function readSettingsValues(
  descriptors: PluginSettingDescriptors,
  stored: Map<string, PluginSettingValue>,
): Record<string, PluginSettingValue | undefined> {
  const values: Record<string, PluginSettingValue | undefined> = {};
  for (const [key, descriptor] of Object.entries(descriptors)) {
    values[key] = coerceStoredPluginSettingValue(descriptor, stored.get(key));
  }
  return values;
}

// ---------------------------------------------------------------------------

function isNeedsConfigurationError(error: unknown): error is Error {
  return error instanceof Error && error.name === "NeedsConfigurationError";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function jsonRoundTrip(value: unknown, what: string): unknown {
  if (value === undefined) return undefined;
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  if (json === undefined) {
    throw new Error(`${what} is not JSON-serializable`);
  }
  return JSON.parse(json);
}

interface FakeRpcRecord {
  declarations: ContractTagDeclarations<unknown, unknown>;
  publication: ReturnType<typeof publishRpcMethod>;
  inputSchema: StandardSchemaV1;
  outputSchema: StandardSchemaV1;
  handler: (
    input: never,
    context: ExperimentalPluginRpcHandlerContext,
  ) => unknown;
}

type FakeHostWorkerExitSubscription = (event: {
  readonly hostId: string;
}) => void | Promise<void>;

interface FakeHostSignalSubscription {
  signal: string;
  payloadSchema: StandardSchemaV1;
  handler: (event: {
    hostId: string;
    payload: unknown;
  }) => void | Promise<void>;
}

function throwRpcError(error: PluginRpcError): never {
  throw new experimental_PluginRpcCallError(error);
}

interface FakePluginPersistentState {
  kvRows: Map<string, string>;
  storageRoot: string | null;
  storedSettings: Map<string, PluginSettingValue>;
}

const fakeHostDisposers = new WeakMap<
  FakePluginHarness,
  (cleanupStorage: boolean) => Promise<void>
>();

export function createFakePluginHost(
  options: CreateFakePluginHostOptions = {},
): FakePluginHost {
  return createFakePluginHostInternal(options);
}

function createFakePluginHostInternal(
  options: CreateFakePluginHostOptions,
  sharedState?: FakePluginPersistentState,
): FakePluginHost {
  const persistentState =
    sharedState ??
    ({
      kvRows: new Map<string, string>(),
      storageRoot: null,
      storedSettings: new Map<string, PluginSettingValue>(
        Object.entries(options.settings ?? {}),
      ),
    } satisfies FakePluginPersistentState);
  const pluginId = options.pluginId ?? "test-plugin";
  const declaredIconNames = new Set(
    options.experimental_declaredIconNames ?? [],
  );
  const agentSkillIds = [...(options.agentSkillIds ?? [])];
  if (new Set(agentSkillIds).size !== agentSkillIds.length) {
    throw new Error("agentSkillIds must not contain duplicates");
  }
  let invalidated = false;
  let disposed = false;

  function assertLive(): void {
    if (invalidated) throw new PluginContextStaleError(pluginId);
  }

  // --- log ---
  const logEntries: FakeLogEntry[] = [];
  function emitLog(level: FakeLogLevel, message: string): void {
    logEntries.push({ level, message });
  }
  const log: PluginLogger = {
    debug: (message) => emitLog("debug", message),
    info: (message) => emitLog("info", message),
    warn: (message) => emitLog("warn", message),
    error: (message) => emitLog("error", message),
  };

  // --- storage ---
  const kvRows = persistentState.kvRows;
  const kv: PluginKvStorage = {
    async get(key) {
      assertLive();
      const raw = kvRows.get(key);
      if (raw === undefined) return undefined;
      return JSON.parse(raw);
    },
    async set(key, value) {
      assertLive();
      const json = JSON.stringify(value);
      if (json === undefined) {
        throw new Error(`kv value for "${key}" is not JSON-serializable`);
      }
      const bytes = Buffer.byteLength(json, "utf8");
      if (bytes > KV_VALUE_MAX_BYTES) {
        throw new Error(
          `kv value for "${key}" is ${bytes} bytes; the limit is ${KV_VALUE_MAX_BYTES} (256KB). ` +
            `Store large data in storage.database() instead.`,
        );
      }
      kvRows.set(key, json);
    },
    async delete(key) {
      assertLive();
      kvRows.delete(key);
    },
    async list(prefix) {
      assertLive();
      return [...kvRows.keys()]
        .filter((key) => prefix === undefined || key.startsWith(prefix))
        .sort();
    },
  };

  const storageRoot = (): string => {
    persistentState.storageRoot ??= mkdtempSync(
      join(tmpdir(), "bb-fake-plugin-host-"),
    );
    return persistentState.storageRoot;
  };

  // One shared temp-file handle: every database() call sees the same data,
  // like the host's handles over one on-disk file. Like the host, a handle
  // the plugin closed itself is replaced on the next call.
  let databaseHandle: Database.Database | undefined;
  const storage: PluginStorage = {
    kv,
    database() {
      assertLive();
      if (!databaseHandle?.open) {
        databaseHandle = new Database(join(storageRoot(), "data.db"));
        databaseHandle.pragma("auto_vacuum = INCREMENTAL");
        databaseHandle.pragma("journal_mode = WAL");
        databaseHandle.pragma("busy_timeout = 5000");
      }
      return databaseHandle;
    },
    migrate(database, statements) {
      assertLive();
      runPluginStorageMigrations(database, statements);
    },
    experimental_directory() {
      assertLive();
      const directory = join(storageRoot(), "files");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      return directory;
    },
  };

  // --- settings ---
  const settingsDescriptors: PluginSettingDescriptors = {};
  const settingsListeners: Array<
    (
      next: Record<string, PluginSettingValue | undefined>,
      prev: Record<string, PluginSettingValue | undefined>,
    ) => void
  > = [];
  const storedSettings = persistentState.storedSettings;

  async function setSettingsValues(
    values: Record<string, unknown>,
  ): Promise<void> {
    const errors = validateSettingsUpdate(settingsDescriptors, values);
    if (errors.length > 0) {
      throw new Error(errors.join("; "));
    }
    const prev = readSettingsValues(settingsDescriptors, storedSettings);
    for (const [key, value] of Object.entries(values)) {
      if (value === null) storedSettings.delete(key);
      else if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        storedSettings.set(key, value);
      } else {
        throw new Error(`setting "${key}" has an unsupported value`);
      }
    }
    const next = readSettingsValues(settingsDescriptors, storedSettings);
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    for (const listener of settingsListeners) {
      try {
        listener(next, prev);
      } catch (error) {
        emitLog(
          "warn",
          `settings onChange listener failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  const settings: PluginSettings = {
    define(descriptors) {
      assertLive();
      const validated = registerSettingDescriptors(
        settingsDescriptors,
        descriptors as Record<string, unknown>,
      );
      type Values = PluginSettingsValues<typeof descriptors>;
      return {
        async get() {
          assertLive();
          return readSettingsValues(validated, storedSettings) as Values;
        },
        async experimental_set(values) {
          assertLive();
          const rawValues: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(values)) {
            rawValues[key] = value;
          }
          const errors = validateSettingsUpdate(validated, rawValues);
          if (errors.length > 0) {
            throw new Error(errors.join("; "));
          }
          await setSettingsValues(rawValues);
          return readSettingsValues(validated, storedSettings) as Values;
        },
        onChange(listener) {
          assertLive();
          settingsListeners.push(
            listener as (typeof settingsListeners)[number],
          );
        },
      };
    },
  };

  // --- http ---
  const httpRoutes: FakeHttpRouteRecord[] = [];
  const websocketRoutes: ExperimentalFakeWebSocketRouteRecord[] = [];
  const websocketSessions = new Set<{
    closeForReload(): Promise<void>;
  }>();
  const callers = new WeakMap<Context, ExperimentalPluginHttpCaller>();
  const http: PluginHttp = {
    experimental_caller(context) {
      assertLive();
      const caller = callers.get(context);
      if (!caller) throw new Error("Expected a plugin HTTP route context");
      return caller;
    },
    route(method, path, handler, opts) {
      assertLive();
      const route = normalizeHttpRouteRegistration(
        method,
        path,
        handler,
        opts,
        httpRoutes,
      );
      httpRoutes.push({ ...route, handler });
    },
    experimental_websocket(path, handler, opts) {
      assertLive();
      const route = normalizeWebSocketRouteRegistration(
        path,
        handler,
        opts,
        websocketRoutes,
      );
      websocketRoutes.push({ ...route, handler });
    },
  };

  // --- rpc ---
  const rpcHandlers = new Map<string, FakeRpcRecord>();
  const rpcInvalidations: (readonly string[] | null)[] = [];
  const invalidationListeners = new Set<() => void>();
  const watchProducers = new Map<
    string,
    Parameters<PluginRpc["experimental_whileWatched"]>[1]
  >();
  const activeWatches = new Map<
    string,
    { controller: AbortController; count: number }
  >();
  const rpc: PluginRpc = {
    experimental_whileWatched(method, handler) {
      assertLive();
      if (!rpcHandlers.has(method))
        throw new Error(`Unknown RPC method: ${method}`);
      if (watchProducers.has(method))
        throw new Error("RPC producer already registered: " + method);
      watchProducers.set(method, handler);
    },
    experimental_invalidate(tags) {
      assertLive();
      for (const listener of invalidationListeners) listener();
      rpcInvalidations.push(rpcInvalidationTags.parse(tags));
    },
    experimental_invalidateAll() {
      assertLive();
      for (const listener of invalidationListeners) listener();
      rpcInvalidations.push(null);
    },
    register(contract, handlers, registrationOptions) {
      assertLive();
      for (const [name, record] of normalizeRpcRegistration(
        contract,
        handlers,
        rpcHandlers,
        registrationOptions,
      )) {
        rpcHandlers.set(name, record);
      }
    },
  };

  // --- realtime ---
  const realtimeSignals: FakeRealtimeSignal[] = [];
  const realtime: PluginRealtime = {
    publish(channel, payload) {
      assertLive();
      realtimeSignals.push({
        channel,
        payload: normalizeRealtimePayload(channel, payload),
      });
    },
  };

  // --- background ---
  const services: FakeServiceRecord[] = [];
  const schedules: FakeScheduleRecord[] = [];
  const background = createBackgroundRegistrar(
    assertLive,
    services,
    schedules,
    (expression) => {
      CronExpressionParser.parse(expression);
    },
  );

  // --- cli ---
  const cliRecord: { registration: FakeCliRecord | null } = {
    registration: null,
  };
  const cli: PluginCli = {
    register(registration) {
      assertLive();
      const record = normalizeCliRegistration(
        registration,
        cliRecord.registration !== null,
      );
      cliRecord.registration = record;
      const warning = pluginCliCollisionWarning(pluginId, record.name);
      if (warning) emitLog("warn", warning);
    },
  };

  // --- agents ---
  const agentTools: FakeAgentToolRecord[] = [];
  const providerRegistrations: NormalizedPluginProviderDeclaration[] = [];
  const providerEnvResolvers = new Map<
    string,
    (
      context: ExperimentalPluginProviderEnvContext,
    ) =>
      | readonly ExperimentalPluginProviderEnvEntry[]
      | Promise<readonly ExperimentalPluginProviderEnvEntry[]>
  >();
  const providerEnvHealthResolvers = new Map<
    string,
    (
      context: ExperimentalPluginProviderEnvHealthContext,
    ) =>
      | ExperimentalPluginProviderEnvHealth
      | null
      | Promise<ExperimentalPluginProviderEnvHealth | null>
  >();
  let agentConfigurationProvider:
    | ((context: PluginAgentConfigurationContext) => PluginAgentConfiguration)
    | null = null;
  let instructionProvider:
    | ((ctx: { threadId: string; projectId: string }) => string | null)
    | null = null;
  let mcpServersProvider:
    | ((
        context: PluginAgentConfigurationContext,
      ) => readonly ExperimentalPluginMcpServer[] | null)
    | null = null;
  let toolSource: NormalizedPluginToolSource | null = null;
  let sourceToolNames = new Set<string>();
  function registerProviderDeclaration(
    declaration: PluginProviderDeclaration,
  ): { dispose(): void } {
    assertLive();
    // The shared validator: the fake host must accept and reject provider
    // declarations exactly like production.
    const normalized = validatePluginProviderDeclaration(declaration);
    // The same refusals production makes at the register call, in its
    // order: the icon against the manifest's declared icons, then the
    // bridge the declaration runs on, then the id.
    const iconRefusal = providerDeclarationIconRefusal(
      pluginId,
      declaredIconNames,
      normalized,
    );
    if (iconRefusal !== null) {
      throw new Error(iconRefusal);
    }
    if (options.experimental_hostEntry === false) {
      throw new Error(providerWithoutBridgeMessage(normalized.id));
    }
    if (
      providerRegistrations.some((existing) => existing.id === normalized.id)
    ) {
      throw new Error(providerAlreadyRegisteredMessage(normalized.id));
    }
    providerRegistrations.push(normalized);
    let disposed = false;
    const dispose = (): void => {
      if (disposed) return;
      disposed = true;
      const index = providerRegistrations.indexOf(normalized);
      if (index !== -1) providerRegistrations.splice(index, 1);
    };
    disposeHooks.push(dispose);
    return { dispose };
  }

  const aiServiceRegistrations: PluginAiServiceDeclaration[] = [];
  const experimental_aiServices: PluginAiServices = {
    register(declaration) {
      assertLive();
      const normalized = validatePluginAiServiceDeclaration(declaration);
      if (
        aiServiceRegistrations.some((existing) => existing.id === normalized.id)
      ) {
        throw new Error(aiServiceAlreadyRegisteredMessage(normalized.id));
      }
      const registration: PluginAiServiceDeclaration = Object.freeze({
        id: normalized.id,
        displayName: normalized.displayName,
        ...(normalized.complete === null
          ? {}
          : { complete: normalized.complete }),
        ...(normalized.transcribe === null
          ? {}
          : { transcribe: normalized.transcribe }),
        ...(normalized.status === null ? {} : { status: normalized.status }),
      });
      aiServiceRegistrations.push(registration);
      let disposed = false;
      const dispose = (): void => {
        if (disposed) return;
        disposed = true;
        const index = aiServiceRegistrations.indexOf(registration);
        if (index !== -1) aiServiceRegistrations.splice(index, 1);
      };
      disposeHooks.push(dispose);
      return { dispose };
    },
  };

  const agents: PluginAgents = {
    configure(provider) {
      assertLive();
      if (agentConfigurationProvider !== null) {
        throw new Error("agent configuration is already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "configure requires a provider function (context) => ({ tools, skills, instructions? })",
        );
      }
      agentConfigurationProvider = provider;
    },
    contributeInstructions(provider) {
      assertLive();
      if (instructionProvider !== null) {
        throw new Error("agent instructions are already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "contributeInstructions requires a provider function (ctx) => string | null",
        );
      }
      instructionProvider = provider;
    },
    experimental_contributeMcpServers(provider) {
      assertLive();
      if (mcpServersProvider !== null) {
        throw new Error("agent MCP servers are already registered");
      }
      if (typeof provider !== "function") {
        throw new Error(
          "experimental_contributeMcpServers requires a provider function (context) => servers | null",
        );
      }
      mcpServersProvider = provider;
    },
    experimental_registerToolSource(source) {
      assertLive();
      if (toolSource !== null) {
        throw new Error("agent tool source is already registered");
      }
      toolSource = normalizePluginToolSourceRegistration({
        pluginId,
        declaredIconNames,
        source,
      });
    },
    registerTool(tool: {
      name: string;
      description: string;
      instructions?: string;
      presentation?: PluginRowPresentation;
      parameters: unknown;
      execute(
        params: never,
        ctx: PluginAgentToolContext,
      ): PluginAgentToolResult | Promise<PluginAgentToolResult>;
    }) {
      assertLive();
      const record = normalizeAgentToolRegistration({
        pluginId,
        declaredIconNames,
        tool,
      });
      if (agentTools.some((existing) => existing.name === record.name)) {
        throw new Error(`tool "${record.name}" is already registered`);
      }
      agentTools.push(record);
    },
  };

  // --- ui ---
  const mentionProviders: FakeMentionProviderRecord[] = [];
  const ui: PluginUi = {
    requestInput,
    registerMentionProvider(provider) {
      assertLive();
      mentionProviders.push(
        normalizeMentionProviderRegistration(provider, mentionProviders),
      );
    },
  };

  // --- hooks ---
  /** How many times `bb.experimental_hooks.recheck()` was called. */
  let requestedDrains = 0;

  // --- status ---
  const needsConfigurationMessages: string[] = [];
  const status: PluginStatusApi = {
    needsConfiguration(message) {
      assertLive();
      needsConfigurationMessages.push(
        typeof message === "string" && message.length > 0
          ? message
          : "needs configuration",
      );
    },
  };

  // --- server ---
  const appUrl = options.appUrl ?? null;
  const loopbackBaseUrl = options.loopbackBaseUrl ?? "http://127.0.0.1:38886";
  const dataDir = options.dataDir ?? "/tmp/bb-fake-data-dir";
  const server: PluginServerApi = {
    get experimental_appUrl(): string | null {
      assertLive();
      return appUrl;
    },
    get loopbackBaseUrl(): string {
      assertLive();
      return loopbackBaseUrl;
    },
    get experimental_tunnelMarker() {
      assertLive();
      return { header: "x-bb-tunnel-marker", value: "fake-tunnel-marker" };
    },
    get experimental_dataDir(): string {
      assertLive();
      return dataDir;
    },
  };

  // --- sdk ---
  const threadEventGate = createThreadEventGate();
  const { sdk, harness: sdkHarness } = createFakeSdk({
    pluginId,
    overrides: options.sdk,
    trackThreadCreation: (call) => threadEventGate.track(call),
  });

  // --- thread events / dispose ---
  const threadEventHandlers: {
    [E in PluginThreadEventName]: Array<PluginThreadEventHandler<E>>;
  } = {
    "experimental_thread.events": [],
    "experimental_thread.parentChanged": [],
    "experimental_thread.read": [],
    "experimental_terminal.input": [],
    "experimental_host.deleted": [],
    "experimental_environment.removed": [],
    "thread.created": [],
    "thread.active": [],
    "thread.idle": [],
    "thread.failed": [],
    "thread.archived": [],
    "thread.deleted": [],
    "interaction.pending": [],
    "message.queued": [],
    "message.dispatched": [],
    "turn.failed": [],
    "message.cancelled": [],
    "experimental_thread.settled": [],
    "thread.unarchived": [],
  };
  function deliverThreadEvent<E extends PluginThreadEventName>(
    event: E,
    payload: PluginThreadEventPayloads[E],
  ): Promise<{ errors: unknown[] }> {
    const thread = threadOfEvent(event, payload);
    return new Promise((resolve) => {
      threadEventGate.deliver(
        thread === null
          ? null
          : { threadId: thread.threadId, createdAt: () => thread.createdAt },
        () => {
          void (async () => {
            const errors: unknown[] = [];
            for (const handler of [...threadEventHandlers[event]]) {
              try {
                await handler(payload);
              } catch (error) {
                errors.push(error);
                emitLog(
                  "warn",
                  `${event} handler failed: ${errorMessage(error)}`,
                );
              }
            }
            resolve({ errors });
          })();
        },
      );
    });
  }

  function settledEventFor<E extends PluginThreadEventName>(
    event: E,
    payload: PluginThreadEventPayloads[E],
  ): PluginThreadSettledEvent | null {
    const delivered: {
      [K in PluginThreadEventName]?: PluginThreadEventPayloads[K];
    } = {
      [event]: payload,
    };
    if (delivered["thread.idle"] !== undefined) {
      return { outcome: "completed", ...delivered["thread.idle"] };
    }
    if (delivered["thread.failed"] !== undefined) {
      return { outcome: "failed", ...delivered["thread.failed"] };
    }
    if (delivered["thread.archived"] !== undefined) {
      return { outcome: "archived", ...delivered["thread.archived"] };
    }
    if (delivered["thread.deleted"] !== undefined) {
      return { outcome: "deleted", ...delivered["thread.deleted"] };
    }
    return null;
  }

  const hooks: {
    [K in PluginHookName]: PluginHookHandler<K> | null;
  } = {
    "message.dispatch": null,
    "thread.delete_finalize": null,
  };
  const environmentCompositions = new Map<
    string,
    NormalizedPluginEnvironmentComposition
  >();
  const environmentProviders = new Map<
    string,
    NormalizedPluginEnvironmentProvider
  >();
  const machineProviders = new Map<string, NormalizedPluginMachineProvider>();
  const serverAccessProviders = new Map<
    string,
    import("../backend-contract.js").ServerAccessProviderDeclaration
  >();
  const disposeHooks: Array<() => void | Promise<void>> = [];
  const installHandlers: Array<() => void | Promise<void>> = [];
  const serviceControllers: AbortController[] = [];
  let nextInteractionId = 1;
  const pendingInteractions = new Map<
    string,
    {
      request: PluginInteractionRequest;
      resolve: (result: PluginInteractionResult) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function requestInput(
    request: Parameters<PluginUi["requestInput"]>[0],
    requestOptions?: Parameters<PluginUi["requestInput"]>[1],
  ) {
    assertLive();
    const normalized = normalizeInteractionRequest(request);
    const normalizedRequest: PluginInteractionRequest = {
      threadId: normalized.threadId,
      rendererId: normalized.rendererId,
      title: normalized.title,
      payload: normalized.payload,
      timeoutMs: normalized.timeoutMs,
      ...(normalized.presentation === null
        ? {}
        : { presentation: normalized.presentation }),
      ...(normalized.describeSubmission === null
        ? {}
        : { describeSubmission: normalized.describeSubmission }),
    };
    const id = `fake-interaction-${nextInteractionId++}`;
    return new Promise<PluginInteractionResult>((resolve) => {
      const settleAborted = () => {
        const pending = pendingInteractions.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingInteractions.delete(id);
        resolve({
          outcome: "cancelled",
          reason: disposed ? "plugin-disposed" : "request-aborted",
        });
      };
      requestOptions?.signal?.addEventListener("abort", settleAborted, {
        once: true,
      });
      const timer = setTimeout(() => {
        pendingInteractions.delete(id);
        resolve({ outcome: "cancelled", reason: "timeout" });
      }, normalized.timeoutMs);
      pendingInteractions.set(id, {
        request: normalizedRequest,
        resolve,
        timer,
      });
    });
  }

  const sharedPortDeclarations: FakePluginHarness["sharedPortDeclarations"] =
    [];
  const hostRpcCalls: ExperimentalFakeHostRpcCall[] = [];
  const hostWorkerExitSubscriptions: FakeHostWorkerExitSubscription[] = [];
  const hostSignalSubscriptions: FakeHostSignalSubscription[] = [];
  const hosts: PluginHosts = {
    experimental_client({ contract, experimental_signals }) {
      return {
        async call(method, input, callOptions) {
          assertLive();
          const methodContract = contract[method];
          if (methodContract === undefined) {
            throw new Error(`unknown host rpc method "${String(method)}"`);
          }
          if (
            typeof callOptions !== "object" ||
            callOptions === null ||
            typeof callOptions.hostId !== "string" ||
            callOptions.hostId.length === 0
          ) {
            throw new Error(
              `host rpc method "${String(method)}" requires a host id`,
            );
          }
          if (callOptions.signal?.aborted) {
            throw Object.assign(new Error("Host plugin call was cancelled"), {
              name: "AbortError",
            });
          }
          const validatedInput = normalizeRpcJsonResult(
            await validateRpcValue(
              methodContract.input,
              input,
              "input",
              throwRpcError,
            ),
            throwRpcError,
          );
          const call: ExperimentalFakeHostRpcCall = {
            method: String(method),
            input: validatedInput,
            hostId: callOptions.hostId,
            ...(callOptions.signal === undefined
              ? {}
              : { signal: callOptions.signal }),
            ...(callOptions.timeoutMs === undefined
              ? {}
              : { timeoutMs: callOptions.timeoutMs }),
          };
          hostRpcCalls.push(call);
          if (options.experimental_callHostRpc === undefined) {
            throw new Error(
              `fake plugin host has no experimental_callHostRpc stub for "${String(method)}"`,
            );
          }
          const rawOutput = await options.experimental_callHostRpc(call);
          const validatedOutput = await validateRpcValue(
            methodContract.output,
            rawOutput,
            "output",
            throwRpcError,
          );
          return normalizeRpcJsonResult(
            validatedOutput,
            throwRpcError,
          ) as never;
        },
        experimental_onWorkerExit(handler) {
          assertLive();
          if (typeof handler !== "function") {
            throw new Error("host worker exit subscription requires a handler");
          }
          hostWorkerExitSubscriptions.push(handler);
          let subscribed = true;
          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostWorkerExitSubscriptions.indexOf(handler);
            if (index >= 0) hostWorkerExitSubscriptions.splice(index, 1);
          };
        },
        experimental_onSignal(signal, handler) {
          assertLive();
          const descriptor = experimental_signals?.[signal];
          if (
            typeof signal !== "string" ||
            signal.length === 0 ||
            typeof descriptor !== "object" ||
            descriptor === null ||
            !isStandardSchema(descriptor.payload)
          ) {
            throw new Error(`unknown host signal "${String(signal)}"`);
          }
          if (typeof handler !== "function") {
            throw new Error("host signal subscription requires a handler");
          }
          const record: FakeHostSignalSubscription = {
            signal,
            payloadSchema: descriptor.payload,
            handler,
          };
          hostSignalSubscriptions.push(record);
          let subscribed = true;
          return () => {
            if (!subscribed) return;
            subscribed = false;
            const index = hostSignalSubscriptions.indexOf(record);
            if (index >= 0) hostSignalSubscriptions.splice(index, 1);
          };
        },
      };
    },
    async ensureSharedPortTunnel(hostId) {
      assertLive();
      if (hostId.trim().length === 0) {
        throw new Error("shared-port hostId must be non-empty");
      }
      const identity = options.sharedPortTunnelIdentities?.[hostId];
      if (!identity) {
        throw new Error(`host ${hostId} has no shared-port tunnel identity`);
      }
      return { ...identity };
    },
    declareSharedPorts(hostId, ports) {
      assertLive();
      if (hostId.trim().length === 0) {
        throw new Error("shared-port hostId must be non-empty");
      }
      const normalizedPorts = [...new Set(ports)].sort((a, b) => a - b);
      for (const port of normalizedPorts) {
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(
            `shared port ${String(port)} must be an integer between 1 and 65535`,
          );
        }
      }
      const replacement = {
        hostId,
        ports: normalizedPorts,
      };
      const existingIndex = sharedPortDeclarations.findIndex(
        (declaration) => declaration.hostId === hostId,
      );
      if (existingIndex === -1) {
        sharedPortDeclarations.push(replacement);
      } else {
        sharedPortDeclarations[existingIndex] = replacement;
      }
    },
  };
  disposeHooks.push(() => {
    sharedPortDeclarations.length = 0;
  });

  const events: PluginEvents = {
    on(event, handler) {
      assertLive();
      const handlers = threadEventHandlers[event];
      if (handlers === undefined) {
        throw new Error(
          `unknown event "${String(event)}" — supported events: ${Object.keys(
            threadEventHandlers,
          ).join(", ")}`,
        );
      }
      handlers.push(handler);
    },
  };

  const providers: PluginProviders = {
    register(declaration) {
      return registerProviderDeclaration(declaration);
    },
    experimental_contributeEnv(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment contribution",
        providerId,
        resolve,
        providerEnvResolvers,
      );
      providerEnvResolvers.set(providerId, resolve);
    },
    experimental_contributeEnvHealth(providerId, resolve) {
      assertLive();
      validateProviderEnvContribution(
        "provider environment health contribution",
        providerId,
        resolve,
        providerEnvHealthResolvers,
      );
      providerEnvHealthResolvers.set(providerId, resolve);
    },
  };

  const experimental_hooks: PluginHooks = {
    on(hook, handler) {
      if (hooks[hook] !== null) {
        throw new Error(pluginHookAlreadyRegisteredMessage(hook));
      }
      storePluginHook(hooks, hook, handler);
    },
    async recheck(_hook) {
      assertLive();
      // The real host schedules a background walk and resolves; there is no
      // queue here to walk, so the fake records the ask. Asserting on the
      // count is how a test pins the wake path — the condition the plugin
      // watches changed, so it told core to re-ask.
      requestedDrains += 1;
    },
  };

  const experimental_environments: PluginEnvironments = {
    register(
      declaration:
        | AnyPluginEnvironmentProviderDeclaration
        | NormalizedPluginEnvironmentComposition,
    ) {
      assertLive();
      if ("machineProviderId" in declaration) {
        const composition = environmentCompositionSchema.parse(declaration);
        const problem =
          composition.icon === null
            ? null
            : undeclaredIconProblem(
                pluginId,
                declaredIconNames,
                composition.icon,
              );
        if (problem !== null)
          throw new Error(providerIconRefusalMessage(composition.id, problem));
        if (environmentProviders.has(composition.id))
          throw new Error(
            "Environment ID is already registered as a concrete provider",
          );
        environmentCompositions.set(composition.id, composition);
        return;
      }
      if (environmentCompositions.has(declaration.id))
        throw new Error(
          "Environment ID is already registered as a composition",
        );
      const target = validatePluginEnvironmentProviderDeclaration(declaration);
      const problem =
        target.icon === null
          ? null
          : undeclaredIconProblem(pluginId, declaredIconNames, target.icon);
      if (problem !== null)
        throw new Error(providerIconRefusalMessage(target.id, problem));
      environmentProviders.set(target.id, target);
    },
    async recheck() {
      assertLive();
      requestedDrains += 1;
    },
  };

  const unavailableMachineBootstrap = (): never => {
    throw new Error(
      "Configure machineBootstrap in createFakePluginHost to exercise machine bootstrap",
    );
  };
  const experimental_machines: PluginMachines = {
    async getResource(hostId) {
      assertLive();
      return options.machineResource ? options.machineResource(hostId) : null;
    },
    ...(options.machineBootstrap ?? {
      bootstrap: unavailableMachineBootstrap,
    }),
    register(declaration) {
      assertLive();
      const target = validatePluginMachineProviderDeclaration(declaration);
      const problem =
        target.icon === null
          ? null
          : undeclaredIconProblem(pluginId, declaredIconNames, target.icon);
      if (problem !== null) {
        throw new Error(providerIconRefusalMessage(target.id, problem));
      }
      machineProviders.set(target.id, target);
    },
  };

  const bb: BbPluginApi = {
    experimental_experiment(key) {
      assertLive();
      return options.experiments?.includes(key) === true;
    },
    internal_DO_NOT_USE_recordPluginUse() {
      assertLive();
    },
    pluginId,
    log,
    settings,
    storage,
    http,
    rpc,
    realtime,
    background,
    cli,
    agents,
    providers,
    ui,
    events,
    experimental_hooks,
    experimental_environments,
    experimental_machines,
    experimental_serverAccess: {
      register(declaration) {
        assertLive();
        const provider = validateServerAccessProviderDeclaration(declaration);
        if (serverAccessProviders.has(declaration.id))
          throw new Error(
            `Server access provider "${declaration.id}" is already registered`,
          );
        serverAccessProviders.set(provider.id, provider);
      },
      recheck() {
        assertLive();
        requestedDrains += 1;
      },
    },
    status,
    server,
    hosts,
    experimental_aiServices,
    get sdk() {
      assertLive();
      return sdk;
    },
    onDispose(hook) {
      assertLive();
      disposeHooks.push(hook);
    },
    onInstall(handler) {
      assertLive();
      if (typeof handler !== "function") {
        throw new Error("onInstall expects a function");
      }
      installHandlers.push(handler);
    },
  };

  const hostLifetime = new AbortController();
  const products = createProducts(
    () => sdk,
    threadEventHandlers["experimental_thread.events"],
    { agents, providers, ui, realtime },
  ).bind(hostLifetime.signal);
  Object.defineProperty(bb, testProducts, { value: products });
  Object.defineProperty(bb, testApply, {
    value: async (
      entry: ReturnType<typeof definePlugin>,
      services: Readonly<Record<string, object | undefined>>,
    ) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      bb.onDispose(abort);
      let initializing = true;
      const optional = new Set<() => void>();
      const provided = new Map<string, object>();
      function check(key: string) {
        if (provided.has(key)) throw new Error("Duplicate service: " + key);
      }
      await entry.apply(bb, {
        runtime: createContextRuntime(
          bb,
          controller.signal,
          products,
          entry.inject,
        ),
        products,
        readTags,
        watch: createWatch(bb.rpc, controller.signal),
        signal: controller.signal,
        observe(keys, run) {
          const scope = new AbortController();
          const lifetime = AbortSignal.any([controller.signal, scope.signal]);
          const start = () => {
            if (!lifetime.aborted && keys.every((key) => services[key])) {
              try {
                run(
                  lifetime,
                  (key) => services[key],
                  () => {
                    throw Error("Missing service event source");
                  },
                );
              } catch (error) {
                scope.abort();
                throw error;
              }
            }
          };
          if (initializing) optional.add(start);
          else start();
          return () => {
            optional.delete(start);
            scope.abort();
          };
        },
        get: (key) => provided.get(key) ?? services[key],
        publish(key, methods, { contract, handlers, options }) {
          if (key.split(":")[0] !== bb.pluginId)
            throw new Error("Service of another plugin: " + key);
          check(key);
          const local = Object.fromEntries(
            Object.entries(methods).map(([name, fn]) => [
              name,
              fn.bind(undefined, controller.signal),
            ]),
          );
          if (Object.keys(contract).length)
            bb.rpc.register(contract, handlers, options);
          provided.set(key, Object.freeze(local));
        },
        provide: (key, value) => {
          check(key);
          provided.set(key, value);
        },
      });
      initializing = false;
      for (const start of optional) start();
      optional.clear();
      if (!controller.signal.aborted) bb.onDispose(abort);
    },
  });

  async function disposeHost(cleanupStorage: boolean): Promise<void> {
    if (disposed) return;
    disposed = true;
    hostLifetime.abort();
    for (const [id, pending] of pendingInteractions) {
      clearTimeout(pending.timer);
      pendingInteractions.delete(id);
      pending.resolve({ outcome: "cancelled", reason: "plugin-disposed" });
    }
    for (const session of [...websocketSessions]) {
      await session.closeForReload();
    }
    // Host order: services first, then hooks LIFO (isolated), then
    // vended database handles, then handle invalidation.
    for (const controller of serviceControllers) controller.abort();
    for (const { controller } of activeWatches.values()) controller.abort();
    activeWatches.clear();
    for (const hook of [...disposeHooks].reverse()) {
      try {
        await hook();
      } catch (error) {
        emitLog("warn", `dispose hook failed: ${errorMessage(error)}`);
      }
    }
    if (databaseHandle) {
      try {
        databaseHandle.close();
      } catch (error) {
        emitLog("warn", `database close failed: ${errorMessage(error)}`);
      }
    }
    if (cleanupStorage && persistentState.storageRoot !== null) {
      rmSync(persistentState.storageRoot, { recursive: true, force: true });
      persistentState.storageRoot = null;
    }
    hostWorkerExitSubscriptions.splice(0);
    hostSignalSubscriptions.splice(0);
    invalidated = true;
  }

  const harness: FakePluginHarness = {
    get behavior() {
      return this;
    },
    get inspection() {
      return this;
    },
    get lifecycle() {
      return this;
    },
    pluginId,
    logEntries,
    experimental_onRpcInvalidation(listener) {
      invalidationListeners.add(listener);
      return () => {
        invalidationListeners.delete(listener);
      };
    },
    experimental_rpcInvalidations: rpcInvalidations,
    realtimeSignals,
    needsConfigurationMessages,
    get recheckCount() {
      return requestedDrains;
    },
    sharedPortDeclarations,
    experimental_hostRpcCalls: hostRpcCalls,
    sdk: sdkHarness,
    registrations: {
      settingsDescriptors,
      httpRoutes,
      websocketRoutes,
      get experimental_publishedRpcMethods() {
        return [...rpcHandlers.values()].flatMap((record) =>
          record.publication === null ? [] : [record.publication],
        );
      },
      get rpcMethods() {
        return [...rpcHandlers.keys()];
      },
      services,
      schedules,
      get cli() {
        return cliRecord.registration;
      },
      agentTools,
      get agentConfigurationProvider() {
        return agentConfigurationProvider;
      },
      get instructionProvider() {
        return instructionProvider;
      },
      get experimental_mcpServersProvider() {
        return mcpServersProvider;
      },
      get threadEventHandlers() {
        return {
          "experimental_thread.events":
            threadEventHandlers["experimental_thread.events"].length,
          "experimental_thread.parentChanged":
            threadEventHandlers["experimental_thread.parentChanged"].length,
          "experimental_thread.read":
            threadEventHandlers["experimental_thread.read"].length,
          "experimental_terminal.input":
            threadEventHandlers["experimental_terminal.input"].length,
          "experimental_environment.removed":
            threadEventHandlers["experimental_environment.removed"].length,
          "experimental_host.deleted":
            threadEventHandlers["experimental_host.deleted"].length,
          "thread.created": threadEventHandlers["thread.created"].length,
          "thread.active": threadEventHandlers["thread.active"].length,
          "thread.idle": threadEventHandlers["thread.idle"].length,
          "thread.failed": threadEventHandlers["thread.failed"].length,
          "thread.archived": threadEventHandlers["thread.archived"].length,
          "thread.deleted": threadEventHandlers["thread.deleted"].length,
          "interaction.pending":
            threadEventHandlers["interaction.pending"].length,
          "message.queued": threadEventHandlers["message.queued"].length,
          "message.dispatched":
            threadEventHandlers["message.dispatched"].length,
          "turn.failed": threadEventHandlers["turn.failed"].length,
          "message.cancelled": threadEventHandlers["message.cancelled"].length,
          "experimental_thread.settled":
            threadEventHandlers["experimental_thread.settled"].length,
          "thread.unarchived": threadEventHandlers["thread.unarchived"].length,
        };
      },
      get hooks() {
        return { ...hooks };
      },
      get environmentCompositions() {
        return new Map(environmentCompositions);
      },
      get environmentProviders() {
        return new Map(environmentProviders);
      },
      get serverAccessProviders() {
        return new Map(serverAccessProviders);
      },
      get machineProviders() {
        return new Map(machineProviders);
      },
      mentionProviders,
      providerRegistrations,
      providerEnvResolvers,
      providerEnvHealthResolvers,
      aiServiceRegistrations,
    },
    get pendingInteractions() {
      return [...pendingInteractions].map(([id, pending]) => ({
        id,
        ...pending.request,
      }));
    },
    async experimental_emitHostWorkerExit(hostId) {
      assertLive();
      if (hostId.trim().length === 0) {
        throw new Error("host worker exit hostId must be non-empty");
      }
      for (const handler of [...hostWorkerExitSubscriptions]) {
        await handler({ hostId });
      }
    },
    async experimental_resolveMcpServers(context) {
      assertLive();
      if (mcpServersProvider === null) return [];
      const pluginMetadata = deepFreezePluginMetadata(
        validatePluginMetadata(context.pluginMetadata ?? {}),
      );
      try {
        return normalizePluginMcpServers({
          pluginId,
          routePaths: new Set(httpRoutes.map((route) => route.path)),
          value: mcpServersProvider({ ...context, pluginMetadata }),
        });
      } catch (error) {
        emitLog("warn", `agent MCP servers failed: ${errorMessage(error)}`);
        return [];
      }
    },
    async experimental_resolveToolSource(context) {
      assertLive();
      sourceToolNames = new Set();
      if (toolSource === null) return { tools: [], namespaces: [] };
      const pluginMetadata = deepFreezePluginMetadata(
        validatePluginMetadata(context.pluginMetadata ?? {}),
      );
      try {
        const { tools, namespaces, problems } = normalizePluginSourceTools(
          toolSource.list({ ...context, pluginMetadata }),
        );
        for (const problem of problems) emitLog("warn", problem);
        const listed = tools.filter(
          (tool) => !agentTools.some((record) => record.name === tool.name),
        );
        sourceToolNames = new Set(listed.map((tool) => tool.name));
        return { tools: listed, namespaces };
      } catch (error) {
        emitLog("warn", `agent tool source failed: ${errorMessage(error)}`);
        return { tools: [], namespaces: [] };
      }
    },
    async resolveProviderEnv(providerId, context) {
      assertLive();
      const resolve = providerEnvResolvers.get(providerId);
      if (resolve === undefined) return [];
      try {
        return validatePluginProviderEnvEntries(await resolve(context));
      } catch (error) {
        emitLog(
          "warn",
          `provider environment contribution failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    },
    async resolveProviderEnvHealth(providerId, context) {
      assertLive();
      if (!providerEnvResolvers.has(providerId)) return null;
      const resolve = providerEnvHealthResolvers.get(providerId);
      if (resolve === undefined) return null;
      try {
        const value = await resolve(context);
        if (value === null) return null;
        if (value.label.trim().length === 0) {
          throw new Error("label must not be empty");
        }
        if (value.statusMessage.trim().length === 0) {
          throw new Error("statusMessage must not be empty");
        }
        return value;
      } catch (error) {
        emitLog(
          "warn",
          `provider environment health contribution failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
    },
    async experimental_emitHostSignal(hostId, signal, payload) {
      assertLive();
      if (hostId.trim().length === 0) {
        throw new Error("host signal hostId must be non-empty");
      }
      const subscriptions = hostSignalSubscriptions.filter(
        (subscription) => subscription.signal === signal,
      );
      for (const subscription of subscriptions) {
        const normalized = normalizeRpcJsonResult(
          await validateRpcValue(
            subscription.payloadSchema,
            payload,
            "input",
            throwRpcError,
          ),
          throwRpcError,
        );
        const parsed = await validateRpcValue(
          subscription.payloadSchema,
          normalized,
          "input",
          throwRpcError,
        );
        await subscription.handler({ hostId, payload: parsed });
      }
    },
    submitInteraction(id, value) {
      const pending = pendingInteractions.get(id);
      if (!pending) throw new Error(`no pending interaction "${id}"`);
      clearTimeout(pending.timer);
      pendingInteractions.delete(id);
      pending.resolve({ outcome: "submitted", value });
    },
    cancelInteraction(id) {
      const pending = pendingInteractions.get(id);
      if (!pending) throw new Error(`no pending interaction "${id}"`);
      clearTimeout(pending.timer);
      pendingInteractions.delete(id);
      pending.resolve({ outcome: "cancelled", reason: "user" });
    },

    async setSettings(values) {
      await setSettingsValues(values);
    },

    experimental_watchRpc(method, read) {
      const producer = watchProducers.get(method);
      if (producer === undefined) {
        throw new Error(`rpc method "${method}" has no watch producer`);
      }
      assertLive();
      const key = canonicalPluginReadInput({ method, read });
      let active = activeWatches.get(key);
      if (!active) {
        const controller = new AbortController();
        active = { controller, count: 1 };
        activeWatches.set(key, active);
        try {
          const failed = (error: unknown) => {
            if (!controller.signal.aborted)
              emitLog("warn", "watched RPC failed: " + errorMessage(error));
          };
          void Promise.resolve(producer(read, controller.signal)).catch(failed);
        } catch (error) {
          activeWatches.delete(key);
          controller.abort();
          throw error;
        }
      } else active.count++;
      const current = active;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--current.count !== 0) return;
        activeWatches.delete(key);
        current.controller.abort();
      };
    },

    async callRpc(method, input, options = {}) {
      const record = rpcHandlers.get(method);
      if (!record) {
        return throwRpcError({
          code: "unknown_method",
          message: `plugin "${pluginId}" has no rpc method "${method}"`,
        });
      }
      const parsedInput =
        input === undefined
          ? null
          : jsonRoundTrip(input, `rpc "${method}" input`);
      const validatedInput = await validateRpcValue(
        record.inputSchema,
        parsedInput,
        "input",
        throwRpcError,
      );
      let result: unknown;
      try {
        result = await record.handler(validatedInput as never, {
          experimental_caller: options.experimental_caller ?? {
            kind: "client",
          },
          experimental_user: options.experimental_user ?? {
            id: "usr_fake_owner",
          },
          experimental_signal:
            options.signal === undefined
              ? hostLifetime.signal
              : AbortSignal.any([options.signal, hostLifetime.signal]),
        });
      } catch (error) {
        const refusal = readPluginRpcRefusal(error);
        if (refusal !== null) return throwRpcError(refusal);
        return throwRpcError({
          code: "handler_error",
          message: errorMessage(error),
        });
      }
      const validatedOutput = await validateRpcValue(
        record.outputSchema,
        result,
        "output",
        throwRpcError,
      );
      const jsonResult = normalizeRpcJsonResult(validatedOutput, throwRpcError);
      const { invalidated } = rpcResponseTags(
        record.declarations,
        validatedInput,
        validatedOutput,
      );
      if (invalidated.length > 0) rpc.experimental_invalidate(invalidated);
      return jsonResult;
    },

    async runCli(argv, ctx = {}) {
      const registration = cliRecord.registration;
      if (!registration) {
        throw new Error(`plugin "${pluginId}" registers no CLI command`);
      }
      try {
        const result = await registration.run(argv, ctx);
        if (typeof result?.exitCode !== "number") {
          throw new Error(
            "cli run() must return { exitCode: number, stdout?, stderr? }",
          );
        }
        return enforcePluginCliOutputLimit(
          {
            exitCode: result.exitCode,
            stdout: typeof result.stdout === "string" ? result.stdout : "",
            stderr: typeof result.stderr === "string" ? result.stderr : "",
          },
          argv.includes("--json"),
        );
      } catch (error) {
        return pluginCliFailureResult(
          {
            code: "command_failed",
            message: `bb ${registration.name} failed: ${errorMessage(error)}`,
          },
          argv.includes("--json"),
        );
      }
    },

    async fetchHttp(method, path, init) {
      const normalizedMethod = String(method).toUpperCase();
      const pathname = new URL(path, "http://plugin.test").pathname;
      const route = httpRoutes.find(
        (candidate) =>
          candidate.method === normalizedMethod && candidate.path === pathname,
      );
      if (!route) {
        throw new Error(
          `no http route ${normalizedMethod} ${pathname} is registered — ` +
            `registered: ${
              httpRoutes.map((r) => `${r.method} ${r.path}`).join(", ") ||
              "(none)"
            }`,
        );
      }
      const app = new Hono();
      app.on(route.method, route.path, async (context) => {
        try {
          callers.set(
            context,
            init?.experimental_caller ?? { kind: "owner", serverHostId: null },
          );
          return adoptHttpRouteResponse(await route.handler(context));
        } catch (error) {
          const message = errorMessage(error);
          emitLog(
            "warn",
            `http ${route.method} ${route.path} failed: ${message}`,
          );
          return context.json(
            { ok: false, error: `plugin route failed: ${message}` },
            500,
          );
        }
      });
      return app.request(path, { ...init, method: normalizedMethod });
    },

    async experimental_openWebSocket(path, init) {
      assertLive();
      const url = new URL(path, "http://plugin.test");
      const route = websocketRoutes.find(
        (candidate) => candidate.path === url.pathname,
      );
      if (!route) {
        throw new Error(
          `no websocket route ${url.pathname} is registered — registered: ${
            websocketRoutes.map((candidate) => candidate.path).join(", ") ||
            "(none)"
          }`,
        );
      }
      const request = new Request(url, { ...init, method: "GET" });
      let handlers: ExperimentalPluginWebSocketHandlers;
      try {
        handlers = route.handler({
          request,
          url,
          headers: request.headers,
        });
        if (
          typeof handlers !== "object" ||
          handlers === null ||
          Array.isArray(handlers)
        ) {
          throw new Error("websocket route handler must return an object");
        }
        for (const name of [
          "onOpen",
          "onMessage",
          "onClose",
          "onError",
        ] as const) {
          const callback = handlers[name];
          if (callback !== undefined && typeof callback !== "function") {
            throw new Error(
              `websocket route handler ${name} must be a function`,
            );
          }
        }
      } catch (error) {
        emitLog(
          "warn",
          `websocket ${route.path} connect failed: ${errorMessage(error)}`,
        );
        throw error;
      }

      const sent: Array<string | Uint8Array> = [];
      const closeCalls: Array<{
        code: number | null;
        reason: string | null;
      }> = [];
      let readyState = 0;
      let closeNotified = false;
      let eventQueue = Promise.resolve();
      const invoke = async (
        event: "open" | "message" | "close" | "error",
        run: () => void | Promise<void>,
      ): Promise<void> => {
        eventQueue = eventQueue.then(async () => {
          try {
            await run();
          } catch (error) {
            emitLog(
              "warn",
              `websocket ${route.path} ${event} failed: ${errorMessage(error)}`,
            );
          }
        });
        await eventQueue;
      };
      const socket: ExperimentalPluginWebSocket = {
        send(data) {
          sent.push(typeof data === "string" ? data : new Uint8Array(data));
        },
        close(code, reason) {
          closeCalls.push({ code: code ?? null, reason: reason ?? null });
          if (readyState < 2) readyState = 2;
        },
        get readyState() {
          return readyState;
        },
      };
      const notifyClose = async (
        code: number,
        reason: string,
      ): Promise<void> => {
        if (closeNotified) return;
        closeNotified = true;
        readyState = 3;
        websocketSessions.delete(session);
        if (handlers.onClose !== undefined) {
          await invoke("close", () =>
            handlers.onClose?.(socket, { code, reason }),
          );
        }
      };
      const session: ExperimentalFakeWebSocketSession & {
        closeForReload(): Promise<void>;
      } = {
        sent,
        closeCalls,
        get readyState() {
          return readyState;
        },
        async receive(data) {
          if (readyState !== 1) {
            throw new Error(
              "cannot receive a websocket message while not open",
            );
          }
          if (handlers.onMessage !== undefined) {
            await invoke("message", () => handlers.onMessage?.(socket, data));
          }
        },
        async close(code = 1000, reason = "") {
          if (readyState < 2) socket.close(code, reason);
          await notifyClose(code, reason);
        },
        async error(error) {
          if (handlers.onError !== undefined) {
            await invoke("error", () => handlers.onError?.(socket, error));
          }
        },
        async closeForReload() {
          socket.close(1012, "Plugin reloaded or disabled");
          await notifyClose(1012, "Plugin reloaded or disabled");
        },
      };
      websocketSessions.add(session);
      readyState = 1;
      if (handlers.onOpen !== undefined) {
        await invoke("open", () => handlers.onOpen?.(socket));
      }
      return session;
    },

    runService(name) {
      const service = services.find((record) => record.name === name);
      if (!service) {
        throw new Error(`no background service "${name}" is registered`);
      }
      const controller = new AbortController();
      serviceControllers.push(controller);
      // start() runs synchronously (like the host's post-factory start), so
      // it observes an abort() issued right after runService returns.
      let started: Promise<void>;
      try {
        started = Promise.resolve(service.start(controller.signal)).then(
          () => undefined,
        );
      } catch (error) {
        started = Promise.reject(error);
      }
      const done = started.catch((error: unknown) => {
        if (isNeedsConfigurationError(error)) {
          needsConfigurationMessages.push(error.message);
          return undefined;
        }
        throw error;
      });
      return { controller, done };
    },

    async runSchedule(name) {
      const schedule = schedules.find((record) => record.name === name);
      if (!schedule) {
        throw new Error(`no schedule "${name}" is registered`);
      }
      await schedule.fn();
    },

    async emitThreadEvent(event, payload) {
      const { errors } = await deliverThreadEvent(event, payload);
      const settled = settledEventFor(event, payload);
      if (settled !== null) {
        errors.push(
          ...(await deliverThreadEvent("experimental_thread.settled", settled))
            .errors,
        );
      }
      return { errors };
    },

    async callAgentTool(name, input, ctx) {
      const record = agentTools.find((tool) => tool.name === name);
      if (!record && toolSource !== null && sourceToolNames.has(name)) {
        return toolSource.execute(name, input, {
          threadId: ctx?.threadId ?? "thread-test",
          projectId: ctx?.projectId ?? "project-test",
          callId: ctx?.callId ?? "call-test",
          signal: ctx?.signal ?? new AbortController().signal,
        });
      }
      if (!record) {
        throw new Error(`no agent tool "${name}" is registered`);
      }
      const parsed = record.parse(input);
      if (!parsed.ok) {
        throw new Error(
          `tool "${name}" arguments are invalid: ${parsed.error}`,
        );
      }
      return record.execute(parsed.value, {
        threadId: ctx?.threadId ?? "thread-test",
        projectId: ctx?.projectId ?? "project-test",
        callId: ctx?.callId ?? "call-test",
        signal: ctx?.signal ?? new AbortController().signal,
      });
    },

    async resolveAgentConfiguration(context) {
      if (agentConfigurationProvider === null) {
        return {
          tools: [...agentTools],
          skills: [...agentSkillIds],
          instructions: null,
        };
      }
      const pluginMetadata = deepFreezePluginMetadata(
        validatePluginMetadata(context.pluginMetadata ?? {}),
      );
      try {
        const normalized = normalizePluginAgentConfiguration({
          knownSkillIds: new Set(agentSkillIds),
          knownToolIds: new Set(agentTools.map((tool) => tool.name)),
          pluginId,
          value: agentConfigurationProvider({ ...context, pluginMetadata }),
        });
        const selectedTools = new Set(normalized.toolIds);
        return {
          tools: agentTools
            .filter((tool) => selectedTools.has(tool.name))
            .map((tool) => {
              const parameters = normalized.toolParameterOverrides.get(
                tool.name,
              );
              return parameters === undefined
                ? tool
                : { ...tool, inputSchema: parameters };
            }),
          skills: normalized.skillIds,
          instructions: normalized.instructions,
        };
      } catch (error) {
        emitLog("warn", `agent configure failed: ${errorMessage(error)}`);
        return { tools: [], skills: [], instructions: null };
      }
    },

    async reload(factory) {
      assertLive();
      const replacement = createFakePluginHostInternal(
        options,
        persistentState,
      );
      try {
        await factory(replacement.bb);
      } catch (error) {
        await fakeHostDisposers.get(replacement.harness)?.(false);
        throw error;
      }
      await disposeHost(false);
      return replacement;
    },

    async dispose() {
      await disposeHost(true);
    },

    async install() {
      assertLive();
      for (const handler of [...installHandlers]) {
        try {
          await handler();
        } catch (error) {
          emitLog("warn", `install handler failed: ${errorMessage(error)}`);
        }
      }
    },
  };

  fakeHostDisposers.set(harness, disposeHost);
  return { bb, harness };
}
