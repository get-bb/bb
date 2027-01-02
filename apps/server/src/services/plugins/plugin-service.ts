import type {
  PluginServiceCallRequest,
  PluginServiceInfo,
} from "@bb/server-contract";
import {
  serviceOwner,
  wireSubject,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import { machineRelay } from "./service-graph.js";
import {
  capturePluginUse,
  forgetPluginRecommendation,
} from "./plugin-use-telemetry.js";
import { rpcResponseTags } from "@get-bb/plugin-sdk/internal/rpc-tags";
import type {
  PluginRpcDiscoveryQuery,
  PublishedPluginRpcMethod,
} from "@bb/server-contract";
import type { FetchImplementation } from "@bb/sdk";
import type Database from "better-sqlite3";
import { watch } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { Context } from "hono";
import {
  CUSTOM_THEME_CSS_MAX_LENGTH,
  deepFreezePluginMetadata,
  derivePluginId,
  formatPluginThemeId,
  parsePersistedPluginMetadata,
  requiredPluginReason,
  type DeclaredCodeTheme,
  type JsonObject,
  type JsonValue,
  type PluginThemeMeta,
  type SystemChangeKind,
  type ThreadEventItemPresentation,
  type ToolCallResponse,
  type DynamicToolNamespace,
} from "@bb/domain";
import {
  type ExperimentalPluginWebSocketContext,
  type ExperimentalPluginWebSocketHandlers,
  type PluginCliExecutionResult,
  type ExperimentalPluginProviderEnvContext,
  type ExperimentalPluginProviderEnvHealthContext,
  type PluginRpcError,
  type ExperimentalPluginRpcCaller,
  type ExperimentalPluginRpcUser,
} from "@get-bb/plugin-sdk";
import {
  enforcePluginCliOutputLimit,
  pluginCliFailureResult,
  normalizePluginAgentConfiguration,
  normalizePluginMcpServers,
  normalizePluginSourceTools,
  type NormalizedPluginToolSource,
  normalizeRpcJsonResult,
  readPluginRpcRefusal,
  RESERVED_AGENT_TOOL_NAMES,
  adoptHttpRouteResponse,
  validatePluginProviderEnvEntries,
  validateRpcValue,
  validateSettingsUpdate,
} from "@get-bb/plugin-sdk/internal/host-policy";
import { buildPluginApp, createPluginDevLoop } from "@bb/plugin-build";
import { getPluginBuildToolchain } from "./build-toolchain.js";
import { buildMutablePluginHost } from "./mutable-plugin-artifacts.js";
import { pluginHostRuntimeDirectory } from "./plugin-host-snapshot.js";
import {
  marketplacePublisherLabel,
  pluginPublisherLabel,
} from "../plugin-catalog/marketplace-publishers.js";
import { deleteSecretFile, readOrCreateSecretFile } from "@bb/secret-storage";
import {
  CURATED_PLUGIN_MARKETPLACE_NAME,
  PLUGIN_SHELL_SUMMARY_VERSION,
  ROOT_PLUGIN_SOURCE_SELECTION,
  toPluginShellSummary,
  type InstalledPlugin,
  type PluginCapabilitySummary,
  type PluginShellSource,
  type PluginShellSummaryResponse,
  type PluginCachePruneResponse,
  type PluginSafeModeUpdateResponse,
  type PluginSourceDetail,
  type PluginSourceSelection,
  type PluginUpdateCheckEntry,
} from "@bb/server-contract";
import {
  claimPluginScheduledRun,
  deleteAllPluginSettings,
  deleteInstalledPlugin,
  deletePluginSchedules,
  forgetPluginProviders,
  getDisabledPluginProviderCatalog,
  getInstalledPlugin,
  getPluginSafeMode,
  getThread,
  getLatestThreadSequence,
  hasOtherPeople,
  listDuePluginSchedules,
  pluginScheduleKey,
  listInstalledPlugins,
  listPendingGitPluginArtifacts,
  getPluginMarketplace,
  listPluginMarketplaces,
  listPluginSchedules,
  listThreadPluginMetadataRows,
  getPluginSourceInstall,
  listPluginSourceInstalls,
  type PluginSourceInstallRow,
  recordUserPluginEnabledChoice,
  recordUserPluginRemoval,
  recordPluginScheduleResult,
  setDisabledPluginProviderCatalog,
  setInstalledPluginEnabled,
  setPluginSafeMode,
  type InstalledPluginRow,
  type PluginMarketplaceRow,
} from "@bb/db";
import type { PluginAudience } from "@bb/domain";
import { ApiError } from "../../errors.js";
import {
  callerOf,
  getCallerIfAny,
  type Caller,
} from "../access/access-check.js";
import { principalOf, type ActingFor } from "../access/principal.js";
import {
  closedMessage,
  deniedToCaller,
  isPluginOpen,
  mayUsePart,
  requireMemberAccess,
} from "./plugin-access.js";
import { instructionReaders } from "./plugin-people.js";
import { toHostRecord } from "../lib/entity-lookup.js";
import {
  catalogEntryMetadata,
  isBundledMarketplaceEntry,
  marketplaceEntryCollections,
  marketplaceRowIconBase,
  catalogRangeForInstalledSource,
  parseStoredMarketplaceManifest,
  type MarketplaceManifest,
} from "../plugin-catalog/marketplace-manifest.js";
import { storedMarketplaceScreenshots } from "../plugin-catalog/marketplace-screenshots.js";
import {
  getLastThreadErrorMessage,
  getLatestTurnFinalOutput,
  latestIdleReply,
} from "../threads/thread-data.js";
import { buildTurnFailedEvent } from "../threads/turn-failed.js";
import {
  pluginAppAsset,
  pluginAppChunk,
  type PluginAppAsset,
  type PluginBrandingAssetSet,
  type PluginBrandingAssetSnapshot,
  type PluginBrandingAssetVariant,
} from "./app-bundle.js";
import { readPluginThemeCodeTheme } from "../system/code-themes.js";
import {
  npmInstallPrefix,
  parsePluginSource,
  recoverInterruptedGitPluginPromotion,
} from "./install-sources.js";
import type { RangeUpgradeBasis } from "./update-resolver.js";
import {
  prunePluginCache,
  removeUnusedPluginArtifacts,
} from "./plugin-artifact-gc.js";
import { readPluginManifest, type PluginManifest } from "./manifest.js";
import {
  RETIRED_BUNDLED_PLUGINS,
  listBundledPluginRegistrations,
} from "./builtin-registry.js";
import {
  experimentValue,
  type BbPluginApi,
  type PluginAgentConfigurationContext,
  type PluginAgentToolContext,
  type PluginAgentToolRecord,
  type PluginCliContext,
  type PluginHttpRouteRecord,
  type PluginMentionProviderRecord,
  type PluginMentionTrigger,
  type PluginRpcHandler,
  type PluginWebSocketRouteRecord,
} from "./plugin-api.js";
import { createMentionSearchSlots } from "./plugin-mention-search-slots.js";
import type { PluginRpcCallerResolution } from "./plugin-rpc-caller.js";
import {
  syncPluginCommandsSkill,
  type PluginCliContribution,
} from "./plugin-commands-skill.js";
import { logPluginBuildWarnings, readPluginLogTail } from "./plugin-log.js";
import {
  buildPluginSettingsView,
  readPluginSettingsValues,
  writePluginSettingsUpdate,
  PluginSettingsValidationError,
  type PluginSettingsView,
} from "./plugin-settings.js";
import { createPluginActivation } from "./plugin-activation.js";
import { actingFor } from "./plugin-actor.js";
import { pluginDirectory } from "./plugin-directory.js";
import {
  createManagedPluginArtifacts,
  type InstallContext,
  type RegisterInstalledArgs,
} from "./managed-plugin-artifacts.js";
import {
  DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
  type PluginHookProvider,
} from "./plugin-hook-registry.js";
import type { PluginEnvironmentProviderBridge } from "./plugin-environment-provider-registry.js";
import { createPluginRegistration } from "./plugin-registration.js";
import {
  createPluginRuntime,
  forgetMutableRoot,
  PLUGIN_SAFE_MODE_DETAIL,
  type PluginLoadHold,
} from "./plugin-runtime.js";
import {
  nextCronRunAt,
  raceTimeout,
  settledWithin,
} from "./plugin-time-box.js";
import { builtinPluginOfferSource } from "./builtin-plugin-source.js";
import { createPluginListReconciler } from "./plugin-list-reconciler.js";
import {
  createPluginUpdates,
  parsePersistedUpdateEntry,
  pluginVersionLabelForRow,
  type PluginApplyUpdateOptions,
} from "./plugin-updates.js";

import type {
  LoadedPlugin,
  PluginAgentToolContribution,
  PluginApplyUpdateOutcome,
  PluginInstructionContribution,
  PluginMentionProviderContribution,
  PluginMentionResolveResult,
  PluginMentionSearchGroup,
  PluginMentionSearchItem,
  PluginServiceDeps,
  PluginThreadEventEmitter,
  PluginWireLookup,
  PluginResolvedAgentConfiguration,
  PluginResolvedMcpServer,
  PluginResolvedProviderEnv,
  PluginResolvedProviderEnvHealth,
} from "./plugin-service-internal.js";
import type { PluginMachineProviderBridge } from "./plugin-machine-provider-registry.js";
import { fillPluginPresentation } from "./plugin-presentation.js";
import { defineItemSweep, type ItemSweep } from "../system/item-sweep.js";
import { sliceUtf16Head } from "@bb/text-utils";
export type {
  PluginAgentToolContribution,
  PluginMentionResolveResult,
  PluginServiceDeps,
  PluginThreadEventEmitter,
  PluginWireLookup,
} from "./plugin-service-internal.js";

export interface PluginSkillRootContribution {
  pluginId: string;
  rootPath: string;
}

export type PluginReloadOutcome =
  | { ok: true; plugins: InstalledPlugin[] }
  | { ok: false; error: string; plugins: InstalledPlugin[] };

export type PluginSettingsUpdateOutcome =
  | { ok: true; view: PluginSettingsView }
  | { ok: false; error: string; view: PluginSettingsView };

export type PluginEnabledOutcome =
  | { ok: true; plugin: InstalledPlugin }
  | { ok: false; error: string; plugin: InstalledPlugin };

export function dispatchPluginSourceWatchChange(
  handleChange: (relativePath: string) => void,
  filename: string | null,
): void {
  handleChange(filename === null || filename.length === 0 ? "." : filename);
}

interface BuiltinPluginSourceWatcher {
  close(): void;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export function superviseBuiltinPluginSourceWatcher(args: {
  watcher: BuiltinPluginSourceWatcher;
  onClose: () => void;
  onError: (error: Error) => void;
}): void {
  args.watcher.on("close", args.onClose);
  args.watcher.on("error", (error) => {
    args.onError(error);
    args.watcher.close();
  });
}

export interface PluginStartOptions {
  hold: PluginLoadHold;
}

export interface OpenPluginDatabase {
  database: Database.Database;
  pluginId: string;
}

export interface PluginService {
  isBuiltin(id: string): boolean;
  events: PluginThreadEventEmitter;
  /** The hook chain the dispatch pipeline consults; registered in createApp. */
  hooks: PluginHookProvider;
  environmentProviders: PluginEnvironmentProviderBridge;
  machineProviders: PluginMachineProviderBridge;
  serverAccessProviders: import("./plugin-server-access-registry.js").ServerAccessBridge;
  /**
   * Bind the in-process BB SDK to the running server. Call once the HTTP
   * listener is up, before start(): bb.sdk throws until this runs.
   */
  bindSdk(args: { baseUrl: string; fetch?: FetchImplementation }): void;
  start(options?: PluginStartOptions): Promise<void>;
  stop(): Promise<void>;
  handleUncaughtException(error: unknown): boolean;
  listCodeOwners(): { location: string; owner: string }[];
  list(): InstalledPlugin[];
  shellSummary(): PluginShellSummaryResponse;
  /** Whether people other than the owner can use a plugin. */
  isOpenToEveryone(id: string): boolean;
  /** Who may use each running plugin. */
  listAudiences(): { id: string; name: string; audience: PluginAudience }[];
  /** The owner's answer to who may use a plugin. */
  setAudience(id: string, audience: PluginAudience): boolean;
  /** Why this caller may not use a route of a plugin, if so. */
  partProblem(
    owner: LoadedPlugin,
    part: { open: boolean },
    caller: Caller | null,
  ): string | null;
  getDisplayName(id: string): string;
  providerCatalog(): Array<{
    id: string;
    displayName: string;
    pluginId: string;
  }>;
  listThemes(): PluginThemeMeta[];
  readThemeCss(themeId: string): Promise<string | null>;
  readThemeCodeTheme(themeId: string): DeclaredCodeTheme | null;
  install(
    source: string,
    selection: PluginSourceSelection,
  ): Promise<InstalledPlugin>;
  installOfficialPlugin(name: string): Promise<InstalledPlugin>;
  installCatalogPlugin(args: {
    marketplace: string;
    entryId: string;
    pluginId: string;
    source: string;
    selection: PluginSourceSelection;
    npmRegistry?: string;
    expectedGitCommit?: string;
    expectedNpmVersion?: string;
    expectedNpmIntegrity?: string;
  }): Promise<InstalledPlugin>;
  resolveCatalogNpmSource(args: {
    packageName: string;
    registry?: string;
    requestedSpec: string;
    specKind: "default" | "exact" | "tag" | "range";
  }): Promise<
    | { outcome: "resolved"; version: string; integrity: string }
    | { outcome: "unavailable"; detail: string }
  >;
  installPath(path: string): Promise<InstalledPlugin>;
  preservePathPluginsInside(directory: string): Promise<void>;
  checkForUpdates(id?: string): Promise<PluginUpdateCheckEntry[]>;
  startPeriodicUpdateChecks(): void;
  stopPeriodicUpdateChecks(): Promise<void>;
  listUpdateResults(): PluginUpdateCheckEntry[];
  getSource(id: string): Promise<PluginSourceDetail | undefined>;
  applyUpdate(
    id: string,
    options?: PluginApplyUpdateOptions,
  ): Promise<PluginApplyUpdateOutcome>;
  remove(id: string): Promise<boolean>;
  pruneCache(args: { dryRun: boolean }): Promise<PluginCachePruneResponse>;
  setEnabled(
    id: string,
    enabled: boolean,
  ): Promise<PluginEnabledOutcome | undefined>;
  reload(id?: string): Promise<PluginReloadOutcome>;
  /**
   * Reload each plugin whose entry names an experiment, or read one, that no
   * longer has the value it was given.
   */
  experimentsChanged(): Promise<void>;
  getSafeMode(): boolean;
  setSafeMode(enabled: boolean): Promise<PluginSafeModeUpdateResponse>;
  getApi(id: string): BbPluginApi | undefined;
  /**
   * Whether this server still means to run this plugin, which is what decides
   * a `plugin:<id>` queue wait's fate: core clears a wait whose owner is gone
   * rather than stranding the user's turn.
   *
   * Loaded is the obvious case and not the only one. A plugin the current load
   * pass has not reached yet counts, because nothing is loaded while the server
   * boots and holds released then are released seconds before their plugin
   * could restate them. So does one paused for a server move, which resumes on
   * rollback or on the target. Everything else — uninstalled, disabled, failed,
   * incompatible, or never reached by a pass that has since ended — does not,
   * and its waits clear.
   */
  isPluginExpectedToRun(id: string): boolean;
  /**
   * The open `storage.database()` handles of loaded plugins, for the hourly
   * plugin database maintenance sweep.
   */
  listOpenPluginDatabases(): OpenPluginDatabase[];
  /**
   * Asset backing GET /plugins/:id/assets/app.{js,css}: a reader for its
   * bytes (app.js from disk, app.css as loaded, without the Tailwind rules the
   * host app already provides) plus the current content hash (the route
   * compares ?h against it for cache policy). Undefined when the plugin has no
   * loadable bundle, or no CSS for kind "css".
   */
  getAppAsset(id: string, kind: "js" | "css"): PluginAppAsset | undefined;
  getAppAssetByHash(
    hash: string,
    kind: "js" | "css",
  ): PluginAppAsset | undefined;
  getAppChunkByHash(hash: string, file: string): PluginAppAsset | undefined;
  getBrandingAsset(
    id: string,
    variant: PluginBrandingAssetVariant,
  ): { bytes: Uint8Array; contentType: string; hash: string } | undefined;
  getIconAsset(
    id: string,
    name: string,
  ): { bytes: Uint8Array; contentType: string; hash: string } | undefined;
  listHostArtifactGenerations(): Array<{
    pluginId: string;
    generation: string;
  }>;
  handleHostWorkerExit(args: {
    authenticatedHostId: string;
    pluginId: string;
    generation: string;
    reason: string;
  }): void;
  handleHostWorkerOutput(args: {
    authenticatedHostId: string;
    pluginId: string;
    generation: string;
    stream: "stdout" | "stderr";
    line: string;
  }): void;
  handleHostSignal(args: {
    authenticatedHostId: string;
    pluginId: string;
    generation: string;
    signal: string;
    payload: JsonValue;
  }): void;
  getSettings(id: string): Promise<PluginSettingsView | undefined>;
  updateSettings(
    id: string,
    values: Record<string, unknown>,
  ): Promise<PluginSettingsUpdateOutcome | undefined>;
  getHttpRoute(
    id: string,
    method: string,
    path: string,
  ): PluginWireLookup<PluginHttpRouteRecord>;
  getWebSocketRoute(
    id: string,
    path: string,
  ): PluginWireLookup<PluginWebSocketRouteRecord>;
  discoverRpc(query: PluginRpcDiscoveryQuery): PublishedPluginRpcMethod[];
  getRpcHandler(id: string, method: string): PluginWireLookup<PluginRpcHandler>;
  listServices(): PluginServiceInfo[];
  serviceRequest(
    call: PluginServiceCallRequest,
  ): { method: string; input: unknown } | { problem: string };
  useProvider(service: string, pluginId: string | null): Promise<string | null>;
  /**
   * The caller of a plugin rpc request: a plugin when `token` is the live
   * per-load token its `bb.sdk.plugins.callRpc` attaches, the client when no
   * token was sent, and not ok for any other token.
   */
  resolveRpcCaller(token: string | undefined): PluginRpcCallerResolution;
  invokeHttpRoute(
    owner: LoadedPlugin,
    route: PluginHttpRouteRecord,
    context: Context,
  ): Promise<Response>;
  invokeWebSocketRoute(
    owner: LoadedPlugin,
    route: PluginWebSocketRouteRecord,
    context: ExperimentalPluginWebSocketContext,
    asker: Caller | null,
  ): Promise<
    | { ok: true; handlers: ExperimentalPluginWebSocketHandlers }
    | { ok: false; error: string }
  >;
  invokeWebSocketEvent(
    owner: LoadedPlugin,
    route: PluginWebSocketRouteRecord,
    event: "open" | "message" | "close" | "error",
    run: () => void | Promise<void>,
    asker: Caller | null,
  ): Promise<void>;
  /**
   * Runs `handler` on the plugin instance that registered it. The handler's
   * `experimental_signal` aborts when `signal` aborts (null: the caller cannot
   * cancel) or when that instance is reloaded, disabled or removed.
   */
  invokeRpcHandler(
    owner: LoadedPlugin,
    method: string,
    handler: PluginRpcHandler,
    input: unknown,
    caller: ExperimentalPluginRpcCaller,
    user: ExperimentalPluginRpcUser,
    signal: AbortSignal | null,
    /** Who asks, for a call from outside. bb's own calls have none. */
    asker?: Caller | null,
  ): Promise<
    { ok: true; result: JsonValue } | { ok: false; error: PluginRpcError }
  >;
  httpToken(
    id: string,
    options?: { rotate?: boolean },
  ): Promise<string | undefined>;
  listCliContributions(asker?: Caller | null): PluginCliContribution[];
  runCliCommand(
    id: string,
    argv: string[],
    ctx: PluginCliContext,
    asker?: Caller | null,
  ): Promise<PluginCliExecutionResult>;
  listSkillRootContributions(
    scope?: "all" | "agent-configuration",
  ): PluginSkillRootContribution[];
  listAgentTools(): PluginAgentToolContribution[];
  resolveAgentConfiguration(args: {
    context: Omit<PluginAgentConfigurationContext, "pluginMetadata">;
    skillIdsByPlugin: ReadonlyMap<string, readonly string[]>;
  }): Promise<PluginResolvedAgentConfiguration>;
  resolveAgentMcpServers(args: {
    context: Omit<PluginAgentConfigurationContext, "pluginMetadata">;
  }): Promise<PluginResolvedMcpServer[]>;
  resolveProviderEnv(args: {
    providerId: string;
    context: ExperimentalPluginProviderEnvContext;
  }): Promise<PluginResolvedProviderEnv>;
  resolveProviderEnvHealth(args: {
    providerId: string;
    context: ExperimentalPluginProviderEnvHealthContext;
  }): Promise<PluginResolvedProviderEnvHealth | null>;
  listInstructionContributions(): PluginInstructionContribution[];
  /** A registered tool by name, or else the tool a plugin's tool source last
   * listed under that name for `threadId`. */
  findAgentTool(
    name: string,
    threadId?: string,
  ): { pluginId: string; record: PluginAgentToolRecord } | undefined;
  invokeAgentTool(args: {
    pluginId: string;
    record: PluginAgentToolRecord;
    input: unknown;
    ctx: PluginAgentToolContext;
  }): Promise<ToolCallResponse>;
  listMentionProviderContributions(
    asker?: Caller | null,
  ): PluginMentionProviderContribution[];
  searchMentions(args: {
    trigger: PluginMentionTrigger;
    query: string;
    projectId: string | null;
    threadId: string | null;
    signal: AbortSignal;
    asker?: Caller | null;
  }): AsyncIterable<PluginMentionSearchGroup>;
  resolveMention(args: {
    pluginId: string;
    itemId: string;
    /** Who wrote the message. What they can't see must not get into it. */
    sender: ActingFor | null;
  }): Promise<PluginMentionResolveResult>;
  readLogTail(id: string, tail: number): Promise<string[] | undefined>;
  setSchedulesPaused(paused: boolean): void;
  suspendPlugins(args: {
    keep(plugin: InstalledPluginRow): boolean;
  }): Promise<string[]>;
  resumeSuspendedPlugins(): Promise<string[]>;
  dueScheduleSweep(now: number): ItemSweep;
}

const DEFAULT_MENTION_SEARCH_TIMEOUT_MS = 2_000;

interface PendingMentionSearch {
  index: number;
  group: PluginMentionSearchGroup;
}
const DEFAULT_MENTION_RESOLVE_TIMEOUT_MS = 10_000;
const DEFAULT_PROVIDER_ENV_RESOLVE_TIMEOUT_MS = 5_000;
const DEFAULT_THREAD_PROVIDER_ENV_RESOLVE_TIMEOUT_MS = 20_000;
const DEFAULT_STABILIZATION_WINDOW_MS = 30_000;
const DEFAULT_ARTIFACT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const SCHEDULE_SWEEP_BATCH_SIZE = 100;
const SOURCE_ROUTE_THREADS_MAX = 1024;

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

class PluginRpcBoundaryError extends Error {
  constructor(readonly rpcError: PluginRpcError) {
    const issues = rpcError.issues
      ?.slice(0, 3)
      .map((issue) =>
        issue.path
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message,
      )
      .join("; ");
    const summary =
      issues && issues.length > 300
        ? `${sliceUtf16Head(issues, 299)}…`
        : issues;
    super(summary ? `${rpcError.message} (${summary})` : rpcError.message);
    this.name = "PluginRpcBoundaryError";
  }
}

function throwRpcBoundaryError(error: PluginRpcError): never {
  throw new PluginRpcBoundaryError(error);
}

function normalizeAgentToolResult(
  name: string,
  result: unknown,
): ToolCallResponse {
  if (typeof result === "string") {
    return {
      success: true,
      contentItems: [{ type: "inputText", text: result }],
    };
  }
  if (
    result !== null &&
    typeof result === "object" &&
    Array.isArray((result as { content?: unknown }).content)
  ) {
    const { content, isError } = result as {
      content: unknown[];
      isError?: unknown;
    };
    const contentItems = content.map((part, index) => {
      const typed = part as {
        type?: unknown;
        text?: unknown;
        data?: unknown;
        mimeType?: unknown;
      };
      if (typed?.type === "text" && typeof typed.text === "string") {
        return { type: "inputText" as const, text: typed.text };
      }
      if (
        typed?.type === "image" &&
        typeof typed.data === "string" &&
        typeof typed.mimeType === "string"
      ) {
        return {
          type: "inputImage" as const,
          imageUrl: `data:${typed.mimeType};base64,${typed.data}`,
        };
      }
      throw new Error(
        `content[${index}] must be { type: "text", text } or { type: "image", data, mimeType }`,
      );
    });
    return { success: isError !== true, contentItems };
  }
  throw new Error(
    `tool "${name}" execute() must return a string or { content: [...], isError? }`,
  );
}

function normalizeMentionSearchItems(
  providerId: string,
  result: unknown,
): PluginMentionSearchItem[] {
  if (!Array.isArray(result)) {
    throw new Error(
      `mention provider "${providerId}" search() must return an array of items`,
    );
  }
  return result.map((item, index) => {
    const typed = item as {
      id?: unknown;
      title?: unknown;
      subtitle?: unknown;
      icon?: unknown;
    } | null;
    if (
      typeof typed?.id !== "string" ||
      typed.id.length === 0 ||
      typeof typed.title !== "string" ||
      typed.title.trim().length === 0 ||
      (typed.subtitle !== undefined && typeof typed.subtitle !== "string") ||
      (typed.icon !== undefined && typeof typed.icon !== "string")
    ) {
      throw new Error(
        `mention provider "${providerId}" items[${index}] must be { id: string, title: string, subtitle?, icon? }`,
      );
    }
    return {
      itemId: `${providerId}:${typed.id}`,
      title: typed.title,
      subtitle:
        typeof typed.subtitle === "string" && typed.subtitle.trim().length > 0
          ? typed.subtitle
          : null,
      icon:
        typeof typed.icon === "string" && typed.icon.trim().length > 0
          ? typed.icon
          : null,
    };
  });
}

function installedPluginOfferedBy(
  record: PluginSourceInstallRow | undefined,
): InstalledPlugin["offeredBy"] {
  return record === undefined
    ? null
    : {
        sourceId: record.sourceId,
        sourceName: record.sourceName,
        installedBy: record.installedBy,
      };
}

export function createPluginService(deps: PluginServiceDeps): PluginService {
  const logger = deps.logger;
  const installHandlerTimeoutMs = deps.installHandlerTimeoutMs ?? 30_000;

  async function runInstallHandlers(id: string): Promise<void> {
    const plugin = loaded.get(id);
    if (plugin === undefined) return;
    const handlers = [...plugin.handle.installHandlers];
    if (handlers.length === 0) return;
    const run = (async () => {
      for (const handler of handlers) {
        await invokeWrapped(plugin, "install handler", () => handler());
      }
    })();
    if (!(await settledWithin(run, installHandlerTimeoutMs))) {
      pluginLog.warn(
        id,
        `install handlers were still running after ${installHandlerTimeoutMs / 1000}s; the install finished without waiting for them`,
      );
    }
  }
  const bundledPlugins =
    deps.bundledPlugins ?? listBundledPluginRegistrations();
  const retiredBundledPlugins =
    deps.retiredBundledPlugins ?? RETIRED_BUNDLED_PLUGINS;
  function isOrphanedBuiltinRow(row: InstalledPluginRow): boolean {
    return (
      row.sourceKind === "builtin" &&
      !bundledPlugins.some((bundled) => bundled.name === row.sourceBuiltinName)
    );
  }
  const mentionSearchTimeoutMs =
    deps.mentionSearchTimeoutMs ?? DEFAULT_MENTION_SEARCH_TIMEOUT_MS;
  const mentionSearches = createMentionSearchSlots<
    object,
    Awaited<ReturnType<PluginMentionProviderRecord["search"]>>
  >(mentionSearchTimeoutMs);
  const mentionSlots = new WeakMap<
    PluginMentionProviderRecord,
    Map<string, object>
  >();
  /** One person's typing must not push out what someone else is looking for. */
  function mentionSlot(
    record: PluginMentionProviderRecord,
    asker: Caller | null,
  ): object {
    if (asker === null || !asker.limited) return record;
    const slots = mentionSlots.get(record) ?? new Map<string, object>();
    mentionSlots.set(record, slots);
    const { userId } = asker.principal;
    const slot = slots.get(userId) ?? {};
    slots.set(userId, slot);
    return slot;
  }
  const mentionResolveTimeoutMs =
    deps.mentionResolveTimeoutMs ?? DEFAULT_MENTION_RESOLVE_TIMEOUT_MS;
  const providerEnvResolveTimeoutMs =
    deps.providerEnvResolveTimeoutMs ?? DEFAULT_PROVIDER_ENV_RESOLVE_TIMEOUT_MS;
  const threadProviderEnvResolveTimeoutMs =
    deps.providerEnvResolveTimeoutMs ??
    DEFAULT_THREAD_PROVIDER_ENV_RESOLVE_TIMEOUT_MS;
  const providerEnvPluginIds = new Map<string, Set<string>>();
  const stabilizationWindowMs =
    deps.stabilizationWindowMs ?? DEFAULT_STABILIZATION_WINDOW_MS;
  const artifactRetentionMs =
    deps.artifactRetentionMs ?? DEFAULT_ARTIFACT_RETENTION_MS;
  const now = deps.now ?? Date.now;
  const marketplaceManifestCache = new Map<
    string,
    { manifestJson: string; manifest: MarketplaceManifest | null }
  >();
  let lastNotifiedProviderRegistrationRevision =
    deps.providerRegistry?.getRegistrationRevision() ?? 0;
  const scheduleStabilizationWindow =
    deps.scheduleStabilizationWindow ??
    ((durationMs: number, onElapsed: () => void) => {
      const timer = setTimeout(onElapsed, durationMs);
      return () => clearTimeout(timer);
    });

  const HTTP_TOKEN_FILE = ".http-token";
  let schedulesPaused = false;
  const runningSchedules = new Set<string>();
  let loadPassActive = false;
  const suspendedPluginIds = new Set<string>();

  const {
    REGISTRATION_MUTATION_KEY,
    registrationProblems,
    appBundles,
    bindSdk: bindRuntimeSdk,
    resolveRpcCaller,
    buildThreadDto,
    builtinSourceWatchers,
    checkEngineRange,
    checkPluginSdkRange,
    disposeAll,
    disposeOne,
    buildQueuedMessageEventEmitter,
    emitThreadEvent,
    getStatus,
    describeContext,
    restartsFor,
    describeServices,
    providedServices,
    outdatedExperiments,
    serviceRequest,
    serviceProvider,
    settingDescriptors,
    useProvider,
    handlerStats,
    handleUncaughtException,
    hungServices,
    hostArtifacts,
    identities,
    invokeOwned,
    invokeWrapped,
    openness,
    chooseAudience,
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
    isPackagedBuiltinEntry,
    abortLoad,
    loadAll,
    loaded,
    loadOne,
    withServerBridgesHeld,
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
    pluginLog,
  } = createPluginRuntime({
    deps,
    includedBuiltinNames: new Set(
      bundledPlugins
        .filter((plugin) => plugin.autoInstall)
        .map((plugin) => plugin.name),
    ),
    machineEnrollments: deps.machineEnrollments ?? null,
    settingsChanged: notifyPluginsChanged,
    syncCliSkill,
  });

  let managedValidateInstallDir!: (
    args: RegisterInstalledArgs,
  ) => Promise<PluginManifest>;
  const {
    assertInstallRegistrationAvailable,
    backfillNormalizedPluginRegistrations,
    emptyPluginUpdateState,
    installBuiltinSource,
    installPathSource,
    installedUpdateVersion,
    npmIntentForRow,
    pathSourceNotice,
    preservePathPluginsInside,
    provenanceForRow,
    registerInstalled,
    registrationMatchesForActivation,
    refuseBuiltinShadow,
    restoreRegistration,
    sourceFingerprint,
  } = createPluginRegistration({
    runInstallHandlers,
    pluginLog,
    safeModeActivationRefusal,
    deps,
    bundledPlugins,
    withLifecycleLock,
    disposeOne,
    loadOne,
    statuses,
    validateInstallDir: (args) => managedValidateInstallDir(args),
    checkEngineRange,
    checkPluginSdkRange,
    syncCliSkill,
    notifyPluginsChanged,
    list,
  });

  const {
    activateManagedUpdate,
    recoverIncompletePluginRollbacks,
    runArtifactGc,
  } = createPluginActivation({
    deps,
    now,
    artifactRetentionMs,
    stabilizationWindowMs,
    scheduleStabilizationWindow,
    stabilizingPluginIds,
    statuses,
    statusListeners,
    withArtifactLock,
    withLifecycleLock,
    disposeOne,
    loadOne,
    restoreRegistration,
    provenanceForRow,
    registrationMatchesForActivation,
    emptyPluginUpdateState,
    sourceFingerprint,
    installedUpdateVersion,
    syncCliSkill,
    notifyPluginsChanged,
  });

  const managedPluginArtifacts = createManagedPluginArtifacts({
    deps,
    pluginLog,
    withArtifactLock,
    sourceKind,
    checkEngineRange,
    checkPluginSdkRange,
    isPackagedBuiltinEntry,
    registerInstalled,
    assertInstallRegistrationAvailable,
    refuseBuiltinShadow,
    activateManagedUpdate,
  });
  managedValidateInstallDir = managedPluginArtifacts.validateInstallDir;
  const { installGitSource, installNpmSource } = managedPluginArtifacts;

  const pluginUpdates = createPluginUpdates({
    deps,
    safeModeActivationRefusal,
    registrationMutationKey: REGISTRATION_MUTATION_KEY,
    withLifecycleLock,
    withPluginOperationLock,
    notifyPluginsChanged,
    installedUpdateVersion,
    npmIntentForRow,
    rangeUpgradeBasisForRow,
    managedArtifacts: managedPluginArtifacts,
    runArtifactGc,
  });

  function resolveAgentToolPresentation(
    pluginId: string,
    record: PluginAgentToolRecord,
  ): ThreadEventItemPresentation {
    return fillPluginPresentation({
      declared: record.presentation,
      brandingIcon: loaded.get(pluginId)?.manifest.branding.icon,
      label: {
        pending: `Running ${record.name}`,
        completed: `Ran ${record.name}`,
      },
    });
  }

  function findLoadedTheme(
    themeId: string,
  ): PluginManifest["themes"][number] | undefined {
    for (const [pluginId, plugin] of loaded) {
      const theme = plugin.manifest.themes.find(
        (entry) => formatPluginThemeId(pluginId, entry.id) === themeId,
      );
      if (theme) return theme;
    }
    return undefined;
  }

  function brandingAssetSetFor(id: string): PluginBrandingAssetSet | undefined {
    return loaded.has(id)
      ? brandingAssets.get(id)
      : identities.get(id)?.brandingAssets;
  }

  function assetPayload(asset: PluginBrandingAssetSnapshot): {
    bytes: Uint8Array;
    contentType: string;
    hash: string;
  } {
    return {
      bytes: asset.bytes,
      contentType: asset.contentType,
      hash: asset.hash,
    };
  }

  function toToolContribution(
    pluginId: string,
    record: PluginAgentToolRecord,
    inputSchema: unknown = record.inputSchema,
  ): PluginAgentToolContribution {
    return {
      pluginId,
      tool: {
        name: record.name,
        description: record.description,
        inputSchema,
        presentation: resolveAgentToolPresentation(pluginId, record),
        ...(record.alwaysListed ? { alwaysListed: true } : {}),
      },
      instructions: record.instructions,
    };
  }

  function readThreadPluginMetadata(
    threadId: string,
    pluginIds: string[],
  ): Map<string, JsonObject> {
    const metadataByPluginId = new Map<string, JsonObject>();
    for (const row of listThreadPluginMetadataRows(
      deps.db,
      threadId,
      pluginIds,
    )) {
      const metadata = parsePersistedPluginMetadata(row.metadataJson);
      if (metadata === undefined) {
        logger.warn(
          `Ignoring corrupt plugin metadata for thread ${threadId}, plugin ${row.pluginId}`,
        );
      }
      metadataByPluginId.set(row.pluginId, metadata ?? {});
    }
    return metadataByPluginId;
  }

  const sourceRecords = new WeakMap<
    PluginAgentToolRecord,
    NormalizedPluginToolSource
  >();
  const sourceRoutesByThread = new Map<
    string,
    Map<string, { pluginId: string; record: PluginAgentToolRecord }>
  >();

  function setSourceRoutes(
    threadId: string,
    routes: Map<string, { pluginId: string; record: PluginAgentToolRecord }>,
  ): void {
    sourceRoutesByThread.delete(threadId);
    if (routes.size === 0) return;
    sourceRoutesByThread.set(threadId, routes);
    if (sourceRoutesByThread.size > SOURCE_ROUTE_THREADS_MAX) {
      const oldest = sourceRoutesByThread.keys().next().value;
      if (oldest !== undefined) sourceRoutesByThread.delete(oldest);
    }
  }

  function sourceToolRecord(
    source: NormalizedPluginToolSource,
    tool: { name: string; description: string; inputSchema: unknown },
  ): PluginAgentToolRecord {
    const record: PluginAgentToolRecord = {
      name: tool.name,
      description: tool.description,
      presentation: source.presentation,
      instructions: null,
      alwaysListed: false,
      open: source.open,
      inputSchema: tool.inputSchema,
      parse: (input) => ({ ok: true, value: input }),
      execute: (params, ctx) => source.execute(tool.name, params, ctx),
    };
    sourceRecords.set(record, source);
    return record;
  }

  function collectAgentTools(): Array<{
    pluginId: string;
    record: PluginAgentToolRecord;
  }> {
    const seen = new Set<string>(RESERVED_AGENT_TOOL_NAMES);
    const out: Array<{ pluginId: string; record: PluginAgentToolRecord }> = [];
    for (const [id, plugin] of [...loaded.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      for (const record of plugin.handle.agentTools) {
        if (seen.has(record.name)) continue;
        seen.add(record.name);
        out.push({ pluginId: id, record });
      }
    }
    return out;
  }

  function cliContributions(
    asker: Caller | null = null,
  ): PluginCliContribution[] {
    const contributions: PluginCliContribution[] = [];
    for (const [id, plugin] of [...loaded.entries()]) {
      const registration = plugin.handle.cli.registration;
      if (!registration || !mayUsePart(asker, openness(id), registration))
        continue;
      contributions.push({
        pluginId: id,
        name: registration.name,
        summary: registration.summary,
        commands: registration.commands.map((command) => ({ ...command })),
        rendersHelp: registration.rendersHelp,
      });
    }
    return contributions.sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  }

  async function syncCliSkill(): Promise<void> {
    try {
      await syncPluginCommandsSkill(deps.dataDir, cliContributions());
    } catch (error) {
      logger.warn(
        `failed to sync the plugin-commands skill: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  function notifyPluginsChanged(): void {
    const changes: SystemChangeKind[] = ["plugins-changed"];
    const providerRegistrationRevision =
      deps.providerRegistry?.getRegistrationRevision();
    if (
      providerRegistrationRevision !== undefined &&
      providerRegistrationRevision !== lastNotifiedProviderRegistrationRevision
    ) {
      lastNotifiedProviderRegistrationRevision = providerRegistrationRevision;
      changes.push("provider-registrations-changed");
    }
    deps.hub.notifySystem(changes);
    deps.onPluginsChanged?.();
  }

  function compactPath(path: string): string {
    const home = homedir();
    return path === home
      ? "~"
      : path.startsWith(`${home}/`)
        ? `~/${path.slice(home.length + 1)}`
        : path;
  }

  function updateTrackingForRow(row: InstalledPluginRow): string {
    return (row.sourceKind === "npm" && row.sourceNpmSpecKind !== "exact") ||
      (row.sourceKind === "git" &&
        (row.sourceGitRefKind === "branch" || row.sourceGitRange !== null))
      ? "tracks compatible"
      : "pinned";
  }

  function sourceDisplayForRow(row: InstalledPluginRow): string {
    if (row.sourceKind === "path") {
      return `path · ${compactPath(row.sourcePath ?? row.rootDir)}`;
    }
    if (row.sourceKind === "builtin") return `builtin · ${row.id}`;
    if (row.sourceKind === "npm") {
      return `npm · ${row.sourceNpmPackage ?? row.id} · ${updateTrackingForRow(row)}`;
    }
    const range = row.sourceGitRange === null ? "" : ` · ${row.sourceGitRange}`;
    return `git · ${row.sourceGitUrl ?? row.source}${range} · ${updateTrackingForRow(row)}`;
  }

  function updateStateForRow(
    row: InstalledPluginRow,
  ): InstalledPlugin["updateState"] {
    const persisted = parsePersistedUpdateEntry(row);
    const failure =
      row.lastFailureVersion !== null &&
      row.lastFailureAt !== null &&
      row.lastFailureDetail !== null
        ? {
            version: row.lastFailureVersion,
            label:
              row.lastFailureLabel ??
              [persisted?.candidate, persisted?.blocked].find(
                (version) => version?.version === row.lastFailureVersion,
              )?.label ??
              pluginVersionLabelForRow(row, row.lastFailureVersion),
            at: row.lastFailureAt,
            detail: row.lastFailureDetail,
          }
        : undefined;
    return {
      ...(persisted === null ? {} : { outcome: persisted.outcome }),
      ...(persisted?.outcome === "unavailable"
        ? { detail: persisted.detail }
        : {}),
      ...(persisted?.candidate === undefined
        ? {}
        : {
            availableVersion: persisted.candidate.version,
            availableLabel: persisted.candidate.label,
          }),
      ...(persisted?.blocked === undefined
        ? {}
        : {
            blockedVersion: persisted.blocked.version,
            blockedLabel: persisted.blocked.label,
            blockedReasons: persisted.blocked.reasons,
          }),
      ...(persisted?.rangeUpgrade === undefined
        ? {}
        : { rangeUpgrade: persisted.rangeUpgrade }),
      ...(row.lastUpdateCheckAt === null
        ? {}
        : { lastCheckAt: row.lastUpdateCheckAt }),
      ...(failure === undefined ? {} : { lastFailure: failure }),
    };
  }

  function capabilitySummary(
    manifest: PluginManifest | undefined,
    loadedPlugin: LoadedPlugin | undefined,
  ): PluginCapabilitySummary {
    const capabilities: PluginCapabilitySummary = [];
    if (manifest !== undefined) {
      for (const skillName of manifest.skillNames) {
        capabilities.push({
          kind: "skill",
          id: skillName,
          label: skillName,
          detail: "Skill this plugin adds to your agents",
        });
      }
      for (const theme of manifest.themes) {
        capabilities.push({
          kind: "theme",
          id: theme.id,
          label: theme.name,
          detail: theme.description,
        });
      }
    }
    for (const tool of loadedPlugin?.handle.agentTools ?? []) {
      capabilities.push({
        kind: "agent-tool",
        id: tool.name,
        label: tool.name,
        detail: tool.description,
      });
    }
    for (const provider of loadedPlugin?.handle.mentionProviders ?? []) {
      capabilities.push({
        kind: "thread-integration",
        id: `mention:${provider.id}`,
        label: provider.label,
        detail: `Mentions with ${provider.triggers.join(", ")}`,
      });
    }
    return capabilities;
  }

  function shellSourceForRow(row: InstalledPluginRow): PluginShellSource {
    const runtime = getStatus(row);
    const loadedPlugin = loaded.get(row.id);
    const manifest =
      loadedPlugin?.manifest ?? identities.get(row.id)?.manifest ?? null;
    const brandingSet = brandingAssetSetFor(row.id);
    const app = appBundles.get(row.id)?.state ?? {
      hasApp: false,
      bundle: null,
    };
    return {
      id: row.id,
      source: row.source,
      version: loadedPlugin?.manifest.version ?? row.version,
      provenance: row.provenance,
      ...(row.catalogMarketplaceName === null
        ? {}
        : { catalogMarketplaceName: row.catalogMarketplaceName }),
      updateState: updateStateForRow(row),
      enabled: row.enabled,
      name: manifest?.name ?? null,
      icon: manifest?.branding.icon ?? null,
      iconUrl: brandingSet?.compactIcon?.url ?? null,
      status: runtime.status,
      statusDetail: runtime.detail,
      hasSettings: Object.keys(settingDescriptors(row.id) ?? {}).length > 0,
      app:
        describeContext(row.id)?.state === "standby"
          ? { ...app, bundle: null }
          : app,
      provides: providedServices(row.id),
      logoUrl: brandingSet?.logo?.url ?? null,
      logoDarkUrl: brandingSet?.logoDark?.url ?? null,
      icons: Object.fromEntries(
        [...(brandingSet?.icons ?? [])].map(([name, asset]) => [
          name,
          asset.url,
        ]),
      ),
    };
  }

  function installedRowsById(): InstalledPluginRow[] {
    return listInstalledPlugins(deps.db).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
  }

  function list(): InstalledPlugin[] {
    const scheduleRows = listPluginSchedules(deps.db);
    const rows = installedRowsById();
    const catalogData = installedCatalogData(rows);
    const offeredBy = new Map(
      listPluginSourceInstalls(deps.db).map((record) => [
        record.pluginId,
        record,
      ]),
    );
    return rows.map((row) => {
      const stats = handlerStats.get(row.id);
      const loadedPlugin = loaded.get(row.id);
      const cliRegistration = loadedPlugin?.handle.cli.registration;
      const context = describeContext(row.id);
      const manifest =
        loadedPlugin?.manifest ?? identities.get(row.id)?.manifest;
      const catalogMetadata = catalogData.metadataByPluginId.get(row.id) ?? {
        screenshots: [],
        collections: [],
      };
      return {
        ...shellSourceForRow(row),
        rootDir: row.rootDir,
        ...(row.catalogEntryId === null
          ? {}
          : { catalogEntryId: row.catalogEntryId }),
        offeredBy: installedPluginOfferedBy(offeredBy.get(row.id)),
        publisherLabel: pluginPublisherLabel({
          sourceKind: row.sourceKind,
          provenance: row.provenance,
          catalogMarketplaceName: row.catalogMarketplaceName,
          labels: catalogData.publisherLabels,
        }),
        isOrphanedBuiltin: isOrphanedBuiltinRow(row),
        sourceDisplay: sourceDisplayForRow(row),
        sourceNotice:
          row.sourceKind === "path"
            ? pathSourceNotice({ id: row.id, rootDir: row.rootDir })
            : null,
        description: manifest?.description ?? null,
        ...catalogMetadata,
        handlerStats: stats
          ? { ...stats }
          : { count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
        ...(context ? { context } : {}),
        services: (loadedPlugin?.services ?? []).map((service) => ({
          name: service.record.name,
          state: service.state,
        })),
        schedules: scheduleRows
          .filter((schedule) => schedule.pluginId === row.id)
          .map((schedule) => ({
            name: schedule.name,
            cron: schedule.cron,
            nextRunAt: schedule.nextRunAt,
            lastRunAt: schedule.lastRunAt,
            lastStatus: schedule.lastStatus,
            lastError: schedule.lastError,
          })),
        cliCommand: cliRegistration
          ? { name: cliRegistration.name, summary: cliRegistration.summary }
          : null,
        capabilities: capabilitySummary(manifest, loadedPlugin),
        providerIds:
          loadedPlugin?.handle
            .listProviderDeclarations()
            .map((declaration) => declaration.id) ?? [],
      };
    });
  }

  function isOpenToEveryone(id: string): boolean {
    return isPluginOpen(openness(id));
  }

  function partProblem(
    owner: LoadedPlugin,
    part: { open: boolean },
    caller: Caller | null,
  ): string | null {
    return mayUsePart(caller, openness(owner.pluginId), part)
      ? null
      : closedMessage(caller, owner.manifest.name);
  }

  /** The agent of a thread, when others than the owner can write there. */
  function sharedThreadAgent(threadId: string): Caller | null {
    if (!hasOtherPeople(deps.db)) return null;
    const caller = callerOf(
      deps.db,
      principalOf(deps.db, { kind: "agent", threadId }),
    );
    return caller.limited ? caller : null;
  }

  function shellSummary(): PluginShellSummaryResponse {
    return {
      version: PLUGIN_SHELL_SUMMARY_VERSION,
      plugins: installedRowsById().map((row) =>
        toPluginShellSummary(shellSourceForRow(row)),
      ),
    };
  }

  type InstalledCatalogMetadata = Pick<
    InstalledPlugin,
    | "categoryId"
    | "category"
    | "screenshots"
    | "collections"
    | "publishedAt"
    | "updatedAt"
  >;

  function rangeUpgradeBasisForRow(row: InstalledPluginRow): RangeUpgradeBasis {
    if (row.provenance !== "catalog" || row.catalogEntryId === null) {
      return { kind: "release" };
    }
    const marketplace = getPluginMarketplace(
      deps.db,
      row.catalogMarketplaceName ?? CURATED_PLUGIN_MARKETPLACE_NAME,
    );
    if (marketplace === undefined || !marketplace.enabled) {
      return { kind: "release" };
    }
    const manifest = cachedMarketplaceManifest(marketplace);
    if (manifest === null) return { kind: "none" };
    const entry = manifest.plugins.find(
      (plugin) => plugin.id === row.catalogEntryId,
    );
    if (entry === undefined) return { kind: "none" };
    const range = catalogRangeForInstalledSource(entry, row);
    return range === null ? { kind: "none" } : { kind: "catalog", range };
  }

  function cachedMarketplaceManifest(
    marketplace: PluginMarketplaceRow,
  ): MarketplaceManifest | null {
    const cached = marketplaceManifestCache.get(marketplace.name);
    if (cached?.manifestJson === marketplace.manifestJson) {
      return cached.manifest;
    }
    let manifest: MarketplaceManifest | null = null;
    try {
      manifest = parseStoredMarketplaceManifest(marketplace, (message) =>
        logger.warn(message),
      );
    } catch (error) {
      logger.warn(
        `failed to read the stored "${marketplace.name}" marketplace catalog: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    marketplaceManifestCache.set(marketplace.name, {
      manifestJson: marketplace.manifestJson,
      manifest,
    });
    return manifest;
  }

  function installedCatalogData(rows: readonly InstalledPluginRow[]): {
    metadataByPluginId: ReadonlyMap<string, InstalledCatalogMetadata>;
    publisherLabels: ReadonlyMap<string, string>;
  } {
    const rowsByMarketplace = new Map<string, InstalledPluginRow[]>();
    const marketplaceNamesInUse = new Set<string>();
    for (const row of rows) {
      if (row.catalogMarketplaceName === null) continue;
      marketplaceNamesInUse.add(row.catalogMarketplaceName);
      if (row.catalogEntryId === null) continue;
      const marketplaceRows =
        rowsByMarketplace.get(row.catalogMarketplaceName) ?? [];
      marketplaceRows.push(row);
      rowsByMarketplace.set(row.catalogMarketplaceName, marketplaceRows);
    }

    const metadataByPluginId = new Map<string, InstalledCatalogMetadata>();
    const publisherLabels = new Map<string, string>();
    if (marketplaceNamesInUse.size === 0) {
      marketplaceManifestCache.clear();
      return { metadataByPluginId, publisherLabels };
    }
    const marketplaces = listPluginMarketplaces(deps.db);
    const marketplaceByName = new Map(
      marketplaces.map((marketplace) => [marketplace.name, marketplace]),
    );
    const marketplaceNames = new Set(marketplaceByName.keys());
    for (const name of marketplaceManifestCache.keys()) {
      if (!marketplaceNames.has(name)) marketplaceManifestCache.delete(name);
    }
    for (const marketplaceName of marketplaceNamesInUse) {
      const marketplace = marketplaceByName.get(marketplaceName);
      if (marketplace === undefined) continue;
      const manifest = cachedMarketplaceManifest(marketplace);
      publisherLabels.set(
        marketplaceName,
        marketplacePublisherLabel({
          marketplaceName,
          displayName: manifest?.displayName ?? marketplaceName,
        }),
      );
      if (manifest === null) continue;
      const marketplaceRows = rowsByMarketplace.get(marketplaceName) ?? [];
      const screenshotsByEntry =
        marketplace.sourceKind === "https"
          ? null
          : storedMarketplaceScreenshots(deps.dataDir, marketplace.name);
      const entriesById = new Map<
        string,
        MarketplaceManifest["plugins"][number]
      >();
      for (const entry of manifest.plugins) {
        entriesById.set(entry.id, entry);
        if (isBundledMarketplaceEntry(entry)) {
          entriesById.set(entry.source.bundled.plugin, entry);
        }
      }
      for (const row of marketplaceRows) {
        const entry = entriesById.get(row.catalogEntryId ?? "");
        if (entry === undefined) continue;
        const storedScreenshots = screenshotsByEntry?.get(entry.id);
        try {
          metadataByPluginId.set(row.id, {
            ...catalogEntryMetadata({
              manifest,
              entry,
              base: marketplaceRowIconBase(marketplace),
              ...(storedScreenshots === undefined ? {} : { storedScreenshots }),
            }),
            collections: marketplaceEntryCollections(manifest, entry.id),
          });
        } catch (error) {
          logger.warn(
            `failed to read catalog metadata for plugin "${row.id}" from marketplace "${marketplace.name}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return { metadataByPluginId, publisherLabels };
  }

  function pluginProviderCatalog(
    row: InstalledPluginRow,
  ): Array<{ id: string; displayName: string }> {
    const manifest =
      loaded.get(row.id)?.manifest ?? identities.get(row.id)?.manifest;
    const catalog = new Map(
      (manifest?.providerCatalog ?? []).map((provider) => [
        provider.id,
        provider,
      ]),
    );
    if (!row.enabled) {
      for (const provider of getDisabledPluginProviderCatalog(deps.db, row.id))
        catalog.set(provider.id, provider);
    }
    return [...catalog.values()];
  }

  function pluginProviderIds(row: InstalledPluginRow): Set<string> {
    return new Set([
      ...pluginProviderCatalog(row).map((provider) => provider.id),
      ...(loaded
        .get(row.id)
        ?.handle.listProviderDeclarations()
        .map((declaration) => declaration.id) ?? []),
    ]);
  }

  async function deleteRemovedPluginData(
    row: InstalledPluginRow,
    providerIds: ReadonlySet<string>,
  ): Promise<void> {
    deps.onPluginUnregistered?.(row.id);
    forgetPluginRecommendation(deps.db, row.id);
    forgetPluginProviders(deps.db, row.id, providerIds);
    // The uninstalled tree is no longer reloadable, so stop the module
    // resolve hook from scanning it on every later import.
    forgetMutableRoot(row.rootDir);
    deletePluginSchedules(deps.db, row.id);
    deleteAllPluginSettings(deps.db, row.id);
    for (const directory of [
      pluginDirectory(deps.dataDir, row.id, "secrets"),
      pluginDirectory(deps.dataDir, row.id, "files"),
      pluginHostRuntimeDirectory(deps.dataDir, row.id),
    ]) {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async function forgetLoadedPlugin(id: string): Promise<void> {
    await withLifecycleLock(id, () => disposeOne(id));
    statuses.delete(id);
    handlerStats.delete(id);
    registrationProblems.delete(id);
    appBundles.delete(id);
    brandingAssets.delete(id);
    identities.delete(id);
  }

  async function removeInstalled(row: InstalledPluginRow): Promise<void> {
    const providerIds = pluginProviderIds(row);
    await forgetLoadedPlugin(row.id);
    await deleteRemovedPluginData(row, providerIds);
    deleteInstalledPlugin(deps.db, row.id);
    const managedDir =
      row.activeArtifactId === null && row.sourceKind === "git"
        ? row.rootDir
        : row.activeArtifactId === null &&
            row.sourceKind === "npm" &&
            row.sourceNpmPackage !== null &&
            row.sourceNpmRequestedSpec !== null
          ? npmInstallPrefix(
              deps.dataDir,
              row.sourceNpmPackage,
              row.sourceNpmRequestedSpec || "latest",
            )
          : undefined;
    if (managedDir !== undefined) {
      await rm(managedDir, { recursive: true, force: true });
    }
    await removeUnusedPluginArtifacts({
      db: deps.db,
      dataDir: deps.dataDir,
      pluginId: row.id,
      warn: (message) => logger.warn(message),
    });
  }

  const pluginListReconciler = createPluginListReconciler({
    deps,
    emptyPluginUpdateState,
    removeInstalled,
    deleteRetiredPluginData: (row) => deleteRemovedPluginData(row, new Set()),
  });

  async function reconcileBuiltinPlugins(): Promise<void> {
    await pluginListReconciler.reconcileBeforeLoad([
      await builtinPluginOfferSource({
        bundledPlugins,
        retiredPlugins: retiredBundledPlugins,
      }),
    ]);
  }

  return {
    isBuiltin: isBuiltinPluginId,

    listThemes() {
      return [...loaded.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([pluginId, plugin]) =>
          plugin.manifest.themes.map((theme) => ({
            id: formatPluginThemeId(pluginId, theme.id),
            pluginId,
            name: theme.name,
            description: theme.description,
          })),
        );
    },

    async readThemeCss(themeId) {
      const theme = findLoadedTheme(themeId);
      if (!theme) return null;
      try {
        const css = await readFile(theme.cssPath, "utf8");
        return css.length <= CUSTOM_THEME_CSS_MAX_LENGTH ? css : null;
      } catch {
        return null;
      }
    },

    readThemeCodeTheme(themeId) {
      const theme = findLoadedTheme(themeId);
      if (!theme) return null;
      return readPluginThemeCodeTheme(
        themeId,
        theme.codeTheme ?? undefined,
        theme.codeThemePaths,
      );
    },

    events: {
      emitEnvironmentRemoved(removal) {
        emitThreadEvent("experimental_environment.removed", () => ({
          removal,
        }));
      },
      emitThreadEvents(threadId) {
        emitThreadEvent("experimental_thread.events", () => {
          const thread = getThread(deps.db, threadId);
          return thread === null
            ? null
            : {
                thread: buildThreadDto(thread),
                sequence: getLatestThreadSequence(deps.db, { threadId }),
              };
        });
      },
      emitTerminalInput(terminal) {
        emitThreadEvent("experimental_terminal.input", () => ({ terminal }));
      },
      emitHostDeleted(host) {
        emitThreadEvent("experimental_host.deleted", () => ({
          host: toHostRecord(host, "disconnected"),
        }));
      },
      emitThreadCreated(thread) {
        emitThreadEvent("thread.created", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadActive(thread) {
        emitThreadEvent("thread.active", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadIdle(thread) {
        emitThreadEvent("thread.idle", () => ({
          thread: buildThreadDto(thread),
          ...latestIdleReply(deps.db, thread.id),
        }));
        emitThreadEvent("experimental_thread.settled", () => ({
          outcome: "completed",
          thread: buildThreadDto(thread),
          lastAssistantText: getLatestTurnFinalOutput(deps.db, thread.id),
        }));
      },
      emitThreadFailed(thread) {
        emitThreadEvent("thread.failed", () => ({
          thread: buildThreadDto(thread),
          error: getLastThreadErrorMessage(deps.db, thread.id),
        }));
        emitThreadEvent("experimental_thread.settled", () => ({
          outcome: "failed",
          thread: buildThreadDto(thread),
          error: getLastThreadErrorMessage(deps.db, thread.id),
        }));
      },
      emitThreadArchived(thread) {
        emitThreadEvent("thread.archived", () => ({
          thread: buildThreadDto(thread),
        }));
        emitThreadEvent("experimental_thread.settled", () => ({
          outcome: "archived",
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadUnarchived(thread) {
        emitThreadEvent("thread.unarchived", () => ({
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadParentChanged(thread, previousParentThreadId) {
        emitThreadEvent("experimental_thread.parentChanged", () => ({
          thread: buildThreadDto(thread),
          previousParentThreadId,
        }));
      },
      emitThreadDeleted(thread) {
        emitThreadEvent("thread.deleted", () => ({
          thread: buildThreadDto(thread),
        }));
        emitThreadEvent("experimental_thread.settled", () => ({
          outcome: "deleted",
          thread: buildThreadDto(thread),
        }));
      },
      emitThreadRead(threadId) {
        emitThreadEvent("experimental_thread.read", () => {
          const thread = getThread(deps.db, threadId);
          if (
            thread === null ||
            (thread.lastReadAt ?? 0) < thread.latestAttentionAt
          ) {
            return null;
          }
          return { thread: buildThreadDto(thread) };
        });
      },
      emitInteractionPending(thread, interaction) {
        emitThreadEvent("interaction.pending", () => ({
          thread: buildThreadDto(thread),
          interaction,
        }));
      },
      emitMessageQueued: buildQueuedMessageEventEmitter("message.queued"),
      emitMessageDispatched:
        buildQueuedMessageEventEmitter("message.dispatched"),
      emitMessageCancelled(entry) {
        buildQueuedMessageEventEmitter("message.cancelled")(entry);
        emitThreadEvent("experimental_thread.settled", () => {
          const thread = getThread(deps.db, entry.threadId);
          return thread === null || thread.deletedAt !== null
            ? null
            : { outcome: "cancelled", thread: buildThreadDto(thread), entry };
        });
      },
      emitTurnFailed(threadId) {
        // Built lazily inside the emitter: with no listener the failure path
        // pays one map lookup and never touches the database.
        emitThreadEvent("turn.failed", () =>
          buildTurnFailedEvent(deps.db, threadId),
        );
      },
    },

    hooks: {
      listHooks: listPluginHooks,
      invokeHook: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
      isLoadingPlugins: () => loadPassActive,
    },

    environmentProviders: {
      listEnvironmentCompositions: listPluginEnvironmentCompositions,
      listEnvironmentProviders: listPluginEnvironmentProviders,
      getEnvironmentProvider: getPluginEnvironmentProvider,
      invokeProvider: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
    },

    serverAccessProviders: {
      list: listPluginServerAccessProviders,
      invoke: async (record, run) => {
        const outcome = await invokeOwned(record, "server access", run);
        if (!outcome.ok) {
          throw new Error(
            `The "${record.pluginId}" plugin's server access provider "${record.provider.id}" failed: ${outcome.error}`,
          );
        }
        return outcome.value;
      },
    },

    machineProviders: {
      listMachineProviders: listPluginMachineProviders,
      getMachineProvider: getPluginMachineProvider,
      invokeProvider: invokeOwned,
      decisionTimeoutMs: DEFAULT_PLUGIN_HOOK_TIMEOUT_MS,
    },

    bindSdk: bindRuntimeSdk,

    async start(options) {
      setLoadHold(options?.hold ?? null);
      loadPassActive = true;
      try {
        await backfillNormalizedPluginRegistrations();
        await withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
          for (const artifact of listPendingGitPluginArtifacts(deps.db)) {
            await withArtifactLock(artifact.path, () =>
              recoverInterruptedGitPluginPromotion(artifact.path),
            );
          }
          await recoverIncompletePluginRollbacks();
        });
        await reconcileBuiltinPlugins();
        await loadAll();
      } finally {
        loadPassActive = false;
      }
      await withPluginOperationLock(REGISTRATION_MUTATION_KEY, runArtifactGc);
      if (deps.watchBuiltinPluginSources) {
        for (const bundled of bundledPlugins) {
          const row = listInstalledPlugins(deps.db).find(
            (candidate) =>
              candidate.sourceKind === "builtin" &&
              candidate.sourceBuiltinName === bundled.name,
          );
          if (row === undefined) continue;
          const loop = createPluginDevLoop({
            pluginId: row.id,
            targets: async () => {
              const manifest = await readPluginManifest(bundled.rootDir);
              const hasApp = manifest.appEntry !== undefined;
              const hasHost = manifest.hostEntry !== undefined;
              // A dropped entry can no longer rebuild, so its last build
              // problem would otherwise stick forever.
              if (!hasApp) setDevBuildProblem(row.id, "frontend", null);
              if (!hasHost) setDevBuildProblem(row.id, "host", null);
              return { hasApp, hasHost };
            },
            buildApp: async () => {
              try {
                const app = await buildPluginApp(
                  bundled.rootDir,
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
                notifyPluginsChanged();
              } catch (error) {
                setDevBuildProblem(
                  row.id,
                  "frontend",
                  error instanceof Error ? error.message : String(error),
                );
                notifyPluginsChanged();
                throw error;
              }
            },
            buildHost: async () => {
              try {
                await buildMutablePluginHost({
                  dataDir: deps.dataDir,
                  pluginId: row.id,
                  rootDir: bundled.rootDir,
                  bbVersion: deps.appVersion,
                  toolchain: await getPluginBuildToolchain(deps),
                });
                setDevBuildProblem(row.id, "host", null);
                notifyPluginsChanged();
              } catch (error) {
                setDevBuildProblem(
                  row.id,
                  "host",
                  error instanceof Error ? error.message : String(error),
                );
                notifyPluginsChanged();
                throw error;
              }
            },
            reloadPlugin: async () => {
              const problem = await withLifecycleLock(row.id, async () => {
                const current = getInstalledPlugin(deps.db, row.id);
                if (current === undefined) return null;
                await disposeOne(row.id);
                return loadOne(current);
              });
              await syncCliSkill();
              notifyPluginsChanged();
              if (problem !== null) throw new Error(problem);
            },
            log: (message) => pluginLog.info(row.id, message),
          });
          const watcher = watch(
            bundled.rootDir,
            { recursive: true },
            (_event, filename) => {
              dispatchPluginSourceWatchChange(loop.handleChange, filename);
            },
          );
          superviseBuiltinPluginSourceWatcher({
            watcher,
            onClose: () => loop.dispose(),
            onError: (error) =>
              pluginLog.warn(
                row.id,
                `source watcher failed; hot reload is off until the server restarts: ${error.message}`,
              ),
          });
          builtinSourceWatchers.push(watcher);
        }
      }
      await syncCliSkill();
      notifyPluginsChanged();
    },

    async stop() {
      for (const watcher of builtinSourceWatchers.splice(0)) watcher.close();
      await disposeAll();
      await syncCliSkill();
    },

    handleUncaughtException,
    listCodeOwners: listPluginCodeOwners,

    list,
    shellSummary,
    isOpenToEveryone,
    partProblem,
    listAudiences: () =>
      [...loaded]
        .map(([id, { manifest }]) => ({
          id,
          name: manifest.name ?? id,
          audience: isOpenToEveryone(id)
            ? ("everyone" as const)
            : ("owner" as const),
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    setAudience(id, audience) {
      if (!getInstalledPlugin(deps.db, id)) return false;
      chooseAudience(id, audience);
      notifyPluginsChanged();
      return true;
    },
    getDisplayName(id) {
      return (
        loaded.get(id)?.manifest.name ?? identities.get(id)?.manifest.name ?? id
      );
    },
    providerCatalog() {
      return listInstalledPlugins(deps.db).flatMap((row) =>
        pluginProviderCatalog(row).map((provider) => ({
          ...provider,
          pluginId: row.id,
        })),
      );
    },

    async install(source, selection) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const parsed = parsePluginSource(source);
        if (parsed.kind === "git") {
          return installGitSource(parsed, source, selection);
        }
        if (parsed.kind === "path") {
          return installPathSource(parsed.path, selection);
        }
        if (selection.kind !== "root") {
          throw new Error(
            `install refused: ${selection.kind === "entry" ? "--plugin" : "--subdirectory"} applies to git: and path: sources only`,
          );
        }
        if (parsed.kind === "builtin") return installBuiltinSource(parsed);
        refuseBuiltinShadow(derivePluginId(parsed.name));
        return installNpmSource(parsed, source);
      });
    },

    async installOfficialPlugin(name) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const bundled = bundledPlugins.find((plugin) => plugin.name === name);
        if (bundled === undefined) {
          throw new Error(`unknown official plugin "${name}"`);
        }
        return installBuiltinSource({ kind: "builtin", name });
      });
    },

    async installCatalogPlugin(entry) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const parsed = parsePluginSource(entry.source);
        const context: InstallContext = {
          provenance: {
            kind: "catalog",
            marketplace: entry.marketplace,
            entryId: entry.entryId,
          },
          expectedPluginId: entry.pluginId,
          ...(entry.npmRegistry === undefined
            ? {}
            : { npmRegistry: entry.npmRegistry }),
          ...(entry.expectedGitCommit === undefined
            ? {}
            : { expectedGitCommit: entry.expectedGitCommit }),
          ...(entry.expectedNpmVersion === undefined
            ? {}
            : { expectedNpmVersion: entry.expectedNpmVersion }),
          ...(entry.expectedNpmIntegrity === undefined
            ? {}
            : { expectedNpmIntegrity: entry.expectedNpmIntegrity }),
        };
        if (parsed.kind === "git") {
          return installGitSource(
            parsed,
            entry.source,
            entry.selection,
            context,
          );
        }
        if (parsed.kind === "npm") {
          if (entry.selection.kind !== "root") {
            throw new Error(
              `catalog entry "${entry.entryId}" selects a subdirectory of an npm package`,
            );
          }
          refuseBuiltinShadow(derivePluginId(parsed.name));
          return installNpmSource(parsed, entry.source, context);
        }
        throw new Error(
          `catalog entry "${entry.entryId}" has an unsupported source "${entry.source}"`,
        );
      });
    },

    resolveCatalogNpmSource: (args) =>
      managedPluginArtifacts.resolveNpmCandidateForPlan(args),

    installPath: (path) =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        installPathSource(path, ROOT_PLUGIN_SOURCE_SELECTION),
      ),

    preservePathPluginsInside: (directory) =>
      withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        preservePathPluginsInside(directory),
      ),

    ...pluginUpdates,

    async remove(id) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const row = getInstalledPlugin(deps.db, id);
        if (row === undefined) {
          await forgetLoadedPlugin(id);
          await syncCliSkill();
          notifyPluginsChanged();
          return false;
        }
        await removeInstalled(row);
        recordUserPluginRemoval(deps.db, id, Date.now());
        logger.info(
          `plugin ${id} removed from ${row.source}; its settings, secrets, stored files, and schedules were deleted`,
        );
        await syncCliSkill();
        notifyPluginsChanged();
        return true;
      });
    },

    pruneCache({ dryRun }) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, () =>
        prunePluginCache({
          db: deps.db,
          dataDir: deps.dataDir,
          dryRun,
          warn: (message) => logger.warn(message),
        }),
      );
    },

    async setEnabled(id, enabled) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const applyEnabled = async (
          pluginId: string,
          nextEnabled: boolean,
        ): Promise<{ problem: string | null } | null> => {
          const plugin = loaded.get(pluginId);
          if (!nextEnabled && plugin !== undefined) {
            setDisabledPluginProviderCatalog(
              deps.db,
              pluginId,
              plugin.handle
                .listProviderDeclarations()
                .map(({ id, displayName }) => ({ id, displayName })),
            );
          }
          if (!setInstalledPluginEnabled(deps.db, pluginId, nextEnabled)) {
            return null;
          }
          let problem: string | null = null;
          if (nextEnabled) {
            const row = getInstalledPlugin(deps.db, pluginId);
            if (row) {
              problem = await withLifecycleLock(pluginId, () => loadOne(row));
            }
          } else {
            await withLifecycleLock(pluginId, async () => {
              await disposeOne(pluginId);
              if ((hungServices.get(pluginId)?.size ?? 0) === 0) {
                setStatus(pluginId, "disabled");
              }
            });
            deps.onPluginUnregistered?.(pluginId);
          }
          return { problem };
        };

        const installed = getInstalledPlugin(deps.db, id);
        if (installed === undefined) return undefined;
        const refusal = enabled ? null : requiredPluginReason(installed);
        if (refusal !== null) {
          const plugin = list().find((p) => p.id === id);
          return plugin && { ok: false, error: refusal, plugin };
        }
        const applied = await applyEnabled(id, enabled);
        if (applied === null) return undefined;
        if (!enabled) forgetPluginRecommendation(deps.db, id);
        if (getPluginSourceInstall(deps.db, id) !== undefined) {
          recordUserPluginEnabledChoice(deps.db, id, enabled, Date.now());
        }
        await syncCliSkill();
        notifyPluginsChanged();
        const plugin = list().find((p) => p.id === id);
        if (plugin === undefined) return undefined;
        return applied.problem === null
          ? { ok: true, plugin }
          : {
              ok: false,
              error: `plugin "${id}" did not start: ${applied.problem}`,
              plugin,
            };
      });
    },

    getSafeMode() {
      return getPluginSafeMode(deps.db);
    },

    async setSafeMode(enabled) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        if (getPluginSafeMode(deps.db) === enabled) {
          return { enabled, problems: [] };
        }
        setPluginSafeMode(deps.db, enabled);
        const rows = listInstalledPlugins(deps.db)
          .filter((row) => row.enabled && !isSafeModeExemptRow(row))
          .sort((a, b) => a.id.localeCompare(b.id));
        if (enabled) {
          for (const row of rows) abortLoad(row.id, PLUGIN_SAFE_MODE_DETAIL);
        }
        const problems: string[] = [];
        for (const row of rows) {
          const problem = await withLifecycleLock(row.id, () => loadOne(row));
          if (problem !== null) {
            problems.push(`plugin "${row.id}" did not start: ${problem}`);
          }
          if (enabled) deps.onPluginUnregistered?.(row.id);
        }
        await syncCliSkill();
        notifyPluginsChanged();
        return { enabled, problems };
      });
    },

    async reload(id) {
      const rows = listInstalledPlugins(deps.db).filter(
        (row) => id === undefined || row.id === id,
      );
      const failures: string[] = [];
      await withServerBridgesHeld(async () => {
        for (const row of rows.sort((a, b) => a.id.localeCompare(b.id))) {
          const problem = await withLifecycleLock(row.id, () => loadOne(row));
          if (problem !== null) {
            failures.push(`plugin "${row.id}" reload failed: ${problem}`);
          } else if (isSuppressedBySafeMode(row)) {
            failures.push(
              `plugin "${row.id}" was not reloaded: plugin safe mode is on`,
            );
          }
        }
      });
      await syncCliSkill();
      notifyPluginsChanged();
      const plugins = list();
      return failures.length === 0
        ? { ok: true, plugins }
        : { ok: false, error: failures.join("; "), plugins };
    },

    async experimentsChanged() {
      const stale = [
        ...new Set([
          ...[...loaded]
            .filter(([, plugin]) =>
              [...plugin.handle.experimentsRead].some(
                ([key, value]) => experimentValue(deps.db, key) !== value,
              ),
            )
            .map(([id]) => id),
          ...outdatedExperiments(),
        ]),
      ].sort((a, b) => a.localeCompare(b));
      if (stale.length === 0) return;
      await withServerBridgesHeld(async () => {
        for (const id of stale) {
          const row = getInstalledPlugin(deps.db, id);
          if (row === undefined) continue;
          const problem = await withLifecycleLock(id, () => loadOne(row));
          if (problem !== null) {
            logger.warn(
              `plugin "${id}" reload after an experiment change failed: ${problem}`,
            );
          }
        }
      });
      await syncCliSkill();
      notifyPluginsChanged();
    },

    getApi(id) {
      return loaded.get(id)?.handle.api;
    },

    isPluginExpectedToRun(id) {
      if (loaded.has(id) || suspendedPluginIds.has(id)) return true;
      if (!loadPassActive) return false;
      const row = getInstalledPlugin(deps.db, id);
      return row !== undefined && getStatus(row).status === "starting";
    },

    listOpenPluginDatabases() {
      return [...loaded].flatMap(([pluginId, plugin]) =>
        plugin.handle.databaseHandles
          .filter((database) => database.open)
          .map((database) => ({ pluginId, database })),
      );
    },

    getAppAsset(id, kind) {
      if (!loaded.has(id)) return undefined;
      const assets = appBundles.get(id)?.assets;
      return assets ? pluginAppAsset(assets, kind) : undefined;
    },

    getAppAssetByHash(hash, kind) {
      for (const [id, snapshot] of appBundles) {
        if (!loaded.has(id) || snapshot.assets?.hash !== hash) continue;
        const asset = pluginAppAsset(snapshot.assets, kind);
        if (asset !== undefined) return asset;
      }
      return undefined;
    },

    getAppChunkByHash(hash, file) {
      for (const [id, snapshot] of appBundles) {
        if (!loaded.has(id) || snapshot.assets?.hash !== hash) continue;
        return pluginAppChunk(snapshot.assets, file);
      }
      return undefined;
    },

    getBrandingAsset(id, variant) {
      const set = brandingAssetSetFor(id);
      const asset =
        variant === "icon"
          ? set?.compactIcon
          : variant === "logo-dark"
            ? set?.logoDark
            : set?.logo;
      if (!asset) return undefined;
      return assetPayload(asset);
    },

    getIconAsset(id, name) {
      const asset = brandingAssetSetFor(id)?.icons.get(name);
      if (!asset) return undefined;
      return assetPayload(asset);
    },

    listHostArtifactGenerations() {
      return [...hostArtifacts.entries()]
        .filter(([id]) => loaded.has(id))
        .map(([pluginId, artifact]) => ({
          pluginId,
          generation: artifact.generation,
        }))
        .sort((a, b) => a.pluginId.localeCompare(b.pluginId));
    },

    handleHostWorkerExit(args) {
      const plugin = loaded.get(args.pluginId);
      const artifact = hostArtifacts.get(args.pluginId);
      if (
        plugin === undefined ||
        artifact === undefined ||
        artifact.generation !== args.generation
      ) {
        return;
      }
      pluginLog.warn(
        args.pluginId,
        `host worker on ${args.authenticatedHostId} stopped unexpectedly: ${args.reason}`,
      );
      for (const handler of [...plugin.handle.hostWorkerExitHandlers]) {
        void invokeWrapped(plugin, "host worker exit", async () =>
          handler({ hostId: args.authenticatedHostId }),
        );
      }
    },

    handleHostWorkerOutput(args) {
      const artifact = hostArtifacts.get(args.pluginId);
      if (
        !loaded.has(args.pluginId) ||
        artifact === undefined ||
        artifact.generation !== args.generation
      ) {
        return;
      }
      const message = `host ${args.authenticatedHostId} ${args.stream}: ${args.line}`;
      if (args.stream === "stderr") pluginLog.warn(args.pluginId, message);
      else pluginLog.info(args.pluginId, message);
    },

    handleHostSignal(args) {
      const plugin = loaded.get(args.pluginId);
      const artifact = hostArtifacts.get(args.pluginId);
      if (
        plugin === undefined ||
        artifact === undefined ||
        artifact.generation !== args.generation
      ) {
        return;
      }
      const subscriptions = plugin.handle.hostSignalHandlers.filter(
        (subscription) => subscription.signal === args.signal,
      );
      for (const subscription of subscriptions) {
        void invokeWrapped(plugin, `host signal ${args.signal}`, async () => {
          const result = await subscription.payloadSchema["~standard"].validate(
            args.payload,
          );
          if (result.issues !== undefined) {
            throw new Error(
              `host signal payload validation failed: ${result.issues
                .map((issue) => issue.message)
                .join("; ")}`,
            );
          }
          await subscription.handler({
            hostId: args.authenticatedHostId,
            payload: result.value,
          });
        });
      }
    },

    async getSettings(id) {
      const descriptors = settingDescriptors(id);
      if (!descriptors) return undefined;
      return buildPluginSettingsView({
        db: deps.db,
        dataDir: deps.dataDir,
        pluginId: id,
        descriptors,
      });
    },

    async updateSettings(id, values) {
      const plugin = loaded.get(id);
      const descriptors = settingDescriptors(id);
      if (!descriptors) return undefined;
      const storeArgs = {
        db: deps.db,
        dataDir: deps.dataDir,
        pluginId: id,
        descriptors,
      };
      const errors = validateSettingsUpdate(storeArgs.descriptors, values);
      if (errors.length > 0) {
        throw new PluginSettingsValidationError(errors.join("; "));
      }
      const prev = await readPluginSettingsValues(storeArgs);
      await writePluginSettingsUpdate({ ...storeArgs, values });
      let problem: string | null = null;
      const next = await readPluginSettingsValues(storeArgs);
      if (JSON.stringify(next) !== JSON.stringify(prev)) {
        for (const listener of plugin?.handle.settings.listeners ?? []) {
          try {
            listener(next, prev);
          } catch (error) {
            pluginLog.warn(
              id,
              `settings onChange listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        deps.onSettingsChanged?.(id);
        notifyPluginsChanged();
        const applyAgain = restartsFor(
          id,
          Object.keys(descriptors).filter((key) => next[key] !== prev[key]),
        );
        if (applyAgain || statuses.get(id)?.status === "needs-configuration") {
          const row = getInstalledPlugin(deps.db, id);
          if (row) {
            problem = await withLifecycleLock(id, async () => {
              if (!applyAgain) await disposeOne(id);
              return loadOne(row);
            });
            notifyPluginsChanged();
          }
        }
      }
      const view = await buildPluginSettingsView(storeArgs);
      return problem === null
        ? { ok: true, view }
        : {
            ok: false,
            error: `plugin "${id}" did not start: ${problem}`,
            view,
          };
    },

    getHttpRoute(id, method, path) {
      const normalizedMethod = method.toUpperCase();
      return wireLookup(id, (plugin) =>
        plugin.handle.httpRoutes.find(
          (route) => route.method === normalizedMethod && route.path === path,
        ),
      );
    },

    getWebSocketRoute(id, path) {
      return wireLookup(id, (plugin) =>
        plugin.handle.websocketRoutes.find((route) => route.path === path),
      );
    },

    discoverRpc(query) {
      return [...loaded.entries()]
        .flatMap(([pluginId, plugin]) => {
          if (query.pluginId !== undefined && query.pluginId !== pluginId)
            return [];
          return [...plugin.handle.rpcHandlers.values()].flatMap(
            ({ publication }) => {
              if (
                publication === null ||
                (query.method !== undefined &&
                  publication.method !== query.method)
              )
                return [];
              return [
                { pluginId, displayName: plugin.manifest.name, ...publication },
              ];
            },
          );
        })
        .sort(
          (a, b) =>
            a.pluginId.localeCompare(b.pluginId) ||
            a.method.localeCompare(b.method),
        );
    },

    getRpcHandler(id, method) {
      const service = wireSubject(method);
      if (service === null)
        return wireLookup(id, (plugin) =>
          plugin.handle.rpcHandlers.get(method),
        );
      const provider = serviceProvider(service);
      return wireLookup(
        provider ?? serviceOwner(service),
        (plugin) =>
          plugin.handle.rpcHandlers.get(method) ??
          (provider === undefined ? machineRelay(plugin, method) : undefined),
      );
    },

    listServices: describeServices,
    serviceRequest,

    useProvider,

    resolveRpcCaller,

    async invokeHttpRoute(owner, route, context) {
      // A webhook's sender is nobody that bb knows.
      const caller = route.auth === "local" ? getCallerIfAny(context) : null;
      const outcome = await invokeWrapped(
        owner,
        `http ${route.method} ${route.path}`,
        async () => {
          const response = await route.handler(context);
          return adoptHttpRouteResponse(response);
        },
        undefined,
        actingFor(caller),
      );
      if (outcome.ok) return outcome.value;
      return context.json(
        { ok: false, error: `plugin route failed: ${outcome.error}` },
        500,
      );
    },

    async invokeWebSocketRoute(owner, route, context, asker) {
      const outcome = await invokeWrapped(
        owner,
        `websocket ${route.path} connect`,
        () => {
          const handlers = route.handler(context);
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
          return handlers;
        },
        undefined,
        actingFor(asker),
      );
      return outcome.ok
        ? { ok: true, handlers: outcome.value }
        : { ok: false, error: outcome.error };
    },

    async invokeWebSocketEvent(owner, route, event, run, asker) {
      await invokeWrapped(
        owner,
        `websocket ${route.path} ${event}`,
        () => run(),
        undefined,
        actingFor(asker),
      );
    },

    async invokeRpcHandler(
      owner,
      method,
      handler,
      input,
      caller,
      user,
      signal,
      asker = null,
    ) {
      const outcome = await invokeWrapped(
        owner,
        `rpc ${method}`,
        async (invocationSignal) => {
          const parsedInput = await validateRpcValue(
            handler.inputSchema,
            input,
            "input",
            throwRpcBoundaryError,
          );
          try {
            requireMemberAccess(
              deps.db,
              asker,
              openness(owner.pluginId),
              { access: handler.access, what: `"${method}"` },
              parsedInput,
            );
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            const code = error.status === 404 ? "not_found" : "forbidden";
            const { message } = error;
            return { ok: false as const, error: { code, message } as const };
          }
          let result: unknown;
          try {
            result = await handler.handler(parsedInput, {
              experimental_caller: caller,
              experimental_user: user,
              experimental_signal: invocationSignal,
            });
          } catch (error) {
            const refusal =
              readPluginRpcRefusal(error) ??
              deniedToCaller(deps.db, actingFor(asker), error);
            if (refusal === null) throw error;
            return { ok: false as const, error: refusal };
          }
          const parsedOutput = await validateRpcValue(
            handler.outputSchema,
            result,
            "output",
            throwRpcBoundaryError,
          );
          const resultValue = normalizeRpcJsonResult(
            parsedOutput,
            throwRpcBoundaryError,
          );
          const { invalidated } = rpcResponseTags(
            handler.declarations,
            parsedInput,
            parsedOutput,
          );
          if (invalidated.length > 0)
            deps.hub.notifyPluginChanged(owner.pluginId, invalidated);
          return { ok: true as const, result: resultValue };
        },
        signal ?? undefined,
        actingFor(asker),
      );
      if (outcome.ok) return outcome.value;
      if (outcome.cause instanceof PluginRpcBoundaryError) {
        return { ok: false, error: outcome.cause.rpcError };
      }
      return {
        ok: false,
        error: { code: "handler_error", message: outcome.error },
      };
    },

    async httpToken(id, options) {
      if (!getInstalledPlugin(deps.db, id)) return undefined;
      const dir = pluginDirectory(deps.dataDir, id, "secrets");
      if (options?.rotate) {
        await deleteSecretFile(join(dir, HTTP_TOKEN_FILE));
      }
      return readOrCreateSecretFile({
        bytes: 32,
        dataDir: dir,
        encoding: "hex",
        fileName: HTTP_TOKEN_FILE,
      });
    },

    listCliContributions: cliContributions,

    async runCliCommand(id, argv, ctx, asker = null) {
      const fail = (code: string, message: string) =>
        pluginCliFailureResult({ code, message }, argv.includes("--json"));
      const plugin = loaded.get(id);
      if (!plugin) {
        const row = getInstalledPlugin(deps.db, id);
        if (!row) return fail("plugin_not_found", `unknown plugin "${id}"`);
        const { status, detail } = getStatus(row);
        return fail(
          "plugin_not_running",
          `plugin "${id}" is not running (status: ${status}${detail ? ` — ${detail}` : ""})`,
        );
      }
      const registration = plugin.handle.cli.registration;
      if (!registration) {
        return fail(
          "plugin_cli_not_registered",
          `plugin "${id}" registers no CLI command`,
        );
      }
      if (!mayUsePart(asker, openness(id), registration))
        return fail(
          "access_denied",
          closedMessage(asker, `bb ${registration.name}`),
        );
      const outcome = await invokeWrapped(
        plugin,
        `cli ${registration.name}`,
        async (signal) => {
          const result = await registration.run(argv, { ...ctx, signal });
          if (typeof result?.exitCode !== "number") {
            throw new Error(
              "cli run() must return { exitCode: number, stdout?, stderr? }",
            );
          }
          if (
            result.exitCode === 0 &&
            !argv.includes("--help") &&
            !argv.includes("-h")
          ) {
            capturePluginUse(deps, id);
          }
          return enforcePluginCliOutputLimit(
            {
              exitCode: result.exitCode,
              stdout: typeof result.stdout === "string" ? result.stdout : "",
              stderr: typeof result.stderr === "string" ? result.stderr : "",
            },
            argv.includes("--json"),
          );
        },
        ctx.signal,
        actingFor(asker),
      );
      if (outcome.ok) return outcome.value;
      return fail(
        "command_failed",
        `bb ${registration.name} failed: ${outcome.error}`,
      );
    },

    listSkillRootContributions(scope = "all") {
      return [...loaded.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([pluginId, plugin]) => {
          if (
            scope === "agent-configuration" &&
            plugin.handle.agentConfigurationProvider === null
          ) {
            return [];
          }
          return plugin.manifest.skillsRootPaths.map((rootPath) => ({
            pluginId,
            rootPath,
          }));
        });
    },

    listAgentTools() {
      return collectAgentTools().map(({ pluginId, record }) =>
        toToolContribution(pluginId, record),
      );
    },

    async resolveAgentConfiguration({ context, skillIdsByPlugin }) {
      const shared = sharedThreadAgent(context.thread.id);
      const allTools = collectAgentTools().filter(({ pluginId, record }) =>
        mayUsePart(shared, openness(pluginId), record),
      );
      const tools: PluginAgentToolContribution[] = [];
      const selectedSkillIdsByPlugin = new Map<string, ReadonlySet<string>>();
      const dynamicInstructions: Array<{ pluginId: string; text: string }> = [];
      const plugins = [...loaded.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([pluginId, plugin]) => ({
          pluginId,
          plugin,
          provider: plugin.handle.agentConfigurationProvider,
        }));
      const configuringPluginIds = plugins
        .filter(({ provider }) => provider !== null)
        .map(({ pluginId }) => pluginId);
      const sourcePlugins = plugins
        .flatMap(({ pluginId, plugin }) => {
          const source = plugin.handle.toolSource;
          return source === null ||
            !mayUsePart(shared, openness(pluginId), source)
            ? []
            : [{ pluginId, plugin, source }];
        })
        .sort((left, right) =>
          compareCodePoints(left.pluginId, right.pluginId),
        );
      const metadataByPluginId = readThreadPluginMetadata(context.thread.id, [
        ...new Set([
          ...configuringPluginIds,
          ...sourcePlugins.map(({ pluginId }) => pluginId),
        ]),
      ]);

      for (const { pluginId, plugin, provider } of plugins) {
        const pluginTools = allTools.filter(
          (entry) => entry.pluginId === pluginId,
        );
        if (provider === null) {
          tools.push(
            ...pluginTools.map(({ record }) =>
              toToolContribution(pluginId, record),
            ),
          );
          continue;
        }

        const knownSkillIds = new Set(skillIdsByPlugin.get(pluginId) ?? []);
        const knownToolIds = new Set(
          pluginTools.map(({ record }) => record.name),
        );
        const outcome = await invokeWrapped(plugin, "agent configure", () =>
          normalizePluginAgentConfiguration({
            knownSkillIds,
            knownToolIds,
            pluginId,
            value: provider({
              ...context,
              pluginMetadata: deepFreezePluginMetadata(
                metadataByPluginId.get(pluginId) ?? {},
              ),
            }),
          }),
        );
        if (!outcome.ok) {
          selectedSkillIdsByPlugin.set(pluginId, new Set());
          continue;
        }

        const selectedTools = new Set(outcome.value.toolIds);
        const parameterOverrides = outcome.value.toolParameterOverrides;
        tools.push(
          ...pluginTools
            .filter(({ record }) => selectedTools.has(record.name))
            .map(({ record }) =>
              toToolContribution(
                pluginId,
                record,
                parameterOverrides.get(record.name) ?? record.inputSchema,
              ),
            ),
        );
        selectedSkillIdsByPlugin.set(pluginId, new Set(outcome.value.skillIds));
        if (
          outcome.value.instructions !== null &&
          (shared === null || isOpenToEveryone(pluginId))
        ) {
          dynamicInstructions.push({
            pluginId,
            text: outcome.value.instructions,
          });
        }
      }

      const takenNames = new Set([
        ...RESERVED_AGENT_TOOL_NAMES,
        ...allTools.map(({ record }) => record.name),
      ]);
      const routes = new Map<
        string,
        { pluginId: string; record: PluginAgentToolRecord }
      >();
      const toolNamespaces = new Map<string, DynamicToolNamespace>();
      const sourceTools: PluginAgentToolContribution[] = [];
      for (const { pluginId, plugin, source } of sourcePlugins) {
        const outcome = await invokeWrapped(plugin, "agent tool source", () =>
          normalizePluginSourceTools(
            source.list({
              ...context,
              pluginMetadata: deepFreezePluginMetadata(
                metadataByPluginId.get(pluginId) ?? {},
              ),
            }),
          ),
        );
        if (!outcome.ok) continue;
        const problems = [...outcome.value.problems];
        const ownNamespaces = new Map<string, DynamicToolNamespace>();
        for (const namespace of outcome.value.namespaces) {
          if (toolNamespaces.has(namespace.name)) {
            problems.push(
              `tool source namespace "${namespace.name}" is left out with its tools: another plugin's source has that namespace`,
            );
            continue;
          }
          toolNamespaces.set(namespace.name, namespace);
          ownNamespaces.set(namespace.name, namespace);
        }
        for (const tool of outcome.value.tools) {
          const namespace =
            tool.namespace === null ? null : ownNamespaces.get(tool.namespace);
          if (namespace === undefined) continue;
          if (takenNames.has(tool.name)) {
            problems.push(
              `tool source tool "${tool.name}" is left out: another tool has that name`,
            );
            continue;
          }
          takenNames.add(tool.name);
          const record = sourceToolRecord(source, tool);
          routes.set(tool.name, { pluginId, record });
          const contribution = toToolContribution(pluginId, record);
          sourceTools.push({
            ...contribution,
            tool: {
              ...contribution.tool,
              ...(namespace === null ? {} : { namespace }),
              mcpFallback: { plugin: pluginId },
            },
          });
        }
        if (problems.length > 0) {
          logger.warn(
            { pluginId, threadId: context.thread.id, problems },
            "Plugin tool source listed tools bb left out",
          );
        }
      }
      setSourceRoutes(context.thread.id, routes);
      tools.push(
        ...sourceTools.sort(
          (left, right) =>
            compareCodePoints(
              left.tool.namespace?.name ?? "",
              right.tool.namespace?.name ?? "",
            ) || compareCodePoints(left.tool.name, right.tool.name),
        ),
      );

      return {
        tools,
        toolNamespaces: [...toolNamespaces.values()].sort((left, right) =>
          compareCodePoints(left.name, right.name),
        ),
        selectedSkillIdsByPlugin,
        dynamicInstructions,
      };
    },

    async resolveAgentMcpServers({ context }) {
      const shared = sharedThreadAgent(context.thread.id);
      const contributors = [...loaded.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([pluginId, plugin]) => {
          const provider = plugin.handle.mcpServersProvider;
          return provider === null ||
            (shared !== null && !isOpenToEveryone(pluginId))
            ? []
            : [{ pluginId, plugin, provider }];
        });
      if (contributors.length === 0) return [];
      const metadataByPluginId = readThreadPluginMetadata(
        context.thread.id,
        contributors.map(({ pluginId }) => pluginId),
      );
      const servers: PluginResolvedMcpServer[] = [];
      const ownerByName = new Map<string, string>();
      for (const { pluginId, plugin, provider } of contributors) {
        const outcome = await invokeWrapped(plugin, "agent MCP servers", () =>
          normalizePluginMcpServers({
            pluginId,
            routePaths: new Set(
              plugin.handle.httpRoutes.map((route) => route.path),
            ),
            value: provider({
              ...context,
              pluginMetadata: deepFreezePluginMetadata(
                metadataByPluginId.get(pluginId) ?? {},
              ),
            }),
          }),
        );
        if (!outcome.ok) continue;
        for (const server of outcome.value) {
          const earlierPluginId = ownerByName.get(server.name);
          if (earlierPluginId !== undefined) {
            logger.error(
              {
                threadId: context.thread.id,
                name: server.name,
                winnerPluginId: earlierPluginId,
                loserPluginId: pluginId,
              },
              "Plugin MCP server name conflict; later contribution dropped",
            );
            continue;
          }
          ownerByName.set(server.name, pluginId);
          servers.push({ ...server, source: { plugin: pluginId } });
        }
      }
      return servers;
    },

    async resolveProviderEnv({ providerId, context }) {
      const entries: PluginResolvedProviderEnv["entries"] = [];
      const ownerByName = new Map<string, string>();
      const timeoutMs =
        context.threadId === null
          ? providerEnvResolveTimeoutMs
          : threadProviderEnvResolveTimeoutMs;
      const skipOrRefuse = (pluginId: string) => {
        if (context.threadId === null) return;
        throw new ApiError(
          503,
          "provider_environment_unavailable",
          `Plugin "${pluginId}" did not supply the environment for ${providerId}, so bb did not start the turn. Try again. If it keeps failing, check or disable the plugin.`,
          true,
        );
      };
      const knownPluginIds =
        providerEnvPluginIds.get(providerId) ?? new Set<string>();
      providerEnvPluginIds.set(providerId, knownPluginIds);
      for (const [pluginId, plugin] of loaded) {
        const resolve = plugin.handle.providerEnvResolvers.get(providerId);
        if (resolve === undefined) {
          knownPluginIds.delete(pluginId);
          continue;
        }
        knownPluginIds.add(pluginId);
        const outcome = await invokeWrapped(
          plugin,
          `provider environment for ${providerId}`,
          async () =>
            raceTimeout(
              Promise.resolve(resolve(context)).then((value) =>
                validatePluginProviderEnvEntries(value),
              ),
              timeoutMs,
              `timed out after ${timeoutMs}ms`,
            ),
        );
        if (!outcome.ok) {
          skipOrRefuse(pluginId);
          continue;
        }
        for (const entry of outcome.value) {
          const earlierPluginId = ownerByName.get(entry.name);
          if (earlierPluginId !== undefined) {
            logger.error(
              {
                providerId,
                name: entry.name,
                winnerPluginId: earlierPluginId,
                loserPluginId: pluginId,
              },
              "Plugin provider environment conflict; later contribution dropped",
            );
            continue;
          }
          ownerByName.set(entry.name, pluginId);
          entries.push({
            name: entry.name,
            value: entry.value,
            source: { plugin: pluginId },
            reason: entry.reason,
            recordValue: entry.recordValue ?? false,
          });
        }
      }
      for (const pluginId of knownPluginIds) {
        if (loaded.has(pluginId)) continue;
        const row = getInstalledPlugin(deps.db, pluginId);
        if (
          row?.enabled &&
          (suspendedPluginIds.has(pluginId) ||
            getStatus(row).status !== "disabled")
        ) {
          skipOrRefuse(pluginId);
        } else {
          knownPluginIds.delete(pluginId);
        }
      }
      return { entries };
    },

    async resolveProviderEnvHealth({ providerId, context }) {
      for (const plugin of loaded.values()) {
        if (!plugin.handle.providerEnvResolvers.has(providerId)) continue;
        const resolve =
          plugin.handle.providerEnvHealthResolvers.get(providerId);
        if (resolve === undefined) continue;
        const outcome = await invokeWrapped(
          plugin,
          `provider environment health for ${providerId}`,
          async () => {
            const value = await raceTimeout(
              Promise.resolve(resolve(context)),
              providerEnvResolveTimeoutMs,
              `timed out after ${providerEnvResolveTimeoutMs}ms`,
            );
            if (value === null) return null;
            if (value.label.trim().length === 0) {
              throw new Error("label must not be empty");
            }
            if (value.statusMessage.trim().length === 0) {
              throw new Error("statusMessage must not be empty");
            }
            return value;
          },
        );
        if (outcome.ok && outcome.value !== null) return outcome.value;
      }
      return null;
    },

    listInstructionContributions() {
      const out: PluginInstructionContribution[] = [];
      for (const [id, plugin] of [...loaded.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const provider = plugin.handle.instructionProvider;
        if (provider === null) continue;
        out.push({
          pluginId: id,
          provider: (ctx) => {
            try {
              const readers = instructionReaders(deps.db, ctx);
              // Whoever can write to an agent can ask what it was told.
              if (readers !== undefined && !isOpenToEveryone(id)) return null;
              return provider(
                readers === undefined
                  ? ctx
                  : { ...ctx, experimental_readers: readers },
              );
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error);
              pluginLog.warn(
                id,
                `contributeInstructions provider failed for thread ${ctx.threadId}; contributing nothing: ${message}`,
                error,
              );
              return null;
            }
          },
        });
      }
      return out;
    },

    findAgentTool(name, threadId) {
      return (
        collectAgentTools().find((entry) => entry.record.name === name) ??
        (threadId === undefined
          ? undefined
          : sourceRoutesByThread.get(threadId)?.get(name))
      );
    },

    async invokeAgentTool({ pluginId, record, input, ctx }) {
      const owner = loaded.get(pluginId);
      const current =
        owner !== undefined &&
        (owner.handle.agentTools.includes(record) ||
          (owner.handle.toolSource !== null &&
            sourceRecords.get(record) === owner.handle.toolSource));
      if (owner === undefined || !current) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: `Tool "${record.name}" failed: plugin "${pluginId}" was reloaded or disabled`,
            },
          ],
        };
      }
      const parsed = record.parse(input);
      if (!parsed.ok) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: `Invalid arguments for tool "${record.name}": ${parsed.error}`,
            },
          ],
        };
      }
      const shared = sharedThreadAgent(ctx.threadId);
      if (!mayUsePart(shared, openness(pluginId), record)) {
        return {
          success: false,
          contentItems: [
            {
              type: "inputText",
              text: closedMessage(shared, `Tool "${record.name}"`),
            },
          ],
        };
      }
      const outcome = await invokeWrapped(
        owner,
        `tool ${record.name}`,
        async () => {
          const result = normalizeAgentToolResult(
            record.name,
            await record.execute(parsed.value, ctx),
          );
          if (result.success) capturePluginUse(deps, pluginId);
          return result;
        },
        undefined,
        { kind: "agent", threadId: ctx.threadId },
      );
      if (outcome.ok) return outcome.value;
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: `Tool "${record.name}" failed: ${outcome.error}`,
          },
        ],
      };
    },

    listMentionProviderContributions(asker = null) {
      const contributions: PluginMentionProviderContribution[] = [];
      for (const [id, plugin] of [...loaded.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        for (const record of plugin.handle.mentionProviders) {
          if (!mayUsePart(asker, openness(id), record)) continue;
          contributions.push({
            pluginId: id,
            id: record.id,
            label: record.label,
            triggers: record.triggers,
          });
        }
      }
      return contributions;
    },

    async *searchMentions(args) {
      const asker = args.asker ?? null;
      const entries = [...loaded.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      );
      const pending = new Map<number, Promise<PendingMentionSearch>>();
      for (const [id, plugin] of entries) {
        for (const record of [...plugin.handle.mentionProviders]) {
          if (
            !record.triggers.includes(args.trigger) ||
            !mayUsePart(asker, openness(id), record)
          )
            continue;
          const index = pending.size;
          pending.set(
            index,
            (async () => {
              const outcome = await invokeWrapped(
                plugin,
                `mention search ${record.id}`,
                async (signal) => {
                  const result = await mentionSearches.search(
                    mentionSlot(record, asker),
                    (searchSignal) =>
                      record.search({
                        trigger: args.trigger,
                        query: args.query,
                        projectId: args.projectId,
                        threadId: args.threadId,
                        experimental_signal: searchSignal,
                      }),
                    signal,
                  );
                  return result === null
                    ? []
                    : normalizeMentionSearchItems(record.id, result);
                },
                args.signal,
                actingFor(asker),
              );
              return {
                index,
                group: {
                  pluginId: id,
                  providerId: record.id,
                  label: record.label,
                  items: outcome.ok ? outcome.value : [],
                },
              };
            })(),
          );
        }
      }
      while (pending.size > 0) {
        const settled = await Promise.race(pending.values());
        pending.delete(settled.index);
        yield settled.group;
      }
    },

    async resolveMention({ pluginId, itemId, sender }) {
      const separatorIndex = itemId.indexOf(":");
      const providerId =
        separatorIndex > 0 ? itemId.slice(0, separatorIndex) : "";
      const providerItemId =
        separatorIndex > 0 ? itemId.slice(separatorIndex + 1) : "";
      if (providerId.length === 0 || providerItemId.length === 0) {
        return {
          ok: false,
          error: `malformed plugin mention item id ${JSON.stringify(itemId)}`,
        };
      }
      const lookup = wireLookup(pluginId, (plugin) =>
        plugin.handle.mentionProviders.find(
          (record) => record.id === providerId,
        ),
      );
      if (lookup.outcome === "unknown-plugin") {
        return { ok: false, error: `unknown plugin "${pluginId}"` };
      }
      if (lookup.outcome === "not-running") {
        const detail = lookup.detail ? ` — ${lookup.detail}` : "";
        return {
          ok: false,
          error: `plugin "${pluginId}" is not running (status: ${lookup.status}${detail})`,
        };
      }
      if (lookup.outcome === "not-found") {
        return {
          ok: false,
          error: `plugin "${pluginId}" has no mention provider "${providerId}"`,
        };
      }
      const provider = lookup.value;
      const asker =
        sender === null
          ? null
          : callerOf(deps.db, principalOf(deps.db, sender));
      if (!mayUsePart(asker, openness(pluginId), provider))
        return {
          ok: false,
          error: closedMessage(asker, `plugin "${pluginId}"`),
        };
      const outcome = await invokeWrapped(
        lookup.owner,
        `mention resolve ${providerId}`,
        async () => {
          const resolvePromise = (async () =>
            provider.resolve(providerItemId))();
          resolvePromise.catch(() => {});
          const result: unknown = await raceTimeout(
            resolvePromise,
            mentionResolveTimeoutMs,
            `timed out after ${mentionResolveTimeoutMs}ms`,
          );
          const record = result as {
            context?: unknown;
            experimental_images?: unknown;
          } | null;
          const context = record?.context;
          if (typeof context !== "string" || context.trim().length === 0) {
            throw new Error(
              `mention provider "${providerId}" resolve() must return { context: string }`,
            );
          }
          const rawImages = record?.experimental_images ?? [];
          if (!Array.isArray(rawImages) || rawImages.length > 50) {
            throw new Error(
              `mention provider "${providerId}" resolve() experimental_images must be an array with at most 50 items`,
            );
          }
          const images = rawImages.map((image, index) => {
            if (typeof image !== "object" || image === null) {
              throw new Error(
                `mention provider "${providerId}" resolve() experimental_images[${index}] must be an object`,
              );
            }
            const candidate = image as Record<string, unknown>;
            const type = candidate.type;
            const key = type === "image" ? "url" : "path";
            if (
              (type !== "image" && type !== "localImage") ||
              typeof candidate[key] !== "string" ||
              candidate[key].trim().length === 0 ||
              (candidate.context !== undefined &&
                typeof candidate.context !== "string")
            ) {
              throw new Error(
                `mention provider "${providerId}" resolve() experimental_images[${index}] is invalid`,
              );
            }
            return type === "image"
              ? {
                  type: "image" as const,
                  url: candidate.url as string,
                  ...(candidate.context === undefined
                    ? {}
                    : { context: candidate.context as string }),
                }
              : {
                  type: "localImage" as const,
                  path: candidate.path as string,
                  ...(candidate.context === undefined
                    ? {}
                    : { context: candidate.context as string }),
                };
          });
          return { context, images };
        },
        undefined,
        sender,
      );
      if (outcome.ok) return { ok: true, ...outcome.value };
      return { ok: false, error: outcome.error };
    },

    async readLogTail(id, tail) {
      if (!getInstalledPlugin(deps.db, id)) return undefined;
      return readPluginLogTail(deps.dataDir, id, tail);
    },

    setSchedulesPaused(paused) {
      schedulesPaused = paused;
    },

    async suspendPlugins(args) {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const suspended: string[] = [];
        const rows = listInstalledPlugins(deps.db).sort((left, right) =>
          left.id.localeCompare(right.id),
        );
        for (const row of rows) {
          if (!loaded.has(row.id) || args.keep(row)) continue;
          await withLifecycleLock(row.id, async () => {
            await disposeOne(row.id);
            setStatus(
              row.id,
              "disabled",
              "Paused while the server moves to another machine",
            );
          });
          suspendedPluginIds.add(row.id);
          suspended.push(row.id);
        }
        if (suspended.length > 0) {
          await syncCliSkill();
          notifyPluginsChanged();
        }
        return suspended;
      });
    },

    async resumeSuspendedPlugins() {
      return withPluginOperationLock(REGISTRATION_MUTATION_KEY, async () => {
        const ids = [...suspendedPluginIds].sort();
        suspendedPluginIds.clear();
        const resumed: string[] = [];
        for (const id of ids) {
          const row = getInstalledPlugin(deps.db, id);
          if (row === undefined) continue;
          const problem = await withLifecycleLock(id, () => loadOne(row));
          if (problem !== null) {
            pluginLog.warn(
              id,
              `did not resume after a server move: ${problem}`,
            );
          }
          resumed.push(id);
        }
        if (ids.length > 0) {
          await syncCliSkill();
          notifyPluginsChanged();
        }
        return resumed;
      });
    },

    dueScheduleSweep(now) {
      return defineItemSweep({
        name: "plugin-schedule",
        concurrency: 1,
        list: ({ excludedKeys }) =>
          schedulesPaused
            ? []
            : listDuePluginSchedules(deps.db, {
                excludedKeys: new Set([...excludedKeys, ...runningSchedules]),
                limit: SCHEDULE_SWEEP_BATCH_SIZE,
                now,
                pluginIds: [...loaded.keys()],
              }),
        key: (row) => pluginScheduleKey(row),
        process: (row) => {
          const owner = loaded.get(row.pluginId);
          const schedule = owner?.handle.schedules.find(
            (record) => record.name === row.name,
          );
          if (owner === undefined || schedule === undefined) return;
          const key = pluginScheduleKey(row);
          if (runningSchedules.has(key)) return;
          const claimed = claimPluginScheduledRun(deps.db, {
            pluginId: row.pluginId,
            name: row.name,
            expectedNextRunAt: row.nextRunAt,
            newNextRunAt: nextCronRunAt(schedule.cron, now),
            now,
          });
          if (!claimed) return;
          runningSchedules.add(key);
          void invokeWrapped(owner, `schedule ${row.name}`, () => schedule.fn())
            .then((outcome) => {
              recordPluginScheduleResult(deps.db, {
                pluginId: row.pluginId,
                name: row.name,
                status: outcome.ok ? "ok" : "error",
                error: outcome.ok ? null : outcome.error,
                now: Date.now(),
              });
            })
            .catch((error: unknown) => {
              deps.logger.error(
                { err: error, pluginId: row.pluginId, schedule: row.name },
                "Plugin schedule result could not be recorded",
              );
            })
            .finally(() => {
              runningSchedules.delete(key);
            });
        },
      });
    },
  };
}
