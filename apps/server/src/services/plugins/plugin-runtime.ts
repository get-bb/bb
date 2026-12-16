import {
  ServiceGraph,
  serviceGroups,
  type ServiceSource,
} from "@bb/plugin-runtime";
import { declaresServices } from "./service-generation.js";
import {
  installedServiceEntry,
  serverServiceSource,
  reservedServerRoots,
} from "./server-service-artifact.js";
import {
  readMachineServices,
  withMachineServices,
} from "./machine-service-source.js";
import { ServiceSettings } from "./service-settings.js";
import { builtinProviderEnvironment } from "./builtin-provider-environment.js";
import { builtinLifecycle } from "./builtin-lifecycle.js";
import { builtinChanges } from "./builtin-changes.js";
import { aiCoreConsumer, builtinAiServices } from "./builtin-ai.js";
import { builtinHosts } from "./builtin-hosts.js";
import { builtinWorkspace } from "./builtin-workspace.js";
import { builtinThreads } from "./builtin-threads.js";
import { builtinRegistrations } from "./builtin-service-sources.js";
import { stageSqlite } from "./service-sqlite.js";
import { ContextServices, parseContextEntry } from "./context-services.js";
import { capturePluginUse } from "./plugin-use-telemetry.js";
import {
  jsonValueSchema,
  realtimeSubscriptionTargetKey,
  type PluginReadSubscriptionTarget,
  calculateExponentialBackoffDelay,
  isPluginOwnedIconPath,
  pluginIdSchema,
  parseNamespacedGlyph,
  PLUGIN_SDK_MAJOR,
  PLUGIN_SDK_VERSION,
  type Thread,
  type ThreadQueuedMessage,
} from "@bb/domain";
import { createPluginEventLog, logPluginBuildWarnings } from "./plugin-log.js";
import type { MachineEnrollmentService } from "../machines/machine-services.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  providerWithoutBridgeMessage,
  type NormalizedPluginProviderDeclaration,
} from "@get-bb/plugin-sdk/internal/host-policy";
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  existsSync,
  readFileSync,
  realpathSync,
  type FSWatcher,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire, registerHooks } from "node:module";
import { performance } from "node:perf_hooks";
import semver from "semver";
import { HOST_ARTIFACT_MAX_BYTES } from "@bb/host-daemon-contract/protocol";
import { buildPluginApp } from "@bb/plugin-build";
import { PluginHostArtifactRegistry } from "./plugin-host-artifact-registry.js";
import { getPluginBuildToolchain } from "./build-toolchain.js";
import {
  buildMutablePluginHost,
  isMutableArtifactStale,
  isMutablePluginHostReusable,
} from "./mutable-plugin-artifacts.js";
import { createNodeBbSdk, type BbSdk } from "@bb/sdk";
import {
  getInstalledPlugin,
  getServiceProviders,
  setServiceProvider,
  getPluginSafeMode,
  getThread,
  listInstalledPlugins,
  prunePluginSchedules,
  upsertPluginSchedule,
  type InstalledPluginRow,
} from "@bb/db";
import { toThreadResponseFromThread } from "../threads/thread-runtime-display.js";
import { threadOfEvent } from "@get-bb/plugin-sdk/internal/thread-event-gate";
import {
  brandingAssetHash,
  loadPluginAppBundle,
  loadPluginBrandingAssets,
  parsePluginAppBundleMeta,
  readPluginAppBundleMeta,
  validatePluginArtifactMeta,
  type PluginAppBundleSnapshot,
  type PluginBrandingAssetSet,
} from "./app-bundle.js";
import { appServiceBindings } from "./app-service-bindings.js";
import { readAppServiceArtifact } from "./app-service-artifact.js";
import { parsePluginSource } from "./install-sources.js";
import { readPluginManifest, type PluginManifest } from "./manifest.js";
import { buildPluginProviderRegistration } from "../providers/plugin-provider-registration.js";
import type { ProviderInstallRank } from "../providers/provider-registry.js";
import { BUNDLED_PLUGINS } from "./builtin-registry.js";
import { readPluginSettingsValuesSync } from "./plugin-settings.js";
import {
  nextCronRunAt,
  raceTimeout,
  settledWithin,
} from "./plugin-time-box.js";
import type {
  PluginHookName,
  PluginSettingDescriptors,
} from "@get-bb/plugin-sdk";
import type {
  PluginHookInvocation,
  PluginHookRegistration,
} from "./plugin-hook-registry.js";
import type { PluginEnvironmentProviderRecord } from "./plugin-environment-provider-registry.js";
import type { PluginMachineProviderRecord } from "./plugin-machine-provider-registry.js";
import {
  isPluginSdkRangeSatisfied,
  pluginSdkRangeProblem,
} from "./sdk-compat.js";
import {
  createPluginApi,
  isNeedsConfigurationError,
  PluginContextStaleError,
  type BbPluginApi,
  type PluginThreadEventName,
  type PluginThreadEventPayloads,
} from "./plugin-api.js";
import type {
  PluginHandlerStats,
  PluginRuntimeStatus,
} from "@bb/server-contract";
import type {
  LoadedPlugin,
  PluginServiceDeps,
  PluginHostArtifactSnapshot,
  PluginWireLookup,
  ServiceRuntime,
} from "./plugin-service-internal.js";
import { createKeyedLock } from "../lib/async-deduper.js";
import { runEventLoopWork } from "../system/event-loop-work.js";
import { abortPluginToolCallsForPlugin } from "./plugin-tool-calls.js";
import { buildCachedPluginServer } from "./plugin-server-cache.js";
import { createPluginRpcCallerRegistry } from "./plugin-rpc-caller.js";
import { ApiError } from "../../errors.js";

const serverRuntimeDir = dirname(fileURLToPath(import.meta.url));
const pluginSdkRuntimePath = join(serverRuntimeDir, "plugin-sdk-runtime.js");
const zodRuntimePath = join(serverRuntimeDir, "zod-runtime.js");
const PLUGIN_SDK_SPECIFIER = "@get-bb/plugin-sdk";

const LEGACY_PLUGIN_SDK_SPECIFIER = "@bb/plugin-sdk";
const ZOD_SPECIFIER = "zod";

async function hashFile(
  path: string,
): Promise<{ digest: string; byteLength: number }> {
  const hash = createHash("sha256");
  let byteLength = 0;
  for await (const chunk of createReadStream(path)) {
    byteLength += chunk.byteLength;
    hash.update(chunk);
  }
  return { digest: hash.digest("hex"), byteLength };
}

const runtimeRequire = createRequire(import.meta.url);
const pluginSdkRuntimeEntry = existsSync(pluginSdkRuntimePath)
  ? pluginSdkRuntimePath
  : runtimeRequire.resolve(PLUGIN_SDK_SPECIFIER);
const pluginRuntimeExternalUrls = new Map(
  Object.entries({
    [PLUGIN_SDK_SPECIFIER]: pluginSdkRuntimeEntry,
    [LEGACY_PLUGIN_SDK_SPECIFIER]: pluginSdkRuntimeEntry,
    "better-sqlite3": runtimeRequire.resolve("better-sqlite3"),
  }).map(([specifier, path]) => [specifier, pathToFileURL(path).href]),
);

const availableZodRuntimePath = existsSync(zodRuntimePath)
  ? zodRuntimePath
  : undefined;

function usesServerZodRuntime(
  sourceKind: InstalledPluginRow["sourceKind"],
  serverEntry: string,
): boolean {
  return (
    availableZodRuntimePath !== undefined &&
    sourceKind === "builtin" &&
    serverEntry.endsWith(`${sep}dist${sep}server.js`)
  );
}

interface MutableRoot {
  id: number;
  epoch: number;
  version: string;
}

const mutableRoots = new Map<string, MutableRoot>();
const builtinZodParentUrls = new Set<string>();
const MUTABLE_ROOT_MARKER = /[?&]bbPluginLoad=(\d+)\.(\d+)/;
let nextMutableRootId = 1;
let nextMutableRootEpoch = 1;
let mutableRootHooks: { deregister: () => void } | null = null;

function bindOwnerImports(
  url: string,
  signal: AbortSignal,
  builtinZod: boolean,
) {
  signal.throwIfAborted();
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL !== url) return nextResolve(specifier, context);
      const target =
        specifier === ZOD_SPECIFIER && builtinZod && availableZodRuntimePath
          ? pathToFileURL(availableZodRuntimePath).href
          : pluginRuntimeExternalUrls.get(specifier);
      return target
        ? { url: target, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
  signal.addEventListener("abort", () => hooks.deregister(), { once: true });
}

function registerMutableRootHooks(): void {
  if (mutableRootHooks !== null) return;
  mutableRootHooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const parentUrl = context.parentURL?.split("?")[0];
      if (
        specifier === ZOD_SPECIFIER &&
        availableZodRuntimePath !== undefined &&
        parentUrl !== undefined &&
        builtinZodParentUrls.has(parentUrl)
      ) {
        return {
          url: pathToFileURL(availableZodRuntimePath).href,
          shortCircuit: true,
        };
      }
      const parent = MUTABLE_ROOT_MARKER.exec(context.parentURL ?? "");
      const runtimeExternalUrl = pluginRuntimeExternalUrls.get(specifier);
      if (runtimeExternalUrl !== undefined) {
        return { url: runtimeExternalUrl, shortCircuit: true };
      }
      const resolved = nextResolve(specifier, context);
      if (mutableRoots.size === 0) return resolved;
      if (!resolved.url.startsWith("file:")) return resolved;
      let match: MutableRoot | undefined;
      let matchedLength = 0;
      for (const [rootUrl, root] of mutableRoots) {
        if (rootUrl.length <= matchedLength) continue;
        if (!resolved.url.startsWith(rootUrl)) continue;
        match = root;
        matchedLength = rootUrl.length;
      }
      if (match === undefined) return resolved;
      const epoch =
        parent !== null && Number(parent[1]) === match.id
          ? parent[2]
          : match.epoch;
      const separator = resolved.url.includes("?") ? "&" : "?";
      return {
        ...resolved,
        url: `${resolved.url}${separator}bbPluginLoad=${match.id}.${epoch}`,
        shortCircuit: true,
      };
    },
  });
}

const PROVIDER_ICON_CONTENT_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

export function readPluginProviderIcon(
  rootDir: string,
  icon: string | undefined,
): { bytes: Uint8Array; contentType: string; hash: string } | null {
  if (icon === undefined || !isPluginOwnedIconPath(icon)) {
    return null;
  }
  const asset = icon;
  const contentType = PROVIDER_ICON_CONTENT_TYPES[extname(asset).toLowerCase()];
  if (contentType === undefined) {
    return null;
  }
  const resolved = resolve(rootDir, asset);
  if (!resolved.startsWith(resolve(rootDir) + sep)) {
    return null;
  }
  try {
    const bytes = new Uint8Array(readFileSync(resolved));
    return { bytes, contentType, hash: brandingAssetHash(bytes) };
  } catch {
    return null;
  }
}

function mutableRootDir(rootDir: string): string {
  try {
    return realpathSync(rootDir);
  } catch {
    return rootDir;
  }
}

function mutableRootUrl(canonicalDir: string): string {
  return pathToFileURL(join(canonicalDir, "/")).href;
}

function detachCommonJsModule(entry: NodeModule): void {
  const parent = entry.parent;
  if (parent === null || parent === undefined) return;
  const index = parent.children.indexOf(entry);
  if (index >= 0) parent.children.splice(index, 1);
}

function evictCommonJsCache(canonicalDir: string): Map<string, NodeModule> {
  const prefix = join(canonicalDir, "/");
  const cache = createRequire(import.meta.url).cache;
  const evicted = new Map<string, NodeModule>();
  for (const filename of Object.keys(cache)) {
    if (!filename.startsWith(prefix)) continue;
    const entry = cache[filename];
    if (entry !== undefined) {
      evicted.set(filename, entry);
      detachCommonJsModule(entry);
    }
    delete cache[filename];
  }
  return evicted;
}

function setMutableRootVersion(
  rootDir: string,
  version: string,
): { rootUrl: string; rollback: () => void } {
  registerMutableRootHooks();
  const canonicalDir = mutableRootDir(rootDir);
  const rootUrl = mutableRootUrl(canonicalDir);
  const previous = mutableRoots.get(rootUrl);
  if (previous?.version === version) {
    return { rootUrl, rollback: () => {} };
  }
  mutableRoots.set(rootUrl, {
    id: previous?.id ?? nextMutableRootId++,
    epoch: nextMutableRootEpoch++,
    version,
  });
  const evicted = evictCommonJsCache(canonicalDir);
  return {
    rootUrl,
    rollback: () => {
      if (previous === undefined) mutableRoots.delete(rootUrl);
      else mutableRoots.set(rootUrl, previous);
      const cache = createRequire(import.meta.url).cache;
      for (const [filename, entry] of evicted) {
        if (cache[filename] !== undefined) continue;
        cache[filename] = entry;
        const parent = entry.parent;
        if (
          parent !== null &&
          parent !== undefined &&
          !parent.children.includes(entry)
        ) {
          parent.children.push(entry);
        }
      }
    },
  };
}

export function forgetMutableRoot(rootDir: string): void {
  releaseMutableRoots([mutableRootUrl(mutableRootDir(rootDir))]);
}

function releaseMutableRoots(rootUrls: Iterable<string>): void {
  for (const rootUrl of rootUrls) {
    mutableRoots.delete(rootUrl);
    for (const parentUrl of builtinZodParentUrls) {
      if (parentUrl.startsWith(rootUrl)) builtinZodParentUrls.delete(parentUrl);
    }
  }
  if (mutableRoots.size > 0 || mutableRootHooks === null) return;
  mutableRootHooks.deregister();
  mutableRootHooks = null;
}

type PluginDevBuildKind = "frontend" | "host";

const DEV_BUILD_PROBLEM_LABELS: Record<PluginDevBuildKind, string> = {
  frontend: "frontend bundle build failed",
  host: "host bundle build failed",
};

const PREVIOUS_INSTANCE_KEPT = "the previous instance is still running";

const DEFAULT_LOAD_TIMEOUT_MS = 30_000;
const DEFAULT_PREPARATION_TIMEOUT_MS = 60_000;
const EARLIER_LOAD_STILL_WAITING =
  "an earlier load is still waiting on this plugin's files; reload it once they are readable";
const DEFAULT_SERVICE_STOP_TIMEOUT_MS = 5_000;
const DEFAULT_SERVICE_RESTART_BASE_MS = 1_000;
const SERVICE_RESTART_MAX_MS = 60_000;
const SERVICE_HEALTHY_RESET_MS = 5 * 60_000;

interface PluginLoadAttempt {
  readonly signal: AbortSignal;
  prepare<T>(work: () => Promise<T>): Promise<T>;
  endPreparation(): void;
}

function abortMessage(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason.message : String(reason);
}

interface ServiceInstance {
  id: string;
  service: ServiceRuntime;
  controller: AbortController;
  uncaughtError: { error: unknown } | undefined;
}

interface PluginRuntimeContext {
  machineEnrollments: MachineEnrollmentService | null;
  deps: PluginServiceDeps;
  includedBuiltinNames: ReadonlySet<string>;
  settingsChanged?: () => void;
  syncCliSkill?: () => Promise<void>;
}

export interface SafeModeActivationRefusalArgs {
  pluginId: string;
  provenance: InstalledPluginRow["provenance"];
  builtinName: string | null;
  action: "install" | "update";
}

export const PLUGIN_SAFE_MODE_DETAIL = "safe mode is on";

export interface PluginLoadHold {
  sources: readonly string[];
  detail: string;
  isActive(): Promise<boolean>;
}

function linkCallSignal(
  caller: AbortSignal,
  lifetime: AbortSignal,
): { signal: AbortSignal; unlink(): void } {
  const controller = new AbortController();
  const links = [caller, lifetime].map((source) => ({
    source,
    onAbort: () => {
      unlink();
      controller.abort(source.reason);
    },
  }));
  function unlink(): void {
    for (const { source, onAbort } of links) {
      source.removeEventListener("abort", onAbort);
    }
  }
  const aborted = links.find(({ source }) => source.aborted);
  if (aborted !== undefined) {
    controller.abort(aborted.source.reason);
  } else {
    for (const { source, onAbort } of links) {
      source.addEventListener("abort", onAbort, { once: true });
    }
  }
  return { signal: controller.signal, unlink };
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? text;
}

export function createPluginRuntime(context: PluginRuntimeContext) {
  const { deps } = context;
  const settingsChanged = context.settingsChanged ?? (() => {});
  const logger = deps.logger;
  const pluginLog = createPluginEventLog({
    dataDir: deps.dataDir,
    logger: deps.logger,
  });
  const loadTimeoutMs = deps.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
  const preparationTimeoutMs =
    deps.preparationTimeoutMs ?? DEFAULT_PREPARATION_TIMEOUT_MS;
  const serviceStopTimeoutMs =
    deps.serviceStopTimeoutMs ?? DEFAULT_SERVICE_STOP_TIMEOUT_MS;
  const serviceRestartBaseMs =
    deps.serviceRestartBaseMs ?? DEFAULT_SERVICE_RESTART_BASE_MS;

  const pendingProviders = new Set<LoadedPlugin>();
  function checkResourceClaims(plugin: LoadedPlugin) {
    const { handle, pluginId } = plugin;
    const ids = [
      ...handle.environmentProviders.keys(),
      ...handle.environmentCompositions.keys(),
    ];
    const machineIds = [...handle.machineProviders.keys()];
    if (!ids.length && !machineIds.length) return;
    for (const other of [...loaded.values(), ...pendingProviders]) {
      if (other.pluginId === pluginId) continue;
      for (const id of machineIds) {
        if (other.handle.machineProviders.has(id))
          throw Error("Machine provider already claimed: " + id);
      }
      for (const id of ids) {
        if (
          other.handle.environmentProviders.has(id) ||
          other.handle.environmentCompositions.has(id)
        )
          throw Error("Environment provider already claimed: " + id);
      }
    }
    pendingProviders.add(plugin);
  }
  const loaded = new Map<string, LoadedPlugin>();
  let serverBridgesHeldForLoadPass: string[] | null = null;
  const initializedSourceBuiltinIds = new Set<string>();
  deps.pendingInteractions?.setPluginDirectory({
    isLoaded: (pluginId) => loaded.has(pluginId),
  });
  const unavailableProviderRegistrations = new Map<
    string,
    Array<{ dispose(): void }>
  >();
  const withLifecycleLock = createKeyedLock<string>();
  const services = new ServiceGraph(
    (id, error) => {
      const message = `Committed service lifecycle failed: ${error instanceof Error ? error.message : String(error)}`;
      pluginLog.warn(id, message, error);
      setStatus(id, "degraded", message);
    },
    {
      settings: ({ pluginId, manifest }) =>
        manifest.settings && Object.keys(manifest.settings).length
          ? new ServiceSettings(deps.db, pluginId, manifest.settings)
          : undefined,
      read: () => {
        const installed = new Map(getServiceProviders(deps.db));
        for (const id of installed.keys()) {
          const [root = ""] = id.split("/");
          if (reservedServerRoots.has(root)) installed.delete(id);
        }
        return installed;
      },
      write: (id, pluginId) => setServiceProvider(deps.db, id, pluginId),
    },
  );
  const ai = builtinAiServices(deps, (id, error) =>
    pluginLog.warn(id, "AI service refresh failed", error),
  );
  const registrations = builtinRegistrations(
    deps.db,
    (id) => services.settings(id)?.values ?? {},
    (id, error) =>
      pluginLog.warn(id, "Discarded provider bridge failed to dispose", error),
  );
  const { storage } = registrations;
  const workspace = builtinWorkspace((id) => loaded.get(id)?.handle.api);
  const providerEnvironment = builtinProviderEnvironment();
  const lifecycle = builtinLifecycle();
  const threads = builtinThreads(
    deps,
    (id) => loaded.get(id)?.handle.api.sdk.threads,
  );
  const hosts = deps.hub.onChangedMessage
    ? [
        builtinHosts(deps, (id, error) =>
          pluginLog.warn(id, "Host change handler failed", error),
        ),
      ]
    : [];
  const changes = builtinChanges((id) => loaded.get(id)?.handle.api.sdk);
  async function ensureBuiltins() {
    const missing: ServiceSource[] = [];
    if (boundSdk && !services.has(changes[0]!.pluginId))
      missing.push(...changes);
    if (!services.has(storage.pluginId))
      missing.push(
        storage,
        ...registrations.sources,
        ...workspace,
        ...providerEnvironment.sources,
        ...lifecycle.sources,
        threads.dispatch,
        threads.purge,
        threads.source,
        ai,
        aiCoreConsumer(deps.aiServices),
        ...hosts,
      );
    if (missing.length) await services.install(...missing);
  }
  function updateServiceWaiters() {
    for (const id of services.ids()) {
      const detail = services.pending(id);
      if (detail)
        setStatus(
          id,
          services.settings(id)?.required ? "needs-configuration" : "degraded",
          detail,
        );
    }
  }
  const contexts = new ContextServices({
    async invoke(owner, label, run) {
      const result = await invokeWrapped(owner, label, run);
      if (!result.ok) throw result.cause ?? new Error(result.error);
      return result.value;
    },
    run: runEntry,
    discard: discardCandidate,
    suspend: suspendContext,
    retire: disposePluginInstance,
    wake: wakeContext,
  });
  async function runEntry(
    plugin: LoadedPlugin,
    factory: (api: BbPluginApi) => unknown,
  ) {
    const id = plugin.pluginId;
    await pluginCodeContext.run(id, () =>
      runEventLoopWork(`plugin:${id} load`, () =>
        runFactoryTimeBoxed(factory, plugin.handle.api),
      ),
    );
  }
  const waking = new Map<string, Promise<void>>();
  let shuttingDown = false;
  const withArtifactLock = createKeyedLock<string>();
  const withPluginOperationLock = createKeyedLock<string>();
  const loadAttempts = new Map<string, AbortController>();
  const abandonedLoadWork = new Map<string, Set<Promise<unknown>>>();
  const REGISTRATION_MUTATION_KEY = "plugin-registration-mutations";
  const builtinSourceWatchers: FSWatcher[] = [];

  const statuses = new Map<
    string,
    { status: PluginRuntimeStatus; detail: string | null }
  >();
  const baseStatuses = new Map<
    string,
    { status: PluginRuntimeStatus; detail: string | null }
  >();
  const devBuildProblems = new Map<
    string,
    Partial<Record<PluginDevBuildKind, string>>
  >();
  const statusListeners = new Map<
    string,
    Set<(status: PluginRuntimeStatus, detail: string | null) => void>
  >();
  const stabilizingPluginIds = new Set<string>();
  const appBundles = new Map<string, PluginAppBundleSnapshot>();
  const hostArtifacts =
    deps.pluginHostArtifacts ?? new PluginHostArtifactRegistry();
  const brandingAssets = new Map<string, PluginBrandingAssetSet>();
  const identities = new Map<
    string,
    { manifest: PluginManifest; brandingAssets: PluginBrandingAssetSet }
  >();
  const hungServices = new Map<string, Set<string>>();
  const needsConfiguration = new Map<string, string>();
  const registrationProblems = new Map<string, string>();
  const handlerStats = new Map<string, PluginHandlerStats>();
  let boundSdk: BbSdk | undefined;
  let boundLoopbackBaseUrl: string | undefined;
  const rpcCallers = createPluginRpcCallerRegistry();
  let loadHold: PluginLoadHold | null = null;

  function publishStatus(
    id: string,
    status: PluginRuntimeStatus,
    detail: string | null,
  ): void {
    statuses.set(id, { status, detail });
    for (const listener of statusListeners.get(id) ?? []) {
      listener(status, detail);
    }
  }

  function setStatus(
    id: string,
    status: PluginRuntimeStatus,
    detail: string | null = null,
  ): void {
    baseStatuses.set(id, { status, detail });
    const buildProblems = devBuildProblems.get(id);
    publishStatus(
      id,
      status,
      [detail, buildProblems?.frontend, buildProblems?.host]
        .filter((part): part is string => part !== null && part !== undefined)
        .join("; ") || null,
    );
  }

  function getStatus(row: Pick<InstalledPluginRow, "id" | "enabled">): {
    status: PluginRuntimeStatus;
    detail: string | null;
  } {
    return (
      statuses.get(row.id) ?? {
        status: row.enabled ? "starting" : "disabled",
        detail: null,
      }
    );
  }

  function setDevBuildProblem(
    id: string,
    kind: PluginDevBuildKind,
    message: string | null,
  ): void {
    const problems = devBuildProblems.get(id) ?? {};
    if (message === null) {
      if (problems[kind] === undefined) return;
      delete problems[kind];
    } else {
      problems[kind] = `${DEV_BUILD_PROBLEM_LABELS[kind]}: ${message}`;
    }
    if (Object.keys(problems).length === 0) devBuildProblems.delete(id);
    else devBuildProblems.set(id, problems);
    const base = baseStatuses.get(id);
    if (base !== undefined) setStatus(id, base.status, base.detail);
  }

  function statsFor(id: string): PluginHandlerStats {
    let stats = handlerStats.get(id);
    if (!stats) {
      stats = { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 };
      handlerStats.set(id, stats);
    }
    return stats;
  }

  function reportNeedsConfiguration(id: string, message: string): void {
    needsConfiguration.set(id, message);
    setStatus(id, "needs-configuration", message);
  }

  function reportRegistrationProblem(id: string, message: string): void {
    const reported = registrationProblems.get(id);
    if (reported?.split("; ").includes(message)) return;
    const problems =
      reported === undefined ? message : `${reported}; ${message}`;
    registrationProblems.set(id, problems);
    pluginLog.warn(id, message);
    if (statuses.get(id)?.status === "running") {
      setStatus(id, "running", problems);
    }
  }

  function findAgentToolOwner(
    name: string,
    excludePluginId: string,
  ): string | undefined {
    for (const [otherId, plugin] of loaded) {
      if (otherId === excludePluginId) continue;
      if (plugin.handle.agentTools.some((tool) => tool.name === name)) {
        return otherId;
      }
    }
    return undefined;
  }

  const serviceContext = new AsyncLocalStorage<ServiceInstance>();

  function runService(id: string, service: ServiceRuntime): void {
    const controller = new AbortController();
    service.controller = controller;
    service.state = "running";
    service.startedAt = Date.now();
    const instance: ServiceInstance = {
      id,
      service,
      controller,
      uncaughtError: undefined,
    };
    const current = serviceContext.run(instance, () =>
      runEventLoopWork(`plugin:${id} service ${service.record.name}`, () =>
        service.record.start(controller.signal),
      ),
    );
    service.current = current;
    current.then(
      () =>
        instance.uncaughtError === undefined
          ? onServiceSettled(id, service, { crashed: false })
          : onServiceSettled(id, service, {
              crashed: true,
              error: instance.uncaughtError.error,
            }),
      (error: unknown) =>
        onServiceSettled(id, service, {
          crashed: true,
          error: instance.uncaughtError?.error ?? error,
        }),
    );
  }

  const reportedStaleErrors = new WeakSet<PluginContextStaleError>();
  const pluginCodeLocations = new Map<string, string>();
  const pluginCodeContext = new AsyncLocalStorage<string>();

  function listPluginCodeOwners(): { location: string; owner: string }[] {
    return [...pluginCodeLocations].map(([location, pluginId]) => ({
      location,
      owner: `plugin:${pluginId}`,
    }));
  }

  function pluginOwningStack(error: unknown): string | undefined {
    if (!(error instanceof Error) || typeof error.stack !== "string") {
      return undefined;
    }
    for (const [location, pluginId] of pluginCodeLocations) {
      if (error.stack.includes(location)) return pluginId;
    }
    return undefined;
  }

  function reportStaleError(error: unknown): boolean {
    if (!(error instanceof PluginContextStaleError)) return false;
    if (!reportedStaleErrors.has(error)) {
      reportedStaleErrors.add(error);
      pluginLog.warn(error.pluginId, error.message, error);
    }
    return true;
  }

  function hasCodeFrames(error: unknown): boolean {
    if (!(error instanceof Error) || typeof error.stack !== "string")
      return false;
    return error.stack.split("\n").some((line) => {
      const location = /^\s+at (?:async )?(?:.*\()?(.+):\d+:\d+\)?$/.exec(
        line,
      )?.[1];
      return location !== undefined && !location.startsWith("node:");
    });
  }

  function containPluginError(error: unknown): boolean {
    if (reportStaleError(error)) return true;
    const stackOwner = pluginOwningStack(error);
    const pluginId =
      stackOwner ??
      (hasCodeFrames(error) ? undefined : pluginCodeContext.getStore());
    if (pluginId === undefined) return false;
    const message = error instanceof Error ? error.message : String(error);
    pluginLog.warn(
      pluginId,
      stackOwner === undefined
        ? `uncaught error from work this plugin started (its stack names no code): ${message}`
        : `uncaught error: ${message}`,
      error,
    );
    if (statuses.get(pluginId)?.status === "running") {
      setStatus(pluginId, "running", `uncaught error: ${message}`);
    }
    return true;
  }

  function handleUncaughtException(error: unknown): boolean {
    const instance = serviceContext.getStore();
    if (instance === undefined) return containPluginError(error);
    const { id, service, controller } = instance;
    const name = service.record.name;
    const message = error instanceof Error ? error.message : String(error);
    if (service.controller !== controller || service.disposed) {
      pluginLog.warn(
        id,
        `service ${name} raised an uncaught exception from a stopped run: ${message}`,
      );
      return true;
    }
    if (instance.uncaughtError !== undefined) return true;
    instance.uncaughtError = { error };
    pluginLog.warn(
      id,
      `service ${name} raised an uncaught exception outside start(): ${message} — aborting it`,
      error,
    );
    const current = service.current;
    controller.abort();
    if (current === null) return true;
    void settledWithin(current, serviceStopTimeoutMs).then((settled) => {
      if (settled || service.controller !== controller || service.disposed) {
        return;
      }
      setStatus(
        id,
        "degraded",
        `service ${name} did not stop after an uncaught exception`,
      );
      pluginLog.warn(
        id,
        `service ${name} did not stop within ${serviceStopTimeoutMs}ms of its uncaught exception — plugin degraded until it does`,
      );
    });
    return true;
  }

  function onServiceSettled(
    id: string,
    service: ServiceRuntime,
    outcome: { crashed: false } | { crashed: true; error: unknown },
  ): void {
    service.current = null;
    service.controller = null;
    if (service.disposed) return;
    const name = service.record.name;
    if (!outcome.crashed) {
      service.state = "stopped";
      pluginLog.info(id, `service ${name} stopped`);
      return;
    }
    if (isNeedsConfigurationError(outcome.error)) {
      service.state = "stopped";
      reportNeedsConfiguration(
        id,
        outcome.error.message || `service ${name} needs configuration`,
      );
      pluginLog.info(
        id,
        `service ${name} needs configuration; not restarting until reload`,
      );
      return;
    }
    const message =
      outcome.error instanceof Error
        ? outcome.error.message
        : String(outcome.error);
    if (stabilizingPluginIds.has(id)) {
      service.state = "stopped";
      setStatus(id, "error", `service ${name} crashed: ${message}`);
      pluginLog.warn(
        id,
        `service ${name} crashed during activation: ${message}`,
      );
      return;
    }
    if (Date.now() - service.startedAt >= SERVICE_HEALTHY_RESET_MS) {
      service.consecutiveCrashes = 0;
    }
    const delayMs = calculateExponentialBackoffDelay({
      attempt: service.consecutiveCrashes + 1,
      baseDelayMs: serviceRestartBaseMs,
      maxDelayMs: SERVICE_RESTART_MAX_MS,
    });
    service.consecutiveCrashes += 1;
    service.state = "backoff";
    pluginLog.warn(
      id,
      `service ${name} crashed: ${message} — restarting in ${delayMs}ms`,
    );
    const timer = setTimeout(() => {
      service.restartTimer = null;
      if (!service.disposed) runService(id, service);
    }, delayMs);
    timer.unref?.();
    service.restartTimer = timer;
  }

  function cancelServices(plugin: LoadedPlugin) {
    for (const service of plugin.services) {
      service.disposed = true;
      if (service.restartTimer !== null) {
        clearTimeout(service.restartTimer);
        service.restartTimer = null;
      }
      service.controller?.abort();
    }
  }

  async function stopServices(id: string, plugin: LoadedPlugin): Promise<void> {
    cancelServices(plugin);
    for (const service of plugin.services) {
      const current = service.current;
      const name = service.record.name;
      if (current !== null) {
        const stopped = await settledWithin(current, serviceStopTimeoutMs);
        if (!stopped) {
          let hung = hungServices.get(id);
          if (!hung) {
            hung = new Set();
            hungServices.set(id, hung);
          }
          hung.add(name);
          setStatus(id, "degraded", `service ${name} did not stop`);
          pluginLog.warn(
            id,
            `service ${name} did not stop within ${serviceStopTimeoutMs}ms — plugin degraded until it does`,
          );
          void current.then(
            () => onHungServiceSettled(id, name),
            () => onHungServiceSettled(id, name),
          );
        }
      }
      service.state = "stopped";
    }
  }

  function onHungServiceSettled(id: string, name: string): void {
    const hung = hungServices.get(id);
    if (!hung) return;
    hung.delete(name);
    if (hung.size === 0) hungServices.delete(id);
    pluginLog.info(
      id,
      `service ${name} eventually stopped — reload to recover`,
    );
  }

  const recordOwners = new WeakMap<object, LoadedPlugin>();

  function ownedRecord<R extends object>(record: R, owner: LoadedPlugin): R {
    recordOwners.set(record, owner);
    return record;
  }

  /**
   * The handlers registered for one hook, in plugin install order (the `loaded`
   * map's insertion order, which is the order `listInstalledPlugins` returns).
   */
  function listPluginHooks<K extends PluginHookName>(
    hook: K,
  ): PluginHookRegistration<K>[] {
    const bound = new Map<string, PluginHookRegistration<K>[]>();
    for (const registration of threads.hooks(hook)) {
      const group = bound.get(registration.pluginId) ?? [];
      group.push(registration);
      bound.set(registration.pluginId, group);
    }
    const registrations: PluginHookRegistration<K>[] = [];
    for (const [id, plugin] of loaded) {
      for (const registration of bound.get(id) ?? [])
        registrations.push(
          ownedRecord(
            { ...registration, lifetime: plugin.stopping.signal },
            plugin,
          ),
        );
      const handler = plugin.handle.hooks[hook];
      if (handler !== null) {
        registrations.push(
          ownedRecord(
            {
              pluginId: id,
              handler,
              lifetime: plugin.stopping.signal,
              detached: () =>
                !plugin.stopping.signal.aborted &&
                plugin.handle.hooks[hook] !== handler,
            },
            plugin,
          ),
        );
      }
    }
    return registrations;
  }

  function resolveRegisteredProviderIcon(
    pluginId: string,
    plugin: LoadedPlugin,
    icon: string | null,
  ): ReturnType<typeof readPluginProviderIcon> {
    const declared = icon === null ? null : parseNamespacedGlyph(icon);
    return declared !== null
      ? (brandingAssets.get(pluginId)?.icons.get(declared.name) ?? null)
      : readPluginProviderIcon(plugin.manifest.rootDir, icon ?? undefined);
  }

  function listPluginEnvironmentCompositions() {
    return Array.from(loaded).flatMap(([pluginId, plugin]) =>
      Array.from(
        plugin.handle.environmentCompositions.values(),
        (composition) => {
          const icon = resolveRegisteredProviderIcon(
            pluginId,
            plugin,
            composition.icon,
          );
          return ownedRecord(
            { pluginId, composition, ...(icon === null ? {} : { icon }) },
            plugin,
          );
        },
      ),
    );
  }

  function collectUniqueProviderRecords<
    P extends { id: string; icon: string | null },
  >(kindLabel: string, select: (plugin: LoadedPlugin) => Iterable<P>) {
    const records: Array<{
      pluginId: string;
      provider: P;
      icon?: NonNullable<ReturnType<typeof readPluginProviderIcon>>;
    }> = [];
    const seen = new Set<string>();
    for (const [pluginId, plugin] of loaded) {
      for (const provider of select(plugin)) {
        if (seen.has(provider.id)) {
          pluginLog.warn(
            pluginId,
            `${kindLabel} provider "${provider.id}" is already registered by another plugin; ignoring`,
          );
          continue;
        }
        seen.add(provider.id);
        const icon = resolveRegisteredProviderIcon(
          pluginId,
          plugin,
          provider.icon,
        );
        records.push(
          ownedRecord(
            { pluginId, provider, ...(icon === null ? {} : { icon }) },
            plugin,
          ),
        );
      }
    }
    return records;
  }

  function listPluginEnvironmentProviders(): PluginEnvironmentProviderRecord[] {
    return collectUniqueProviderRecords("environment", (plugin) =>
      plugin.handle.environmentProviders.values(),
    );
  }

  function getPluginEnvironmentProvider(
    id: string,
  ): PluginEnvironmentProviderRecord | undefined {
    return listPluginEnvironmentProviders().find(
      (record) => record.provider.id === id,
    );
  }

  function listPluginServerAccessProviders() {
    return [...loaded]
      .filter(([, plugin]) => plugin.handle.serverAccessProviders.size > 0)
      .map(([pluginId, plugin]) => ({
        pluginId,
        plugin,
        installedAt:
          getInstalledPlugin(deps.db, pluginId)?.installedAt ??
          Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => a.installedAt - b.installedAt)
      .flatMap(({ pluginId, plugin }) =>
        [...plugin.handle.serverAccessProviders.values()].map((provider) =>
          ownedRecord({ pluginId, provider }, plugin),
        ),
      );
  }

  function listPluginMachineProviders(): PluginMachineProviderRecord[] {
    return collectUniqueProviderRecords("machine", (plugin) =>
      plugin.handle.machineProviders.values(),
    );
  }

  function getPluginMachineProvider(
    id: string,
  ): PluginMachineProviderRecord | undefined {
    return listPluginMachineProviders().find(
      (record) => record.provider.id === id,
    );
  }

  function hasThreadEventHandlers(event: PluginThreadEventName): boolean {
    if (threads.listeners(event).length || lifecycle.listeners(event).length)
      return true;
    if (loaded.size === 0) return false;
    for (const plugin of loaded.values()) {
      if (plugin.handle.threadEventHandlers[event].length > 0) return true;
    }
    return false;
  }

  type PluginInvocationOutcome<T> =
    | { ok: true; value: T }
    | { ok: false; error: string; cause: unknown };

  async function invokeWrapped<T>(
    instance: LoadedPlugin,
    label: string,
    run: (signal: AbortSignal) => T | Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<PluginInvocationOutcome<T>> {
    const id = instance.pluginId;
    const released = instance.released.signal;
    if (released.aborted) {
      return {
        ok: false,
        error: `${label} not started: plugin "${id}" was reloaded or disabled`,
        cause: undefined,
      };
    }
    const lifetime = instance.stopping.signal.aborted
      ? released
      : instance.stopping.signal;
    const call =
      callerSignal === undefined
        ? { signal: lifetime, unlink: () => {} }
        : linkCallSignal(callerSignal, lifetime);
    const signal = call.signal;
    const stats = statsFor(id);
    const startedAt = performance.now();
    const execution = pluginCodeContext.run(id, () =>
      runEventLoopWork(`plugin:${id} ${label}`, () => run(signal)),
    );
    const settled = execution.then(
      () => undefined,
      () => undefined,
    );
    instance.invocations.add(settled);
    void settled.then(() => {
      call.unlink();
      instance.invocations.delete(settled);
      const elapsedMs = performance.now() - startedAt;
      stats.count += 1;
      stats.totalMs += elapsedMs;
      if (elapsedMs > stats.maxMs) stats.maxMs = elapsedMs;
    });
    let releaseCaller: (() => void) | undefined;
    const callerReleased = new Promise<never>((_resolve, reject) => {
      releaseCaller = () =>
        reject(
          new Error(
            `plugin "${id}" was reloaded or disabled before ${label} finished`,
          ),
        );
      released.addEventListener("abort", releaseCaller, { once: true });
    });
    try {
      return {
        ok: true,
        value: await Promise.race([execution, callerReleased]),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stats.errorCount += 1;
      if (!reportStaleError(error)) {
        pluginLog.warn(id, `${label} failed: ${message}`, error);
        if (
          loaded.get(id) === instance &&
          statuses.get(id)?.status === "running"
        ) {
          setStatus(id, "running", `${label} failed: ${message}`);
        }
      }
      return { ok: false, error: message, cause: error };
    } finally {
      if (releaseCaller !== undefined) {
        released.removeEventListener("abort", releaseCaller);
      }
      void execution.catch((error: unknown) => {
        if (released.aborted && !reportStaleError(error)) {
          pluginLog.warn(
            id,
            `${label} failed after its caller was released: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    }
  }

  async function invokeOwned<T>(
    record: object,
    label: string,
    run: () => Promise<T>,
  ): Promise<PluginHookInvocation<T>> {
    const owner = recordOwners.get(record);
    if (owner === undefined) {
      return { ok: false, error: `${label} has no loaded plugin owner` };
    }
    const outcome = await invokeWrapped(owner, label, () => run());
    return outcome.ok
      ? { ok: true, value: outcome.value }
      : { ok: false, error: outcome.error };
  }

  async function drainInvocations(instance: LoadedPlugin): Promise<void> {
    if (instance.invocations.size === 0) return;
    const drained = await settledWithin(
      Promise.all([...instance.invocations]),
      serviceStopTimeoutMs,
    );
    if (!drained) {
      pluginLog.warn(
        instance.pluginId,
        `${instance.invocations.size} in-flight invocation(s) did not settle before dispose; releasing their callers`,
      );
    }
  }

  async function waitForWebSocketsClosed(
    instance: LoadedPlugin,
  ): Promise<void> {
    const deadline = Date.now() + serviceStopTimeoutMs;
    while (
      instance.handle.websocketRoutes.some((route) => route.sockets.size > 0) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /**
   * Fire-and-forget dispatch: the lifecycle seam returns immediately; the
   * payload is assembled and handlers run on the next macrotask, after the
   * transition (and any surrounding transaction) has settled. Handlers are
   * looked up live at dispatch time, so a plugin disposed in between
   * receives nothing. A plugin's events for a thread its own in-flight
   * `threads.spawn` or `threads.fork` may have created wait in its
   * `threadEventGate` until that call has returned to it, so the plugin has
   * recorded the thread before it hears how the thread's turn went.
   *
   * A builder may return null for "on second look there is nothing to
   * announce" — a `turn.failed` on a thread that never dispatched a turn, say.
   * The builder runs only when a handler is listening, so that second look
   * costs nothing on a stock install.
   */
  function emitThreadEvent<E extends PluginThreadEventName>(
    event: E,
    buildPayload: () => PluginThreadEventPayloads[E] | null,
  ): void {
    if (!hasThreadEventHandlers(event)) return;
    setImmediate(() => {
      let payload: PluginThreadEventPayloads[E] | null;
      try {
        payload = buildPayload();
      } catch (error) {
        logger.warn(
          `failed to build ${event} plugin event payload: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }
      if (payload === null) return;
      const delivered = payload;
      const thread = threadOfEvent(event, delivered);
      const subject =
        thread === null
          ? null
          : {
              threadId: thread.threadId,
              createdAt: () =>
                thread.createdAt ??
                getThread(deps.db, thread.threadId)?.createdAt ??
                null,
            };
      const dispatch = (
        listeners: ReturnType<typeof threads.listeners>,
        payload: () => unknown,
      ) => {
        for (const listener of listeners) {
          const plugin = loaded.get(listener.pluginId);
          if (!plugin) continue;
          plugin.handle.threadEventGate.deliver(subject, () => {
            if (loaded.get(listener.pluginId) !== plugin || listener.detached())
              return;
            void invokeWrapped(plugin, event + " handler", () =>
              listener(payload()),
            );
          });
        }
      };
      if (thread)
        dispatch(threads.listeners(event), () =>
          threads.notification(event, thread.threadId, delivered),
        );
      dispatch(lifecycle.listeners(event), () =>
        lifecycle.notification(event, delivered),
      );
      for (const plugin of loaded.values()) {
        if (plugin.handle.threadEventHandlers[event].length === 0) continue;
        plugin.handle.threadEventGate.deliver(subject, () => {
          if (loaded.get(plugin.pluginId) !== plugin) return;
          for (const handler of [...plugin.handle.threadEventHandlers[event]]) {
            void invokeWrapped(plugin, `${event} handler`, () =>
              handler(delivered),
            );
          }
        });
      }
    });
  }

  function buildQueuedMessageEventEmitter(
    event: Extract<PluginThreadEventName, `message.${string}`>,
  ): (entry: ThreadQueuedMessage) => void {
    return (entry) => {
      emitThreadEvent(event, () => ({ entry }));
    };
  }

  function buildThreadDto(thread: Thread) {
    return toThreadResponseFromThread(
      {
        db: deps.db,
        hub: deps.hub,
        providerRegistry: deps.providerRegistry ?? {
          supportsSessionRewind: () => false,
        },
      },
      { thread },
    );
  }

  function checkEngineRange(manifest: PluginManifest): string | undefined {
    if (!manifest.bbEngineRange) return undefined;
    const version = semver.coerce(deps.appVersion);
    if (!version) {
      logger.warn(
        `cannot parse app version "${deps.appVersion}" for engines check; skipping`,
      );
      return undefined;
    }
    if (version.major === 0 && version.minor === 0 && version.patch === 0) {
      return undefined;
    }
    if (!semver.satisfies(version, manifest.bbEngineRange)) {
      return `requires bb ${manifest.bbEngineRange}, this is ${version.version}`;
    }
    return undefined;
  }

  function checkPluginSdkRange(manifest: PluginManifest): string | undefined {
    if (!manifest.bbPluginSdkRange) return undefined;
    if (!isPluginSdkRangeSatisfied(manifest.bbPluginSdkRange)) {
      return pluginSdkRangeProblem(manifest.bbPluginSdkRange);
    }
    return undefined;
  }

  async function runFactoryTimeBoxed(
    factory: (api: BbPluginApi) => unknown,
    api: BbPluginApi,
  ): Promise<void> {
    await raceTimeout(
      Promise.resolve(factory(api)),
      loadTimeoutMs,
      `load timed out after ${loadTimeoutMs}ms`,
    );
  }

  function sourceKind(source: string): "path" | "git" | "npm" | "builtin" {
    try {
      return parsePluginSource(source).kind;
    } catch {
      return "path";
    }
  }

  function isPackagedBuiltinEntry(args: {
    kind: ReturnType<typeof sourceKind>;
    manifest: PluginManifest;
    rootDir: string;
    artifact: "app" | "server" | "host";
  }): boolean {
    const entry = {
      app: args.manifest.appEntry,
      server: args.manifest.serverEntry,
      host: args.manifest.hostEntry,
    }[args.artifact];
    return (
      args.kind === "builtin" &&
      entry === resolve(args.rootDir, "dist", `${args.artifact}.js`)
    );
  }

  async function packagedBuiltinArtifactProblem(
    row: InstalledPluginRow,
    manifest: PluginManifest,
  ): Promise<string | null> {
    const kind = sourceKind(row.source);
    if (
      !isPackagedBuiltinEntry({
        kind,
        manifest,
        rootDir: row.rootDir,
        artifact: "server",
      })
    ) {
      return null;
    }
    async function validate(
      artifact: "server" | "app" | "host",
    ): Promise<string | null> {
      let raw: string;
      try {
        raw = await readFile(
          join(row.rootDir, "dist", `${artifact}.meta.json`),
          "utf8",
        );
      } catch {
        return `${artifact} artifact for plugin "${manifest.id}" is missing dist/${artifact}.meta.json`;
      }
      return validatePluginArtifactMeta({
        artifact,
        raw,
        pluginId: manifest.id,
        pluginVersion: manifest.version,
      });
    }
    const serverProblem = await validate("server");
    if (serverProblem !== null) return serverProblem;
    if (
      isPackagedBuiltinEntry({
        kind,
        manifest,
        rootDir: row.rootDir,
        artifact: "app",
      })
    ) {
      const appProblem = await validate("app");
      if (appProblem !== null) return appProblem;
    }
    if (
      isPackagedBuiltinEntry({
        kind,
        manifest,
        rootDir: row.rootDir,
        artifact: "host",
      })
    ) {
      return validate("host");
    }
    return null;
  }

  function isBuiltinPluginId(id: string): boolean {
    const row = getInstalledPlugin(deps.db, id);
    return row !== undefined && row.provenance === "builtin";
  }

  function isPrebuiltServerSdkCompatible(
    meta: { sdkMajor: number; sdkVersion: string } | null,
  ): boolean {
    if (meta === null) return false;
    if (meta.sdkMajor !== PLUGIN_SDK_MAJOR) return false;
    if (PLUGIN_SDK_MAJOR === 0) return meta.sdkVersion === PLUGIN_SDK_VERSION;
    return true;
  }

  type ResolvedServerEntry = {
    path: string;
    digest: string;
    loader: "cjs" | "esm";
  };

  async function packageScopeIsEsm(
    entryPath: string,
    rootDir: string,
  ): Promise<boolean> {
    const directories = [dirname(entryPath), rootDir];
    for (const directory of new Set(directories)) {
      try {
        const parsed: unknown = JSON.parse(
          await readFile(join(directory, "package.json"), "utf8"),
        );
        if (typeof parsed !== "object" || parsed === null) return false;
        if ("type" in parsed) return Reflect.get(parsed, "type") === "module";
      } catch {}
    }
    return false;
  }

  async function serviceArtifact(
    row: InstalledPluginRow,
    manifest: PluginManifest,
  ) {
    const path = manifest.serverEntry;
    let raw: string;
    try {
      raw = await readFile(
        join(row.rootDir, "dist", "server.meta.json"),
        "utf8",
      );
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return;
      throw error;
    }
    const entry = installedServiceEntry(
      raw,
      row.id,
      manifest.packageName,
      manifest.version,
    );
    if (!entry) return;
    if (!isPrebuiltServerSdkCompatible(parsePluginAppBundleMeta(raw)))
      throw Error(
        "Incompatible server service SDK version; rebuild the artifact",
      );
    if (!(await packageScopeIsEsm(path, row.rootDir)))
      throw Error("A server service artifact must be an ES module");
    const { digest } = await hashFile(path);
    const url = pathToFileURL(path);
    url.searchParams.set("bb-service", digest);
    const owners = entry.v1Owner
      ? new WeakMap<AbortSignal, LoadedPlugin>()
      : undefined;
    const source = serverServiceSource(entry, async (signal) => {
      if ((await hashFile(path)).digest !== digest)
        throw Error(`Service entry changed before activation: ${row.id}`);
      pluginCodeLocations.set(url.href, row.id);
      if (owners)
        bindOwnerImports(
          url.href,
          signal,
          usesServerZodRuntime(row.sourceKind, path),
        );
      const module: unknown = await import(url.href);
      if (!owners) return module;
      signal.throwIfAborted();
      const owner = owners.get(signal);
      owners.delete(signal);
      if (
        !owner ||
        !module ||
        typeof module !== "object" ||
        !("default" in module) ||
        typeof module.default !== "function"
      )
        throw Error("A V1 owner requires a server factory");
      const factory = module.default;
      return factory(owner.handle.api);
    });
    return { source, owners };
  }

  async function resolveServerEntry(
    row: InstalledPluginRow,
    manifest: PluginManifest,
  ): Promise<ResolvedServerEntry> {
    async function buildSource(
      serverEntry = manifest.serverEntry,
    ): Promise<ResolvedServerEntry> {
      const built = await withArtifactLock(`server:${row.id}`, async () =>
        buildCachedPluginServer({
          rootDir: row.rootDir,
          dataDir: deps.dataDir,
          pluginId: row.id,
          sdkVersion: PLUGIN_SDK_VERSION,
          bbVersion: deps.appVersion,
          validatedConfig: {
            serverEntry,
            packageName: manifest.packageName,
            pluginVersion: manifest.version,
          },
          toolchain: () => getPluginBuildToolchain(deps),
          runtimeImports: {
            [PLUGIN_SDK_SPECIFIER]: {
              path: pluginSdkRuntimeEntry,
            },
            [LEGACY_PLUGIN_SDK_SPECIFIER]: {
              path: pluginSdkRuntimeEntry,
            },
            "better-sqlite3": {
              path: runtimeRequire.resolve("better-sqlite3"),
              external: true,
            },
          },
          fallbackResolve: (specifier) => {
            try {
              const resolved = import.meta.resolve(specifier);
              return resolved.startsWith("file:")
                ? fileURLToPath(resolved)
                : resolved;
            } catch {}
            try {
              return runtimeRequire.resolve(specifier);
            } catch {
              return undefined;
            }
          },
        }),
      );
      logPluginBuildWarnings({
        pluginLog,
        pluginId: row.id,
        warnings: built.warnings,
      });
      return { path: built.path, digest: built.digest, loader: "cjs" };
    }
    if (row.sourceKind === "path") return buildSource();
    if (
      row.sourceKind === "builtin" &&
      !isPackagedBuiltinEntry({
        kind: row.sourceKind,
        manifest,
        rootDir: row.rootDir,
        artifact: "server",
      })
    ) {
      if (
        initializedSourceBuiltinIds.has(row.id) ||
        BUNDLED_PLUGINS.some(
          (plugin) =>
            plugin.name === row.sourceBuiltinName && plugin.buildsFromSource,
        )
      ) {
        return buildSource();
      }
      initializedSourceBuiltinIds.add(row.id);
      const { digest } = await hashFile(manifest.serverEntry);
      return { path: manifest.serverEntry, digest, loader: "esm" };
    }
    const distJsPath = join(row.rootDir, "dist", "server.js");
    try {
      await stat(distJsPath);
    } catch {
      return buildSource();
    }
    const raw = await readFile(
      join(row.rootDir, "dist", "server.meta.json"),
      "utf8",
    ).catch(() => null);
    if (raw !== null && declaresServices(raw, "server"))
      throw Error(
        "A server service artifact requires bb.server to name ./dist/server.js",
      );
    const meta = raw === null ? null : parsePluginAppBundleMeta(raw);
    if (!isPrebuiltServerSdkCompatible(meta)) {
      pluginLog.warn(
        row.id,
        `ignoring prebuilt dist/server.js (built with SDK ${meta?.sdkVersion ?? "unknown"}, running SDK is ${PLUGIN_SDK_VERSION}) — loading from source`,
      );
      return buildSource();
    }
    const { digest } = await hashFile(distJsPath);
    if (await packageScopeIsEsm(distJsPath, row.rootDir)) {
      return { path: distJsPath, digest, loader: "esm" };
    }
    return buildSource(distJsPath);
  }

  async function loadAppBundleCandidate(
    row: InstalledPluginRow,
    manifest: PluginManifest,
  ): Promise<{
    snapshot: PluginAppBundleSnapshot;
    problem: string | null;
  }> {
    if (manifest.appEntry === undefined) {
      return {
        snapshot: { state: { hasApp: false, bundle: null }, assets: null },
        problem: null,
      };
    }
    const service = await readAppServiceArtifact(row.rootDir, manifest, row.id);
    if (service) {
      const snapshot = await loadPluginAppBundle(row.id, row.rootDir, service);
      if (!snapshot.state.bundle)
        throw Error("Missing app service bundle or chunk: " + row.id);
      return { snapshot, problem: null };
    }
    const kind = row.sourceKind;
    if (
      (kind === "path" || kind === "builtin") &&
      !isPackagedBuiltinEntry({
        kind,
        manifest,
        rootDir: row.rootDir,
        artifact: "app",
      })
    ) {
      const meta = await readPluginAppBundleMeta(row.rootDir);
      const sdkChanged = meta?.sdkVersion !== PLUGIN_SDK_VERSION;
      const sourceChanged =
        !sdkChanged && (await isMutableArtifactStale(row.rootDir, "app"));
      if (sdkChanged || sourceChanged) {
        const reason = sdkChanged
          ? `built with SDK ${meta?.sdkVersion ?? "unknown"}, running SDK is ${PLUGIN_SDK_VERSION}`
          : "plugin source is newer than dist/app.js";
        pluginLog.info(row.id, `rebuilding frontend bundle (${reason})`);
        try {
          const app = await buildPluginApp(
            row.rootDir,
            deps.appVersion,
            await getPluginBuildToolchain(deps),
            { minify: true, hostProvidedZod: true },
          );
          logPluginBuildWarnings({
            pluginLog,
            pluginId: row.id,
            warnings: app.migrationWarnings,
          });
          setDevBuildProblem(row.id, "frontend", null);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          pluginLog.warn(row.id, `frontend bundle rebuild failed: ${message}`);
          return {
            snapshot: { state: { hasApp: true, bundle: null }, assets: null },
            problem: `frontend bundle rebuild failed: ${message}`,
          };
        }
      }
    }
    return {
      snapshot: await loadPluginAppBundle(row.id, row.rootDir),
      problem: null,
    };
  }

  async function loadHostArtifactCandidate(
    row: InstalledPluginRow,
    manifest: PluginManifest,
  ): Promise<Omit<PluginHostArtifactSnapshot, "generation"> | null> {
    if (manifest.hostEntry === undefined) return null;
    const kind = row.sourceKind;
    const metaPath = join(row.rootDir, "dist", "host.meta.json");
    const prebuiltMachine =
      kind === "path" &&
      manifest.hostEntry === resolve(row.rootDir, "dist", "host.js") &&
      (await readFile(metaPath, "utf8").then(
        (raw) => declaresServices(raw, "host"),
        () => false,
      ));
    if (
      !prebuiltMachine &&
      (kind === "path" || kind === "builtin") &&
      !isPackagedBuiltinEntry({
        kind,
        manifest,
        rootDir: row.rootDir,
        artifact: "host",
      })
    ) {
      if (
        !(await isMutablePluginHostReusable({
          dataDir: deps.dataDir,
          pluginId: row.id,
          pluginVersion: manifest.version,
          rootDir: row.rootDir,
          bbVersion: deps.appVersion,
        }))
      ) {
        await buildMutablePluginHost({
          dataDir: deps.dataDir,
          pluginId: row.id,
          rootDir: row.rootDir,
          bbVersion: deps.appVersion,
          toolchain: await getPluginBuildToolchain(deps),
        });
        setDevBuildProblem(row.id, "host", null);
      }
    }
    const jsPath = join(row.rootDir, "dist", "host.js");
    const artifactStats = await stat(jsPath).catch((error) => {
      throw new Error(
        `host artifact for plugin "${manifest.id}" is missing or unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (artifactStats.size > HOST_ARTIFACT_MAX_BYTES) {
      throw new Error(
        `host artifact for plugin "${manifest.id}" exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
      );
    }
    const [artifact, rawMeta] = await Promise.all([
      hashFile(jsPath),
      readFile(metaPath, "utf8"),
    ]).catch((error) => {
      throw new Error(
        `host artifact for plugin "${manifest.id}" is missing or unreadable: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (artifact.byteLength > HOST_ARTIFACT_MAX_BYTES) {
      throw new Error(
        `host artifact for plugin "${manifest.id}" exceeds the ${HOST_ARTIFACT_MAX_BYTES} byte limit`,
      );
    }
    const metadataProblem = validatePluginArtifactMeta({
      artifact: "host",
      raw: rawMeta,
      pluginId: manifest.id,
      pluginVersion: manifest.version,
    });
    if (metadataProblem !== null) throw new Error(metadataProblem);
    const parsed: unknown = JSON.parse(rawMeta);
    const declaredDigest =
      typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "artifactDigest")
        : undefined;
    const machineServices = readMachineServices(parsed, row.id);
    if (
      machineServices &&
      !isPrebuiltServerSdkCompatible(parsePluginAppBundleMeta(rawMeta))
    )
      throw Error(
        "Incompatible machine service SDK version; rebuild the artifact",
      );
    const digest = artifact.digest;
    if (declaredDigest !== digest) {
      throw new Error(
        `host artifact for plugin "${manifest.id}" has digest ${String(declaredDigest)}, expected ${digest}`,
      );
    }
    return {
      path: jsPath,
      byteLength: artifact.byteLength,
      digest,
      ...(machineServices ? { machineServices } : {}),
    };
  }

  function abandonLoadWork(pluginId: string, work: Promise<unknown>): void {
    let pending = abandonedLoadWork.get(pluginId);
    if (pending === undefined) {
      pending = new Set();
      abandonedLoadWork.set(pluginId, pending);
    }
    const tracked = pending;
    tracked.add(work);
    const settle = () => {
      tracked.delete(work);
      if (tracked.size === 0 && abandonedLoadWork.get(pluginId) === tracked) {
        abandonedLoadWork.delete(pluginId);
      }
    };
    work.then(settle, settle);
  }

  function startLoadAttempt(pluginId: string): PluginLoadAttempt {
    const controller = new AbortController();
    loadAttempts.set(pluginId, controller);
    if ((abandonedLoadWork.get(pluginId)?.size ?? 0) > 0) {
      controller.abort(new Error(EARLIER_LOAD_STILL_WAITING));
    }
    const deadline = setTimeout(() => {
      controller.abort(
        new Error(
          `load timed out after ${preparationTimeoutMs}ms reading or building the plugin's files`,
        ),
      );
    }, preparationTimeoutMs);
    deadline.unref();
    return {
      signal: controller.signal,
      async prepare(work) {
        controller.signal.throwIfAborted();
        const pending = work();
        return await new Promise((resolvePrepared, rejectPrepared) => {
          const onAbort = () => {
            abandonLoadWork(pluginId, pending);
            rejectPrepared(controller.signal.reason);
          };
          controller.signal.addEventListener("abort", onAbort, { once: true });
          pending.then(
            (value) => {
              controller.signal.removeEventListener("abort", onAbort);
              resolvePrepared(value);
            },
            (error: unknown) => {
              controller.signal.removeEventListener("abort", onAbort);
              rejectPrepared(error);
            },
          );
        });
      },
      endPreparation() {
        clearTimeout(deadline);
        if (loadAttempts.get(pluginId) === controller) {
          loadAttempts.delete(pluginId);
        }
      },
    };
  }

  function abortLoad(pluginId: string, reason: string): void {
    loadAttempts.get(pluginId)?.abort(new Error(reason));
  }

  async function populateIdentity(
    row: InstalledPluginRow,
    attempt: PluginLoadAttempt,
  ): Promise<void> {
    try {
      const manifest = await attempt.prepare(() =>
        readPluginManifest(row.rootDir),
      );
      const assets = await attempt.prepare(() =>
        loadPluginBrandingAssets(row.id, manifest),
      );
      identities.set(row.id, { manifest, brandingAssets: assets });
    } catch {
      if (!attempt.signal.aborted) identities.delete(row.id);
    }
  }

  function disposeUnavailableProviderRegistrations(pluginId: string): void {
    const registrations = unavailableProviderRegistrations.get(pluginId);
    if (registrations === undefined) return;
    unavailableProviderRegistrations.delete(pluginId);
    for (const registration of registrations) registration.dispose();
  }

  function providerInstallRank(row: InstalledPluginRow): ProviderInstallRank {
    const name = row.sourceKind === "builtin" ? row.sourceBuiltinName : null;
    const bundledIndex =
      name === null
        ? -1
        : BUNDLED_PLUGINS.findIndex((plugin) => plugin.name === name);
    return {
      bundledIndex: bundledIndex === -1 ? null : bundledIndex,
      installedAt: row.installedAt,
    };
  }

  function registerPluginProvider(args: {
    available: boolean;
    declaration: NormalizedPluginProviderDeclaration;
    row: InstalledPluginRow;
    settingsDescriptors: PluginSettingDescriptors;
    brandingAssets: PluginBrandingAssetSet;
  }): { dispose(): void } {
    if (!deps.providerRegistry) {
      throw new Error("the provider registry is unavailable in this host");
    }
    const declaredIcon =
      args.declaration.icon === undefined
        ? null
        : parseNamespacedGlyph(args.declaration.icon);
    let icon: { bytes: Uint8Array; contentType: string; hash: string } | null;
    if (declaredIcon !== null) {
      const asset =
        declaredIcon.pluginId === args.row.id
          ? args.brandingAssets.icons.get(declaredIcon.name)
          : undefined;
      if (asset === undefined) {
        throw new Error(
          `provider "${args.declaration.id}" icon "${args.declaration.icon}" is not an icon declared by plugin "${args.row.id}"`,
        );
      }
      icon = {
        bytes: asset.bytes,
        contentType: asset.contentType,
        hash: asset.hash,
      };
    } else {
      icon = readPluginProviderIcon(args.row.rootDir, args.declaration.icon);
    }
    const pluginId = args.row.id;
    const providerId = args.declaration.id;
    const registration = buildPluginProviderRegistration({
      available: args.available,
      pluginId,
      declaration: args.declaration,
      iconHash: icon?.hash ?? null,
      readSettings: () =>
        readPluginSettingsValuesSync({
          db: deps.db,
          pluginId,
          descriptors: args.settingsDescriptors,
        }),
    });
    let registered = true;
    const serverBridgeFactory = args.declaration.experimental_serverBridge;
    const serverBridge =
      args.available &&
      serverBridgeFactory !== undefined &&
      deps.serverBridges !== undefined
        ? deps.serverBridges.create({
            factory: serverBridgeFactory,
            providerId,
            reportProblem: (message) => {
              pluginLog.warn(
                pluginId,
                `provider "${providerId}" server bridge ${message}`,
              );
            },
          })
        : null;
    const registry = deps.providerRegistry.register({
      ...registration,
      serverBridge,
      reportBridgeFailure: (failure) => {
        if (!registered) return;
        pluginLog.warn(
          pluginId,
          `provider "${providerId}" ${failure.operation} failed on host ${failure.hostId}: ${failure.message}`,
        );
        if (statuses.get(pluginId)?.status === "running") {
          setStatus(
            pluginId,
            "running",
            `provider "${providerId}" ${failure.operation} failed: ${firstLine(failure.message)}`,
          );
        }
      },
      deriveProviderOptions: (context) => {
        try {
          return registration.deriveProviderOptions(context);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          pluginLog.warn(
            pluginId,
            `provider "${providerId}" deriveProviderOptions failed for thread ${context.threadId}: ${message}`,
            error,
          );
          throw new ApiError(
            502,
            "provider_options_failed",
            `The "${pluginId}" plugin's deriveProviderOptions for provider "${providerId}" failed: ${message}`,
            { details: { pluginId, providerId } },
          );
        }
      },
      ...(icon === null ? {} : { icon }),
      pluginId: args.row.id,
      iconNames: new Set(args.brandingAssets.icons.keys()),
      installRank: providerInstallRank(args.row),
    });
    if (serverBridge !== null) {
      if (serverBridgesHeldForLoadPass !== null) {
        serverBridgesHeldForLoadPass.push(providerId);
      } else {
        deps.serverBridges?.registered(providerId);
      }
    }
    return {
      dispose() {
        registered = false;
        registry.dispose();
        if (serverBridge !== null) {
          void serverBridge.dispose().catch((error: unknown) => {
            pluginLog.warn(
              pluginId,
              `provider "${providerId}" server bridge failed to dispose`,
              error,
            );
          });
        }
      },
    };
  }

  function replaceUnavailableProviderRegistrations(
    row: InstalledPluginRow,
    declarations: readonly NormalizedPluginProviderDeclaration[],
    settingsDescriptors: PluginSettingDescriptors,
    brandingAssets: PluginBrandingAssetSet,
  ): void {
    disposeUnavailableProviderRegistrations(row.id);
    const registrations: Array<{ dispose(): void }> = [];
    try {
      for (const declaration of declarations) {
        registrations.push(
          registerPluginProvider({
            available: false,
            declaration,
            row,
            settingsDescriptors,
            brandingAssets,
          }),
        );
      }
    } catch (error) {
      for (const registration of registrations) registration.dispose();
      throw error;
    }
    if (registrations.length > 0) {
      unavailableProviderRegistrations.set(row.id, registrations);
    }
  }

  function hungServicesDetail(hung: ReadonlySet<string>): string {
    return `service ${[...hung].join(", ")} did not stop`;
  }

  async function runDisposeHooks(plugin: LoadedPlugin): Promise<void> {
    for (const hook of [...plugin.handle.disposeHooks].reverse()) {
      try {
        await hook();
      } catch (error) {
        pluginLog.warn(
          plugin.pluginId,
          `dispose hook failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  async function discardCandidate(candidate: LoadedPlugin): Promise<void> {
    candidate.stopping.abort();
    try {
      deps.pendingInteractions?.interruptOwnedPluginInteractions(candidate);
    } catch (error) {
      logger.warn(
        `plugin ${candidate.pluginId} interaction cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await runDisposeHooks(candidate);
    const detached = candidate.handle.databaseHandles
      .splice(0)
      .map((database) => {
        try {
          database.close();
        } catch {}
        return deps.walCheckpointer?.detach(database) ?? Promise.resolve();
      });
    candidate.released.abort();
    candidate.handle.invalidate();
    await Promise.all(detached);
  }

  function setLoadHold(hold: PluginLoadHold | null): void {
    loadHold = hold;
  }

  async function heldDetail(row: InstalledPluginRow): Promise<string | null> {
    const hold = loadHold;
    if (hold === null || !row.enabled || !hold.sources.includes(row.source)) {
      return null;
    }
    return (await hold.isActive()) ? hold.detail : null;
  }

  function isSafeModeExempt(args: {
    provenance: InstalledPluginRow["provenance"];
    builtinName: string | null;
  }): boolean {
    return (
      args.provenance === "builtin" ||
      (args.builtinName !== null &&
        context.includedBuiltinNames.has(args.builtinName))
    );
  }

  function isSafeModeExemptRow(
    row: Pick<
      InstalledPluginRow,
      "provenance" | "sourceKind" | "sourceBuiltinName"
    >,
  ): boolean {
    return isSafeModeExempt({
      provenance: row.provenance,
      builtinName: row.sourceKind === "builtin" ? row.sourceBuiltinName : null,
    });
  }

  function isSuppressedBySafeMode(
    row: Pick<
      InstalledPluginRow,
      "enabled" | "provenance" | "sourceKind" | "sourceBuiltinName"
    >,
  ): boolean {
    return (
      row.enabled && !isSafeModeExemptRow(row) && getPluginSafeMode(deps.db)
    );
  }

  function safeModeActivationRefusal(
    args: SafeModeActivationRefusalArgs,
  ): string | null {
    if (isSafeModeExempt(args) || !getPluginSafeMode(deps.db)) return null;
    return `plugin safe mode is on; turn it off with \`bb plugin safe-mode off\` before you ${args.action} "${args.pluginId}"`;
  }

  function failBeforeFactory(
    row: InstalledPluginRow,
    status: PluginRuntimeStatus,
    detail: string,
  ): string {
    if (loaded.has(row.id)) {
      setStatus(row.id, "running", `reload failed: ${detail}`);
      pluginLog.warn(
        row.id,
        `reload failed (kept previous instance): ${detail}`,
      );
      return `${detail} (${PREVIOUS_INSTANCE_KEPT})`;
    }
    setStatus(row.id, status, detail);
    pluginLog.warn(row.id, `not loaded (${status}): ${detail}`);
    return detail;
  }

  async function loadOne(
    row: InstalledPluginRow,
    batch?: ServiceSource[],
  ): Promise<string | null> {
    const attempt = startLoadAttempt(row.id);
    try {
      return await loadOneAttempt(row, attempt, batch);
    } catch (error) {
      if (!attempt.signal.aborted || error !== attempt.signal.reason) {
        throw error;
      }
      return failBeforeFactory(row, "error", abortMessage(attempt.signal));
    } finally {
      attempt.endPreparation();
    }
  }

  function createInstance(
    row: InstalledPluginRow,
    manifest: PluginManifest,
    candidateModuleRootUrls: Set<string>,
    brandingAssetCandidate: PluginBrandingAssetSet,
    hostArtifactCandidate: Omit<
      PluginHostArtifactSnapshot,
      "generation"
    > | null,
    preview: boolean,
  ): LoadedPlugin {
    const hostArtifact = hostArtifactCandidate && {
      ...hostArtifactCandidate,
      generation: randomUUID(),
    };
    const settingsDescriptorsRef: { current: PluginSettingDescriptors } = {
      current: {},
    };
    const stopping = new AbortController();
    let changed: Set<string> | null | undefined;
    function flushChanged() {
      const tags = changed;
      changed = undefined;
      if (
        tags !== undefined &&
        !stopping.signal.aborted &&
        loaded.get(row.id) === plugin
      )
        deps.hub.notifyPluginChanged(row.id, tags === null ? null : [...tags]);
    }
    const handle = createPluginApi({
      recordPluginUse: () => capturePluginUse(deps, row.id),
      pluginId: row.id,
      pluginLog,
      db: deps.db,
      dataDir: deps.dataDir,
      walCheckpointer: deps.walCheckpointer ?? null,
      getSdk: () => boundSdk,
      getMachineEnrollments: () => {
        if (!context.machineEnrollments)
          throw new Error(
            "Machine enrollment is unavailable in this plugin host",
          );
        return context.machineEnrollments.forOwner(row.id);
      },
      getAppUrl: deps.getAppUrl ?? (() => null),
      tunnelMarker: deps.tunnelMarker ?? null,
      getLoopbackBaseUrl: () => boundLoopbackBaseUrl,
      rpcCaller: rpcCallers.issue(row.id),
      invalidateRpc: (tags) => {
        if (!preview) return deps.hub.notifyPluginChanged(row.id, tags);
        if (loaded.get(row.id) !== plugin || stopping.signal.aborted) return;
        if (changed === undefined) {
          changed = new Set();
          setImmediate(flushChanged);
        }
        if (tags === null) changed = null;
        else for (const tag of tags) changed?.add(tag);
      },
      whileRpcWatched: (method, handler) => {
        const active = new Map<string, AbortController>();
        const isWatchedRead = (target: PluginReadSubscriptionTarget) =>
          target.pluginId === row.id && target.method === method;
        const stop = deps.hub.onWatchedTargets(["plugin-read"], (change) => {
          for (const target of change.stopped.filter(isWatchedRead)) {
            const key = realtimeSubscriptionTargetKey(target);
            active.get(key)?.abort();
            active.delete(key);
          }
          for (const target of change.started.filter(isWatchedRead)) {
            const controller = new AbortController();
            active.set(realtimeSubscriptionTargetKey(target), controller);
            void Promise.resolve()
              .then(() => {
                if (
                  !controller.signal.aborted &&
                  (!preview || loaded.get(row.id) === plugin)
                )
                  return handler(target.read, controller.signal);
              })
              .catch((error: unknown) => {
                if (!controller.signal.aborted)
                  pluginLog.warn(
                    row.id,
                    `watched RPC failed: ${String(error)}`,
                  );
              });
          }
        });
        return () => {
          stop();
          for (const controller of active.values()) controller.abort();
          active.clear();
        };
      },
      publishSignal: (channel, payload) => {
        if (!preview || loaded.get(row.id) === plugin)
          deps.hub.notifyPluginSignal(row.id, channel, payload);
      },
      settingsChanged: () => {
        deps.onSettingsChanged?.(row.id);
        settingsChanged();
      },
      reportNeedsConfiguration: (message) => {
        reportNeedsConfiguration(row.id, message);
      },
      isAgentToolNameTaken: (name) => findAgentToolOwner(name, row.id),
      isEnvironmentProviderIdTaken: (id) => {
        for (const [pluginId, plugin] of loaded) {
          if (
            pluginId !== row.id &&
            (plugin.handle.environmentProviders.has(id) ||
              plugin.handle.environmentCompositions.has(id))
          ) {
            return pluginId;
          }
        }
        return undefined;
      },
      isMachineProviderIdTaken: (id) => {
        for (const [pluginId, plugin] of loaded) {
          if (pluginId !== row.id && plugin.handle.machineProviders.has(id)) {
            return pluginId;
          }
        }
        return undefined;
      },
      reportRegistrationProblem: (message) => {
        reportRegistrationProblem(row.id, message);
      },
      requestQueueDrain: () => {
        // Unwired in isolated plugin-runtime tests, which have no thread
        // queue to walk; asking for a drain there is honestly a no-op.
        deps.requestQueueDrain?.();
      },
      requestInteraction: (args) => {
        if (!deps.pendingInteractions) {
          throw new Error("Plugin interactions are unavailable in this host");
        }
        if (stopping.signal.aborted) {
          throw new Error(`plugin "${row.id}" is disposing`);
        }
        return deps.pendingInteractions.requestPluginInteraction({
          ...args,
          pluginId: row.id,
          owner: plugin,
        });
      },
      ensureSharedPortTunnel: (hostId) => {
        if (!deps.ensureSharedPortTunnel) {
          throw new Error("host shared-port control plane is unavailable");
        }
        return deps.ensureSharedPortTunnel(hostId);
      },
      validateSharedPortDeclaration: (hostId, ports) => {
        if (!deps.sharedPorts) {
          throw new Error("host shared-port control plane is unavailable");
        }
        return deps.sharedPorts.validateSharedPortDeclaration(hostId, ports);
      },
      declareSharedPorts: (hostId, ports) => {
        if (!deps.sharedPorts) {
          throw new Error("host shared-port control plane is unavailable");
        }
        deps.sharedPorts.declareSharedPorts({
          ownerId: row.id,
          hostId,
          ports,
        });
      },
      replaceDeclaredSharedPorts: (declarations) => {
        if (declarations.length > 0 && !deps.sharedPorts) {
          throw new Error("host shared-port control plane is unavailable");
        }
        deps.sharedPorts?.replaceDeclarationsForOwner(row.id, declarations);
      },
      callPluginHost: (args) => {
        if (hostArtifact === null) {
          throw new Error(
            `plugin "${row.id}" does not declare a bb.host entry`,
          );
        }
        if (!deps.callPluginHost) {
          throw new Error("host plugin transport is unavailable");
        }
        return deps.callPluginHost({
          pluginId: row.id,
          ...args,
          artifact: hostArtifact,
        });
      },
      registerAiService: (declaration) =>
        deps.aiServices.register({
          ...declaration,
          pluginId: row.id,
          builtin: row.sourceKind === "builtin",
        }),
      registerProvider: (declaration) => {
        return registerPluginProvider({
          available: true,
          declaration,
          row,
          settingsDescriptors: settingsDescriptorsRef.current,
          brandingAssets: brandingAssetCandidate,
        });
      },
      declaredIconNames: new Set(manifest.branding.icons.keys()),
      brandingIcon: manifest.branding.icon,
      assertProviderRegistrable: (providerId) => {
        if (manifest.hostEntry !== undefined) {
          return;
        }
        throw new Error(providerWithoutBridgeMessage(providerId));
      },
      isProviderIdTaken: (providerId) => {
        if (!deps.providerRegistry) {
          throw new Error("the provider registry is unavailable in this host");
        }
        const existing = deps.providerRegistry.get(providerId);
        return existing !== null && existing.pluginId !== row.id;
      },
    });
    settingsDescriptorsRef.current = handle.settings.descriptors;
    const plugin: LoadedPlugin = {
      pluginId: row.id,
      manifest,
      handle,
      moduleRootUrls: candidateModuleRootUrls,
      services: [],
      hostArtifact,
      stopping,
      released: new AbortController(),
      invocations: new Set(),
    };
    return plugin;
  }

  async function loadOneAttempt(
    row: InstalledPluginRow,
    attempt: PluginLoadAttempt,
    batch?: ServiceSource[],
  ): Promise<string | null> {
    const held = await heldDetail(row);
    if (held !== null) {
      await disposeOne(row.id);
      await populateIdentity(row, attempt);
      setStatus(row.id, "disabled", held);
      pluginLog.warn(row.id, `not loaded (held): ${held}`);
      return null;
    }
    if (isSuppressedBySafeMode(row)) {
      await disposeOne(row.id);
      await populateIdentity(row, attempt);
      if ((hungServices.get(row.id)?.size ?? 0) === 0) {
        setStatus(row.id, "disabled", PLUGIN_SAFE_MODE_DETAIL);
      }
      return null;
    }
    if (row.enabled && !loaded.has(row.id)) setStatus(row.id, "starting");
    await populateIdentity(row, attempt);
    if (!row.enabled) {
      setStatus(row.id, "disabled");
      return null;
    }
    const previous = loaded.get(row.id);
    function failPreparation(
      status: PluginRuntimeStatus,
      detail: string,
    ): string {
      return attempt.signal.aborted
        ? failBeforeFactory(row, "error", abortMessage(attempt.signal))
        : failBeforeFactory(row, status, detail);
    }
    const hung = hungServices.get(row.id);
    if (hung !== undefined && hung.size > 0) {
      const detail = hungServicesDetail(hung);
      setStatus(row.id, "degraded", detail);
      pluginLog.warn(row.id, `not loaded (degraded): ${detail}`);
      return detail;
    }
    try {
      await attempt.prepare(() => stat(row.rootDir));
    } catch {
      return failPreparation(
        "missing",
        `plugin directory not found: ${row.rootDir} (reinstall)`,
      );
    }
    let manifest: PluginManifest;
    try {
      manifest = await attempt.prepare(() => readPluginManifest(row.rootDir));
    } catch (error) {
      return failPreparation(
        "error",
        error instanceof Error ? error.message : String(error),
      );
    }
    const engineProblem =
      checkEngineRange(manifest) ?? checkPluginSdkRange(manifest);
    if (engineProblem) {
      return failPreparation("incompatible", engineProblem);
    }
    const artifactProblem = await attempt.prepare(() =>
      packagedBuiltinArtifactProblem(row, manifest),
    );
    if (artifactProblem !== null) {
      return failPreparation("incompatible", artifactProblem);
    }
    let appBundleCandidate: Awaited<ReturnType<typeof loadAppBundleCandidate>>;
    try {
      appBundleCandidate = await attempt.prepare(() =>
        loadAppBundleCandidate(row, manifest),
      );
    } catch (error) {
      return failPreparation(
        "error",
        error instanceof Error ? error.message : String(error),
      );
    }
    let hostArtifactCandidate: Omit<
      PluginHostArtifactSnapshot,
      "generation"
    > | null = null;
    let hostArtifactProblem: string | null = null;
    try {
      hostArtifactCandidate = await attempt.prepare(() =>
        loadHostArtifactCandidate(row, manifest),
      );
    } catch (error) {
      hostArtifactProblem =
        error instanceof Error ? error.message : String(error);
      if (previous !== undefined || attempt.signal.aborted) {
        return failPreparation("error", hostArtifactProblem);
      }
    }
    const brandingAssetCandidate = await attempt.prepare(() =>
      loadPluginBrandingAssets(row.id, manifest),
    );
    const rollbackGenerations: Array<() => void> = [];
    const candidateModuleRootUrls = new Set<string>();
    function create(preview = true) {
      return createInstance(
        row,
        manifest,
        candidateModuleRootUrls,
        brandingAssetCandidate,
        hostArtifactCandidate,
        preview,
      );
    }
    let entry: unknown;
    try {
      const service =
        manifest.serverEntry === resolve(row.rootDir, "dist", "server.js")
          ? await attempt.prepare(() => serviceArtifact(row, manifest))
          : undefined;
      if (service) {
        attempt.endPreparation();
        if (hostArtifactProblem) throw Error(hostArtifactProblem);
        if (!services.has(row.id) && (previous || contexts.has(row.id)))
          throw Error("Changing the service entry generation requires restart");
        if (service.owners && hostArtifactCandidate?.machineServices)
          throw Error("A V1 service owner cannot offer machine services");
        const selected = (id: string, owner: LoadedPlugin) => {
          const choice = services.plan.selections.get(id);
          return (
            loaded.get(row.id) === owner &&
            choice?.status === "selected" &&
            choice.providerId === row.id
          );
        };
        const candidate: ServiceSource = {
          ...(await withMachineServices(
            service.source,
            hostArtifactCandidate?.machineServices,
            hostArtifacts,
            deps,
            (id, notify) => {
              const owner = loaded.get(row.id);
              if (!owner) throw Error("Machine owner is not active");
              const handlers = owner.handle.hostWorkerExitHandlers;
              const listener = ({ hostId }: { hostId: string }) => {
                if (selected(id, owner)) return notify(hostId);
              };
              handlers.push(listener);
              return () => {
                const at = handlers.indexOf(listener);
                if (at >= 0) handlers.splice(at, 1);
              };
            },
            (id, signal, notify) => {
              const owner = loaded.get(row.id);
              if (!owner) throw Error("Machine owner is not active");
              const handlers = owner.handle.hostSignalHandlers;
              const listener: (typeof handlers)[number] = {
                signal,
                payloadSchema: jsonValueSchema,
                handler(event) {
                  if (selected(id, owner)) return notify(event);
                },
              };
              handlers.push(listener);
              return () => {
                const at = handlers.indexOf(listener);
                if (at >= 0) handlers.splice(at, 1);
              };
            },
          )),
          create(signal) {
            const plugin = create();
            service.owners?.set(signal, plugin);
            const { cli, background, storage, agents, ui } = plugin.handle.api;
            const sqlite = stageSqlite(storage);
            return {
              beforeCommit() {
                for (const {
                  id,
                  experimental_placement,
                } of plugin.handle.listProviderDeclarations()) {
                  if (
                    experimental_placement === "server" &&
                    !deps.serverBridges
                  )
                    throw Error("Server bridges are unavailable in this host");
                  const current = deps.providerRegistry?.get(id);
                  if (current && current.pluginId !== row.id)
                    throw Error("Provider already registered: " + id);
                }
                checkResourceClaims(plugin);
                sqlite.beforeCommit();
              },
              log: (level, message) => pluginLog[level](row.id, message),
              invoke(run) {
                const result = pluginCodeContext.run(row.id, run);
                if (result instanceof Promise) {
                  const settled = result.then(
                    () => {},
                    () => {},
                  );
                  plugin.invocations.add(settled);
                  void settled.then(() => plugin.invocations.delete(settled));
                }
                return result;
              },
              async run(apply) {
                await registrations.stage(
                  row.id,
                  {
                    cli,
                    background,
                    sqlite,
                    agents,
                    ui,
                    http: plugin.handle.api.http,
                    machines: plugin.handle.api.experimental_machines,
                    environments: plugin.handle.api.experimental_environments,
                    providers: plugin.handle.api.providers,
                    models: plugin.handle.api.experimental_aiServices,
                  },
                  () => runEntry(plugin, apply),
                );
                if (service.owners && !plugin.handle.canOverlap)
                  throw Error(
                    "A V1 service owner cannot hold exclusive host registrations",
                  );
              },
              quiesce(): undefined {
                if (!service.owners) cancelServices(plugin);
              },
              withdraw() {
                if (loaded.get(row.id) === plugin) loaded.delete(row.id);
                if (service.owners) cancelServices(plugin);
              },
              activate() {
                pendingProviders.delete(plugin);
                loaded.set(row.id, plugin);
              },
              publish() {
                if (!service.owners) needsConfiguration.delete(row.id);
                plugin.handle.activate();
                publish(plugin, true);
                if (plugin.services.length)
                  return () => {
                    if (
                      loaded.get(row.id) === plugin &&
                      !hungServices.has(row.id)
                    )
                      startServices(plugin);
                  };
              },
              discard() {
                pendingProviders.delete(plugin);
                return discardCandidate(plugin);
              },
              retire: () =>
                loaded.has(row.id)
                  ? disposePluginInstance(plugin)
                  : disposeLoaded(row.id, plugin),
            };
          },
        };
        if (batch) batch.push(candidate);
        else
          await contexts.transition(async () => {
            await ensureBuiltins();
            await services.install(candidate);
            updateServiceWaiters();
          });
        const hung = hungServices.get(row.id);
        return hung?.size ? hungServicesDetail(hung) : null;
      }
      if (hostArtifactCandidate?.machineServices)
        throw Error(
          "A machine service worker requires a paired service server entry",
        );
      if (services.has(row.id))
        throw Error("Changing the service entry generation requires restart");
      const serverEntry = await attempt.prepare(() =>
        resolveServerEntry(row, manifest),
      );
      if (row.sourceKind === "path" || row.sourceKind === "builtin") {
        const mutation = setMutableRootVersion(
          row.rootDir,
          serverEntry.loader === "esm"
            ? `esm:${serverEntry.digest}`
            : `${serverEntry.loader}:${serverEntry.digest}:${nextMutableRootEpoch}`,
        );
        rollbackGenerations.push(mutation.rollback);
        candidateModuleRootUrls.add(mutation.rootUrl);
      }
      if (usesServerZodRuntime(row.sourceKind, serverEntry.path)) {
        builtinZodParentUrls.add(pathToFileURL(serverEntry.path).href);
      }
      let mod: { default?: unknown };
      if (serverEntry.loader === "cjs") {
        const filename = runtimeRequire.resolve(serverEntry.path);
        pluginCodeLocations.set(filename, row.id);
        try {
          const exported: unknown = pluginCodeContext.run(row.id, () =>
            runtimeRequire(filename),
          );
          mod =
            typeof exported === "function"
              ? { default: exported }
              : (exported as { default?: unknown });
        } finally {
          const entry = runtimeRequire.cache[filename];
          if (entry !== undefined) detachCommonJsModule(entry);
          delete runtimeRequire.cache[filename];
        }
      } else {
        const mutation = setMutableRootVersion(
          dirname(serverEntry.path),
          `esm:${serverEntry.digest}`,
        );
        rollbackGenerations.push(mutation.rollback);
        candidateModuleRootUrls.add(mutation.rootUrl);
        pluginCodeLocations.set(mutation.rootUrl, row.id);
        mod = (await attempt.prepare(() =>
          pluginCodeContext.run(
            row.id,
            () => import(pathToFileURL(serverEntry.path).href),
          ),
        )) as {
          default?: unknown;
        };
      }
      attempt.endPreparation();
      entry = mod.default;
    } catch (error) {
      return rejectCandidate(error);
    }
    if (typeof entry !== "function" || contexts.has(row.id)) {
      return contexts.transition(() => activate(entry));
    }
    return activate(entry);

    async function rejectCandidate(error: unknown) {
      for (const rollback of rollbackGenerations.reverse()) rollback();
      let message = error instanceof Error ? error.message : String(error);
      if (/ERR_DLOPEN_FAILED|\.node/.test(message)) {
        message += " (native dependencies are not supported in BB plugins)";
      }
      if (loaded.has(row.id)) {
        setStatus(row.id, "running", `reload failed: ${message}`);
      } else {
        setStatus(row.id, "error", message);
      }
      pluginLog.warn(
        row.id,
        `failed to load: ${statuses.get(row.id)?.detail}`,
        error,
      );
      return loaded.has(row.id)
        ? `${message} (${PREVIOUS_INSTANCE_KEPT})`
        : message;
    }

    function startServices(plugin: LoadedPlugin) {
      for (const service of plugin.services) runService(row.id, service);
    }
    function publish(plugin: LoadedPlugin, deferServices = false) {
      const { handle } = plugin;
      plugin.services = handle.backgroundServices.map((record) => ({
        record,
        state: "stopped" as const,
        controller: null,
        current: null,
        restartTimer: null,
        consecutiveCrashes: 0,
        startedAt: 0,
        disposed: false,
      }));

      deps.hub.notifyPluginChanged(row.id, null);
      appBundles.set(row.id, appBundleCandidate.snapshot);
      if (plugin.hostArtifact === null) hostArtifacts.delete(row.id);
      else hostArtifacts.set(row.id, plugin.hostArtifact);
      brandingAssets.set(row.id, brandingAssetCandidate);
      const now = Date.now();
      prunePluginSchedules(
        deps.db,
        row.id,
        handle.schedules.map((schedule) => schedule.name),
      );
      for (const schedule of handle.schedules) {
        upsertPluginSchedule(deps.db, {
          pluginId: row.id,
          name: schedule.name,
          cron: schedule.cron,
          nextRunAt: nextCronRunAt(schedule.cron, now),
        });
      }
      if (!deferServices) startServices(plugin);
      if (!needsConfiguration.has(row.id)) {
        const details = [
          registrationProblems.get(row.id),
          appBundleCandidate.problem,
        ].filter((detail): detail is string => typeof detail === "string");
        setStatus(
          row.id,
          "running",
          details.length > 0 ? details.join("; ") : null,
        );
      }

      pluginLog.info(row.id, `loaded version ${manifest.version}`);
    }

    async function activate(entry: unknown): Promise<string | null> {
      const previous = loaded.get(row.id);
      let stage: Awaited<ReturnType<ContextServices["stage"]>> | undefined;
      let plugin: LoadedPlugin | undefined;
      async function discard() {
        if (stage) await stage.rollback();
        else if (plugin) await discardCandidate(plugin);
      }
      try {
        if (typeof entry === "function") {
          plugin = create(false);
          await runEntry(plugin, entry as (api: BbPluginApi) => unknown);
        } else {
          stage = await contexts.stage(row.id, {
            entry: parseContextEntry(entry),
            create,
            publish,
          });
          plugin = stage.candidate;
          if (!plugin) {
            if (previous || hostArtifactProblem !== null)
              throw Error(hostArtifactProblem ?? stage.pending);
            for (const rollback of rollbackGenerations.reverse()) rollback();
            await stage.commit();
            setStatus(row.id, "degraded", stage.pending);
            return null;
          }
        }
      } catch (error) {
        await discard();
        return rejectCandidate(error);
      }
      const { handle } = plugin;
      if (hostArtifactProblem !== null) {
        for (const rollback of rollbackGenerations.reverse()) rollback();
        try {
          replaceUnavailableProviderRegistrations(
            row,
            handle.listProviderDeclarations(),
            handle.settings.descriptors,
            brandingAssetCandidate,
          );
        } catch (error) {
          hostArtifactProblem += `; failed to retain provider declaration: ${
            error instanceof Error ? error.message : String(error)
          }`;
        }
        await discard();
        setStatus(row.id, "error", hostArtifactProblem);
        pluginLog.warn(row.id, `failed to load: ${hostArtifactProblem}`);
        return hostArtifactProblem;
      }

      const changes = stage?.changes ?? [plugin];
      const exclusive = changes.some(
        (item) =>
          !item.handle.canOverlap ||
          loaded.get(item.pluginId)?.handle.canOverlap === false,
      );
      if (changes.length > 1 && exclusive) {
        await discard();
        return rejectCandidate(
          Error(
            "Cannot replace a Context group with exclusive host registrations",
          ),
        );
      }
      if (!stage) await contexts.remove(row.id);
      if (previous && (!stage || !contexts.has(row.id) || exclusive)) {
        await disposePluginInstance(previous);
        const hung = hungServices.get(row.id);
        if (hung?.size) {
          for (const rollback of rollbackGenerations.reverse()) rollback();
          loaded.delete(row.id);
          await contexts.remove(row.id);
          deps.sharedPorts?.clearDeclarationsForOwner(row.id);
          await discard();
          return hungServicesDetail(hung);
        }
      }
      try {
        for (const item of changes) {
          disposeUnavailableProviderRegistrations(item.pluginId);
          needsConfiguration.delete(item.pluginId);
          registrationProblems.delete(item.pluginId);
          item.handle.activate();
        }
      } catch (error) {
        if (previous?.released.signal.aborted) {
          loaded.delete(row.id);
          await contexts.remove(row.id);
        }
        await discard();
        return rejectCandidate(error);
      }
      if (previous)
        releaseMutableRoots(
          [...previous.moduleRootUrls].filter(
            (url) => !candidateModuleRootUrls.has(url),
          ),
        );
      rollbackGenerations.length = 0;
      for (const item of changes) loaded.set(item.pluginId, item);
      if (stage) await stage.commit();
      else publish(plugin);
      return null;
    }
  }

  function wakeContext(id: string) {
    if (shuttingDown || waking.has(id)) return;
    const job = withLifecycleLock(id, async () => {
      if (shuttingDown || !contexts.ready(id)) return;
      const row = getInstalledPlugin(deps.db, id);
      if (row?.enabled) {
        const problem = await loadOne(row);
        if (problem)
          await contexts.transition(async () => {
            if (contexts.ready(id)) await contexts.remove(id);
          });
        await context.syncCliSkill?.();
        settingsChanged();
      }
    })
      .catch((error: unknown) =>
        pluginLog.warn(id, "Context reactivation failed", error),
      )
      .finally(() => {
        waking.delete(id);
      });
    waking.set(id, job);
  }

  async function suspendContext(id: string, detail: string) {
    await disposeLoaded(id);
    if (!hungServices.has(id)) setStatus(id, "degraded", detail);
  }

  async function disposePluginInstance(plugin: LoadedPlugin): Promise<void> {
    const id = plugin.pluginId;
    try {
      plugin.handle.closeWebSockets();
      plugin.stopping.abort();
      if (plugin.hostArtifact !== null && deps.disposePluginHost) {
        try {
          await deps.disposePluginHost({
            pluginId: id,
            generation: plugin.hostArtifact.generation,
          });
        } catch (error) {
          logger.warn(
            `plugin ${id} host-worker cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      abortPluginToolCallsForPlugin(id, "plugin-disposed");
      try {
        deps.pendingInteractions?.interruptOwnedPluginInteractions(plugin);
      } catch (error) {
        logger.warn(
          `plugin ${id} interaction cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await stopServices(id, plugin);
      await waitForWebSocketsClosed(plugin);
      await runDisposeHooks(plugin);
      await drainInvocations(plugin);
      for (const database of plugin.handle.databaseHandles.splice(0)) {
        try {
          database.close();
        } catch (error) {
          pluginLog.warn(
            id,
            `database close failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await deps.walCheckpointer?.detach(database);
      }
    } finally {
      plugin.released.abort();
      plugin.handle.invalidate();
    }
  }

  async function disposeOne(id: string): Promise<void> {
    if (services.has(id)) {
      await contexts.transition(async () => {
        await services.remove(id);
        updateServiceWaiters();
      });
      return;
    }
    if (!contexts.has(id)) return disposeLoaded(id);
    await contexts.transition(async () => {
      await contexts.remove(id);
      await disposeLoaded(id);
    });
  }

  async function disposeLoaded(
    id: string,
    plugin = loaded.get(id),
  ): Promise<void> {
    disposeUnavailableProviderRegistrations(id);
    if (!plugin) return;
    loaded.delete(id);
    deps.hub.notifyPluginChanged(id, null);
    try {
      deps.pendingInteractions?.interruptPluginInteractions(id);
    } catch (error) {
      logger.warn(
        `plugin ${id} interaction cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await disposePluginInstance(plugin);
    releaseMutableRoots(plugin.moduleRootUrls);
    hostArtifacts.delete(id);
    deps.sharedPorts?.clearDeclarationsForOwner(id);
  }

  async function disposeAll(): Promise<void> {
    shuttingDown = true;
    await Promise.all(waking.values());
    await contexts.transition(() => services.stop());
    const pluginIds = new Set([
      ...loaded.keys(),
      ...contexts.ids(),
      ...unavailableProviderRegistrations.keys(),
    ]);
    for (const id of pluginIds) {
      await withLifecycleLock(id, () => disposeOne(id));
    }
  }

  async function loadAll(): Promise<void> {
    shuttingDown = false;
    const rows = listInstalledPlugins(deps.db).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    await loadTogether(rows);
  }

  async function loadTogether(
    rows: readonly InstalledPluginRow[],
    suppress = false,
  ): Promise<string[]> {
    await contexts.transition(async () => {
      await ensureBuiltins();
      if (suppress) {
        const ids = rows.map((row) => row.id).filter((id) => services.has(id));
        if (ids.length) await services.remove(...ids);
        updateServiceWaiters();
      }
    });
    const problems: string[] = [];
    await withServerBridgesHeld(async () => {
      const batch: ServiceSource[] = [];
      for (const row of rows) {
        if (!suppress && loaded.has(row.id)) continue;
        await withLifecycleLock(row.id, async () => {
          if (!suppress && loaded.has(row.id)) return;
          const problem = await loadOne(row, batch);
          if (problem !== null)
            problems.push('plugin "' + row.id + '" did not start: ' + problem);
        });
      }
      if (batch.length)
        await contexts.transition(async () => {
          for (const group of serviceGroups(batch)) {
            try {
              await services.install(...group);
            } catch (error) {
              const problem =
                error instanceof Error ? error.message : String(error);
              for (const { pluginId } of group) {
                setStatus(pluginId, "error", problem);
                problems.push(
                  'plugin "' + pluginId + '" did not start: ' + problem,
                );
              }
            }
          }
          updateServiceWaiters();
        });
      while (waking.size) await Promise.all(waking.values());
    });
    return problems;
  }

  async function withServerBridgesHeld<T>(pass: () => Promise<T>): Promise<T> {
    if (serverBridgesHeldForLoadPass !== null) return pass();
    const held: string[] = [];
    serverBridgesHeldForLoadPass = held;
    try {
      return await pass();
    } finally {
      serverBridgesHeldForLoadPass = null;
      for (const providerId of held) {
        deps.serverBridges?.registered(providerId);
      }
    }
  }

  function wireLookup<T>(
    id: string,
    find: (plugin: LoadedPlugin) => T | undefined,
  ): PluginWireLookup<T> {
    const plugin = loaded.get(id);
    if (!plugin) {
      const row = getInstalledPlugin(deps.db, id);
      if (!row) return { outcome: "unknown-plugin" };
      return {
        outcome: "not-running",
        ...getStatus(row),
      };
    }
    const value = find(plugin);
    if (value === undefined) return { outcome: "not-found" };
    return { outcome: "found", value, owner: plugin };
  }

  function bindSdk(args: { baseUrl: string }): void {
    boundSdk = createNodeBbSdk({ baseUrl: args.baseUrl });
    boundLoopbackBaseUrl = args.baseUrl;
  }

  return {
    REGISTRATION_MUTATION_KEY,
    pluginLog,
    registrationProblems,
    appBundles,
    hostArtifacts,
    bindSdk,
    resolveRpcCaller: rpcCallers.resolve,
    buildThreadDto,
    builtinSourceWatchers,
    checkEngineRange,
    checkPluginSdkRange,
    disposeAll,
    disposeOne,
    buildQueuedMessageEventEmitter,
    emitThreadEvent,
    getStatus,
    providerEnvironment,
    serviceInstallHandlers: registrations.installHandlers,
    serviceAgentSelectors: registrations.selectors,
    serviceInstructions: registrations.instructions,
    serviceMcpServers: registrations.servers,
    serviceSettings: (id: string) => {
      const settings = services.settings(id);
      return settings instanceof ServiceSettings ? settings : undefined;
    },
    configureService: (id: string, values: Record<string, unknown>) =>
      contexts.transition(async () => {
        const changed = await services.configure(id, values);
        updateServiceWaiters();
        return changed;
      }),
    appServices: appServiceBindings(services, loaded, appBundles),
    callUserService: services.callUser.bind(services),
    selectServiceProvider: (id: string, pluginId: string) =>
      contexts.transition(async () => {
        if (!pluginIdSchema.safeParse(pluginId).success)
          throw Error("Expected an installed provider ID");
        await services.select(id, pluginId);
        updateServiceWaiters();
      }),
    describeContext: (id: string) =>
      services.describe(id) ?? contexts.describe(id),
    handlerStats,
    handleUncaughtException,
    hungServices,
    invokeOwned,
    invokeWrapped,
    isBuiltinPluginId,
    isSafeModeExemptRow,
    isSuppressedBySafeMode,
    listPluginCodeOwners,
    listPluginHooks,
    listPluginEnvironmentCompositions,
    listPluginEnvironmentProviders,
    getPluginEnvironmentProvider,
    listPluginMachineProviders,
    listPluginServerAccessProviders,
    getPluginMachineProvider,
    identities,
    isPackagedBuiltinEntry,
    abortLoad,
    loadTogether,
    loadAll,
    withServerBridgesHeld,
    loaded,
    loadOne,
    brandingAssets,
    safeModeActivationRefusal,
    setDevBuildProblem,
    setLoadHold,
    setStatus,
    sourceKind,
    stabilizingPluginIds,
    statuses,
    statusListeners,
    wireLookup,
    withArtifactLock,
    withLifecycleLock,
    withPluginOperationLock,
  };
}
