import * as voiceInputTextarea from "@bb/shared-ui/voice-input-textarea";
import * as react from "react";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsxRuntime from "react/jsx-runtime";
import * as jsxDevRuntime from "react/jsx-dev-runtime";
import * as radixAlertDialog from "@radix-ui/react-alert-dialog";
import * as radixContextMenu from "@radix-ui/react-context-menu";
import * as radixDialog from "@radix-ui/react-dialog";
import * as radixDropdownMenu from "@radix-ui/react-dropdown-menu";
import * as radixHoverCard from "@radix-ui/react-hover-card";
import * as radixMenubar from "@radix-ui/react-menubar";
import * as radixNavigationMenu from "@radix-ui/react-navigation-menu";
import * as radixPopover from "@radix-ui/react-popover";
import * as radixSelect from "@radix-ui/react-select";
import * as radixTooltip from "@radix-ui/react-tooltip";
import * as sonner from "sonner";
import * as vaul from "vaul";
import * as clsx from "clsx";
import * as tailwindMerge from "tailwind-merge";
import * as classVarianceAuthority from "class-variance-authority";
import * as sharedUiIcon from "@bb/shared-ui/icon";
import { createDebouncedCallbackScheduler } from "@bb/domain";
import { isCancelledError, type QueryClient } from "@tanstack/react-query";
import { markPluginShellSummaryStale } from "@/hooks/cache-owners/plugin-cache-owner";
import { pluginShellSummaryQueryOptions } from "@/hooks/queries/plugin-shell-summary-queries";
import { isPluginAccessDenied } from "@/lib/plugin-shell-access";
import { toast as pluginToast } from "@/lib/plugin-sonner";
import { isOfficialPlugin } from "@/lib/official-plugins";
import {
  focusedPluginActions,
  useBindPluginActionContext,
} from "./plugin-action-context-provider";
import { useAppNavigationHost } from "./app-navigation-host";
import {
  appRealtime,
  appActions,
  scopeAppActions,
  createClientRegistry,
  parseGraphAppEntry,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { appQueryClient } from "./app-query-client";
import { wsManager } from "./ws";
import { createAppWorkspace, createAppResources } from "./app-resources";
import { getPluginBoundSdk } from "./plugin-bound-sdk";
import { sdk } from "./sdk";
import { createAppThreads } from "./app-threads";
import {
  setServerPluginsStarting,
  setPluginFrontendReconcilePending,
  setPluginFrontendLoadFailed,
} from "./plugin-frontend-boot-state";
import type {
  PluginContentScriptDisposer,
  PluginContentScriptRegistration,
  PluginSdkApp,
} from "@get-bb/plugin-sdk";
import { normalizePluginThreadRowStatus } from "@get-bb/plugin-sdk/internal/composer-customization-validation";
import { usePluginId } from "@/components/plugin/plugin-context";
import { createAppOutlet } from "@/components/plugin/AppOutlet";
import { sharePart } from "@/components/plugin/shared-part";
import { resetCrashedPluginSlots } from "@/components/plugin/PluginSlotMount";
import { runWithPluginDomIsolationAsync } from "./foreign-dom-mutation-guard";
import {
  applyPluginCss,
  prefetchPluginCss,
  retainPluginCss,
} from "./plugin-css";
import { frontendPriorityPluginIds } from "./plugin-surface-providers";
import {
  hasPluginDependencies,
  optionalUiProviders,
  uiEntryState,
  uiProvider,
  uiServiceState,
  usedUiProviders,
  type ServerService,
  type UiEntry,
  type UiEntryState,
  type UiServiceFacts,
} from "./plugin-ui-services";
import {
  publishUiServiceChoices,
  readUiServicePicks,
  subscribeUiServicePicks,
} from "./plugin-ui-service-choices";
import { prefetchPluginModule } from "./plugin-module-preload";
import {
  collectPluginAppRegistrations,
  isPluginAppDefinition,
} from "./plugin-app-definition";
import { setPluginAssetIcons } from "@bb/shared-ui/icon-registry";
import { setPluginLogoUrls, type PluginLogoUrls } from "./plugin-logos";
import {
  pluginRuntimeGroupsFor,
  warmPluginRuntimeGroups,
} from "./plugin-runtime-groups";
import { queueSplitPreload } from "./split-prefetch";
import { loadLazyComponents, ORDERED_REVEAL_BOUND_MS } from "./lazy-parts";
import { startRestoredCoreContributionParts } from "./core-contribution-parts";
import {
  holdsPage,
  namesPlugin,
  restoredLazyParts,
  restoredPartComponents,
  type RestoredLazyPart,
} from "./restored-lazy-parts";
import { readStoredPanelTabs } from "./fixed-panel-tabs-state";
import { preloadPluginSdkMembers } from "@/components/plugin/lazy-sdk-components";
import { whenScreenPainted } from "./screen-paint";
import {
  pluginSdkAppImplementation,
  retiredPluginSdkAppMembers,
} from "./plugin-sdk-app-impl";
import {
  getPluginAppContext,
  beginPluginSlotBatch,
  flushPluginSlotChanges,
  removePluginSlotRegistrations,
  setBuiltinPluginIds,
  setOfficialMarketplacePluginIds,
  setLoadingPluginFrontends,
  setPluginSlotRegistrations,
  settleLoadingPluginFrontend,
  type PluginRegistrationSet,
} from "./plugin-slots";
import {
  clearPluginThreadRowStatuses,
  clearPluginThreadRowStatusesByOwner,
  setPluginThreadRowStatus,
} from "./plugin-thread-row-status";

interface PluginFrontendBundle {
  jsUrl: string;
  cssUrl: string | null;
  jsBytes: number;
  hash: string;
  sdkMajor: number;
  sdkVersion: string;
  compatible: boolean;
  runtimeSlots: string[];
  staticChunkUrls: string[];
  lazyChunkUrls: string[];
  lazyRuntimeSlots: string[];
}

export interface PluginFrontendCandidate {
  pluginId: string;
  bundle: PluginFrontendBundle;
  published?: boolean;
}

export interface PluginFrontendCandidates {
  candidates: PluginFrontendCandidate[];
  startingPluginIds: string[];
  serverServices?: ReadonlyMap<string, ServerService> | null;
}

interface LoadedPluginFrontend {
  pluginId: string;
  status: "loaded";
  module: Record<string, unknown>;
}

type PluginFrontendRecord =
  | LoadedPluginFrontend
  | { pluginId: string; status: "waiting"; detail: string }
  | { pluginId: string; status: "failed"; error: string }
  | {
      pluginId: string;
      status: "needs-update";
      sdkMajor: number;
      sdkVersion: string;
    };

interface PluginFrontendFailure {
  phase: "load" | "setup" | "mount" | "dispose";
  message: string;
  scriptId: string | null;
}

interface PluginFrontendActiveGenerationDiagnostic {
  generation: number;
  hash: string;
  contentScriptIds: readonly string[];
}

export type PluginFrontendDiagnostic =
  | {
      pluginId: string;
      status: "active";
      active: PluginFrontendActiveGenerationDiagnostic;
      lastFailure: PluginFrontendFailure | null;
    }
  | {
      pluginId: string;
      status: "failed";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      lastFailure: PluginFrontendFailure;
    }
  | {
      pluginId: string;
      status: "waiting";
      active: null;
      detail: string;
      lastFailure: null;
    }
  | {
      pluginId: string;
      status: "needs-update";
      active: PluginFrontendActiveGenerationDiagnostic | null;
      sdkMajor: number;
      sdkVersion: string;
      lastFailure: null;
    };

interface PluginFrontendLoaderDeps {
  importModule: (url: string) => Promise<unknown>;
  prefetchModule: (url: string) => void;
  warn: (message: string) => void;
}

export async function loadPluginFrontend(
  { pluginId, bundle }: PluginFrontendCandidate,
  deps: PluginFrontendLoaderDeps,
): Promise<Exclude<PluginFrontendRecord, { status: "waiting" }>> {
  if (!bundle.compatible) {
    deps.warn(
      `[plugin:${pluginId}] frontend bundle was built against plugin SDK ${bundle.sdkVersion} (incompatible major) — skipping until the plugin is updated`,
    );
    return {
      pluginId,
      status: "needs-update",
      sdkMajor: bundle.sdkMajor,
      sdkVersion: bundle.sdkVersion,
    };
  }
  try {
    for (const url of bundle.staticChunkUrls) deps.prefetchModule(url);
    const runtimeGroups = pluginRuntimeGroupsFor(bundle.runtimeSlots);
    if (runtimeGroups.length > 0) {
      const slotsProvided = Promise.all(
        runtimeGroups.map(async (group) => {
          const slots = await group.load();
          Object.assign(installPluginRuntime(), slots);
        }),
      );
      deps.prefetchModule(bundle.jsUrl);
      await slotsProvided;
    }
    const mod = await deps.importModule(bundle.jsUrl);
    if (typeof mod !== "object" || mod === null) {
      throw new Error("bundle did not evaluate to a module namespace");
    }
    if (bundle.lazyChunkUrls.length > 0 || bundle.lazyRuntimeSlots.length > 0) {
      queueSplitPreload(async () => {
        for (const url of bundle.lazyChunkUrls) deps.prefetchModule(url);
        warmPluginRuntimeGroups(bundle.lazyRuntimeSlots);
      });
    }
    return {
      pluginId,
      status: "loaded",
      module: mod as Record<string, unknown>,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.warn(
      `[plugin:${pluginId}] frontend bundle failed to load: ${message}`,
    );
    return { pluginId, status: "failed", error: message };
  }
}

export interface BbPluginRuntime {
  useAppContext(): object | undefined;
  react: unknown;
  reactDom: unknown;
  reactDomClient: unknown;
  jsxRuntime: unknown;
  jsxDevRuntime: unknown;
  pluginSdkApp: PluginSdkApp & typeof retiredPluginSdkAppMembers;
  radixAlertDialog: unknown;
  radixContextMenu: unknown;
  radixDialog: unknown;
  radixDropdownMenu: unknown;
  radixHoverCard: unknown;
  radixMenubar: unknown;
  radixNavigationMenu: unknown;
  radixPopover: unknown;
  radixSelect: unknown;
  radixTooltip: unknown;
  sonner: unknown;
  vaul: unknown;
  pierreDiffs?: unknown;
  pierreDiffsReact?: unknown;
  zod?: unknown;
  clsx: unknown;
  tailwindMerge: unknown;
  classVarianceAuthority: unknown;
  sharedUiIcon: unknown;
  voiceInputTextarea: typeof voiceInputTextarea;
  loadRuntimeSlot: (slot: string) => Promise<void>;
}

type RuntimeHost = typeof globalThis & { __bbPluginRuntime?: BbPluginRuntime };

export function installPluginRuntime(): BbPluginRuntime {
  const host = globalThis as RuntimeHost;
  host.__bbPluginRuntime ??= {
    react,
    reactDom,
    reactDomClient,
    jsxRuntime,
    jsxDevRuntime,
    useAppContext() {
      const id = usePluginId();
      const root = getPluginAppContext(id);
      const bind = useBindPluginActionContext();
      const host = useAppNavigationHost();
      return react.useMemo(
        () => scopeAppActions(root, () => bind(id, () => host)),
        [root, id, bind, host],
      );
    },
    pluginSdkApp: {
      ...pluginSdkAppImplementation,
      ...retiredPluginSdkAppMembers,
    },
    radixAlertDialog,
    radixContextMenu,
    radixDialog,
    radixDropdownMenu,
    radixHoverCard,
    radixMenubar,
    radixNavigationMenu,
    radixPopover,
    radixSelect,
    radixTooltip,
    sonner: { ...sonner, toast: pluginToast },
    vaul,
    clsx,
    tailwindMerge,
    classVarianceAuthority,
    sharedUiIcon,
    voiceInputTextarea,
    loadRuntimeSlot: async (slot) => {
      for (const group of pluginRuntimeGroupsFor([slot])) {
        Object.assign(installPluginRuntime(), await group.load());
      }
    },
  };
  return host.__bbPluginRuntime;
}

type PluginListFreshness = "await-refresh" | "reuse-cached";

async function fetchShellPluginSummary(
  queryClient: QueryClient,
  freshness: PluginListFreshness,
) {
  const options = pluginShellSummaryQueryOptions();
  for (;;) {
    try {
      return freshness === "reuse-cached"
        ? await queryClient.ensureQueryData(options)
        : await queryClient.fetchQuery(options);
    } catch (error) {
      if (!isCancelledError(error)) throw error;
    }
  }
}

export async function fetchFrontendCandidates(
  queryClient: QueryClient,
  freshness: PluginListFreshness,
): Promise<PluginFrontendCandidates> {
  let plugins;
  try {
    plugins = await fetchShellPluginSummary(queryClient, freshness);
  } catch (error) {
    setServerPluginsStarting(false);
    if (isPluginAccessDenied(error)) {
      return { candidates: [], startingPluginIds: [] };
    }
    throw error;
  }
  const startingPluginIds = plugins.flatMap((plugin) =>
    plugin.enabled && plugin.status === "starting" ? [plugin.id] : [],
  );
  setServerPluginsStarting(startingPluginIds.length > 0);
  const serverServices = plugins.every(({ provides }) => provides !== undefined)
    ? new Map(
        plugins.flatMap(({ id: plugin, provides = [] }) =>
          provides.map(({ id, version }) => [id, { version, plugin }] as const),
        ),
      )
    : null;
  const candidates: PluginFrontendCandidate[] = [];
  const logoUrls = new Map<string, PluginLogoUrls>();
  const assetIcons = new Map<string, string>();
  for (const plugin of plugins) {
    for (const [name, url] of Object.entries(plugin.icons)) {
      assetIcons.set(`${plugin.id}/${name}`, url);
    }
    logoUrls.set(plugin.id, {
      displayName: plugin.name,
      icon: plugin.icon,
      compactIconUrl: plugin.iconUrl,
      logoUrl: plugin.logoUrl,
      logoDarkUrl: plugin.logoDarkUrl,
      icons: new Map(Object.entries(plugin.icons)),
    });
    if (
      plugin.status !== "running" &&
      plugin.status !== "needs-configuration" &&
      plugin.status !== "degraded"
    ) {
      continue;
    }
    const bundle = plugin.app.bundle;
    if (bundle === null) continue;
    candidates.push({
      pluginId: plugin.id,
      bundle,
      ...(plugin.published ? { published: true } : {}),
    });
  }
  setPluginLogoUrls(logoUrls);
  setPluginAssetIcons(assetIcons);
  setBuiltinPluginIds(
    plugins.flatMap((plugin) =>
      plugin.provenance === "builtin" ? [plugin.id] : [],
    ),
  );
  setOfficialMarketplacePluginIds(
    plugins.flatMap((plugin) => (isOfficialPlugin(plugin) ? [plugin.id] : [])),
  );
  return {
    candidates,
    startingPluginIds,
    ...(serverServices === null ? {} : { serverServices }),
  };
}

export { applyPluginCss } from "./plugin-css";

const PLUGIN_FRONTEND_LOAD_CONCURRENCY = 3;
const PLUGIN_FRONTEND_DOWNLOAD_AHEAD = 3;

export function orderPluginFrontendCandidates(
  candidates: readonly PluginFrontendCandidate[],
  priorityPluginIds: readonly string[],
): PluginFrontendCandidate[] {
  const rank = (pluginId: string) => {
    const index = priorityPluginIds.indexOf(pluginId);
    return index === -1 ? priorityPluginIds.length : index;
  };
  return [...candidates].sort(
    (left, right) =>
      rank(left.pluginId) - rank(right.pluginId) ||
      left.bundle.jsBytes - right.bundle.jsBytes,
  );
}

async function runWithConcurrencyLimit<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index]!, index);
    }
  };
  const lanes = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    () => lane(),
  );
  await Promise.all(lanes);
}

function appendPluginImportRetry(url: string, retryCount: number): string {
  return `${url}${url.includes("?") ? "&" : "?"}bb_retry=${retryCount}`;
}

interface PluginFrontendReconcileState {
  clients: ReturnType<typeof createClientRegistry>;
  records: Map<string, PluginFrontendRecord>;
  appliedHashes: Map<string, string>;
  failedImportAttempts: Map<string, { hash: string; count: number }>;
  activeGenerations: Map<string, ActivePluginFrontendGeneration>;
  generationByPluginId: Map<string, number>;
  pendingControllers: Map<string, AbortController>;
  pendingStatusOwners: Map<string, symbol>;
  diagnostics: Map<string, PluginFrontendDiagnostic>;
  entries: Map<string, UiEntry>;
  modules: Map<string, LoadedCandidate>;
  waiting: Map<string, LoadedCandidate>;
  appliedServices: Map<string, string>;
  uses: Map<string, readonly string[]>;
  picks: ReadonlyMap<string, string>;
  expected: Set<string>;
  serverServices: ReadonlyMap<string, ServerService> | null;
  settling: Promise<void>;
  discarded: boolean;
}

interface LoadedCandidate {
  candidate: PluginFrontendCandidate;
  record: LoadedPluginFrontend;
}

export function createPluginFrontendReconcileState(): PluginFrontendReconcileState {
  return {
    records: new Map(),
    appliedHashes: new Map(),
    failedImportAttempts: new Map(),
    clients: createClientRegistry(),
    activeGenerations: new Map(),
    generationByPluginId: new Map(),
    pendingControllers: new Map(),
    pendingStatusOwners: new Map(),
    diagnostics: new Map(),
    entries: new Map(),
    modules: new Map(),
    waiting: new Map(),
    appliedServices: new Map(),
    uses: new Map(),
    picks: new Map(),
    expected: new Set(),
    serverServices: null,
    settling: Promise.resolve(),
    discarded: false,
  };
}

export interface PluginFrontendReconcileDeps {
  fetchCandidates: () => Promise<PluginFrontendCandidates>;
  importModule: (url: string) => Promise<unknown>;
  importRetryDelaysMs: readonly number[];
  applyCss: (pluginId: string, url: string | null) => void | Promise<void>;
  prefetchCss: (url: string) => void;
  prefetchModule: (url: string) => void;
  retainCss: (pluginId: string) => () => void;
  resetCrashedSlots: (pluginId: string) => void;
  setRegistrations: (
    pluginId: string,
    registrations: PluginRegistrationSet,
  ) => void;
  removeRegistrations: (pluginId: string) => void;
  setLoadingPlugins: (pluginIds: readonly string[]) => void;
  settlePluginLoad: (pluginId: string) => void;
  beginSlotBatch: () => () => void;
  flushSlotBatch: () => void;
  warn: (message: string) => void;
  priorityPluginIds: () => readonly string[];
  restoredLazyParts: () => readonly RestoredLazyPart[];
  whenScreenPainted: () => Promise<void>;
  mountTimeoutMs?: number;
  cssReadyTimeoutMs?: number;
  diagnosticsChanged?: () => void;
  uiServicePicks?: () => ReadonlyMap<string, string>;
  uiServicesChanged?: (entries: ReadonlyMap<string, UiEntry>) => void;
}

interface MountedContentScript {
  id: string;
  dispose: PluginContentScriptDisposer | null;
}

interface ActivePluginFrontendGeneration {
  generation: number;
  hash: string;
  controller: AbortController;
  statusOwner: symbol;
  scripts: MountedContentScript[];
  cssRelease: (() => void) | null;
  disposed: boolean;
}

const DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS = 10_000;
const DEFAULT_CSS_READY_TIMEOUT_MS = 15_000;

class ContentScriptMountError extends Error {
  constructor(
    readonly scriptId: string,
    message: string,
  ) {
    super(message);
    this.name = "ContentScriptMountError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publishDiagnostic(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  diagnostic: PluginFrontendDiagnostic,
): void {
  state.diagnostics.set(diagnostic.pluginId, diagnostic);
  deps.diagnosticsChanged?.();
}

async function callDisposer(
  pluginId: string,
  scriptId: string,
  disposer: PluginContentScriptDisposer,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure | null> {
  try {
    await runWithPluginDomIsolationAsync(() => disposer(), pluginId);
    return null;
  } catch (error) {
    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script "${scriptId}" cleanup failed: ${message}`,
    );
    return { phase: "dispose", message, scriptId };
  }
}

async function runContentScriptDisposers(
  pluginId: string,
  activation: ActivePluginFrontendGeneration,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure[]> {
  activation.disposed = true;
  activation.controller.abort();
  const failures: PluginFrontendFailure[] = [];
  for (const script of [...activation.scripts].reverse()) {
    if (script.dispose === null) continue;
    const failure = await callDisposer(
      pluginId,
      script.id,
      script.dispose,
      deps,
    );
    if (failure !== null) failures.push(failure);
  }
  return failures;
}

async function disposeGeneration(
  pluginId: string,
  activation: ActivePluginFrontendGeneration,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginFrontendFailure[]> {
  if (activation.disposed) return [];
  const failures = await runContentScriptDisposers(pluginId, activation, deps);
  activation.cssRelease?.();
  activation.cssRelease = null;
  clearPluginThreadRowStatusesByOwner(activation.statusOwner);
  return failures;
}

async function deactivateCommittedGeneration(
  pluginId: string,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  removePublishedUi = true,
): Promise<PluginFrontendFailure[]> {
  const active = state.activeGenerations.get(pluginId);
  if (active === undefined) {
    clearPluginThreadRowStatuses(pluginId);
    return [];
  }
  await stopUsersOf(pluginId, state, deps);
  const failures = await disposeGeneration(pluginId, active, deps);
  clearPluginThreadRowStatuses(pluginId);
  state.activeGenerations.delete(pluginId);
  state.uses.delete(pluginId);
  state.appliedHashes.delete(pluginId);
  if (removePublishedUi) {
    deps.removeRegistrations(pluginId);
    void deps.applyCss(pluginId, null);
  }
  return failures;
}

async function mountWithTimeout(
  pluginId: string,
  registration: PluginContentScriptRegistration,
  generation: number,
  controller: AbortController,
  statusOwner: symbol,
  deps: PluginFrontendReconcileDeps,
): Promise<PluginContentScriptDisposer | null> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const mountPromise = Promise.resolve().then(() =>
    runWithPluginDomIsolationAsync(
      () =>
        registration.mount({
          pluginId,
          generation,
          signal: controller.signal,
          experimental_setThreadRowStatus: (
            threadId: unknown,
            status: unknown,
          ) => {
            if (controller.signal.aborted) return;
            if (typeof threadId !== "string") {
              deps.warn(
                `bb plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );
              return;
            }
            const normalizedThreadId = threadId.trim();
            if (normalizedThreadId.length === 0) {
              deps.warn(
                `bb plugin "${pluginId}": contentScript.experimental_setThreadRowStatus: "threadId" must be a non-empty string`,
              );
              return;
            }
            const normalizedStatus = normalizePluginThreadRowStatus(
              status,
              (reason) => deps.warn(`bb plugin "${pluginId}": ${reason}`),
            );
            if (normalizedStatus === undefined) return;
            setPluginThreadRowStatus(
              normalizedThreadId,
              pluginId,
              normalizedStatus,
              statusOwner,
            );
          },
        }),
      pluginId,
      controller.signal,
    ),
  );
  const timeoutMs =
    deps.mountTimeoutMs ?? DEFAULT_CONTENT_SCRIPT_MOUNT_TIMEOUT_MS;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        new ContentScriptMountError(
          registration.id,
          `mount timed out after ${timeoutMs}ms`,
        ),
      );
    }, timeoutMs);
  });
  try {
    const disposer = await Promise.race([mountPromise, timeoutPromise]);
    if (disposer !== undefined && typeof disposer !== "function") {
      throw new ContentScriptMountError(
        registration.id,
        "mount must return a cleanup function, a promise of one, or nothing",
      );
    }
    return disposer ?? null;
  } catch (error) {
    if (error instanceof ContentScriptMountError) throw error;
    throw new ContentScriptMountError(registration.id, errorMessage(error));
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (timedOut) {
      void mountPromise
        .then(async (lateDisposer) => {
          if (typeof lateDisposer === "function") {
            await callDisposer(pluginId, registration.id, lateDisposer, deps);
          }
        })
        .catch(() => {});
    }
  }
}

async function applyCssBeforePublish(
  pluginId: string,
  url: string | null,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  const applied = Promise.resolve(deps.applyCss(pluginId, url));
  if (url === null) {
    await applied;
    return;
  }
  const timeoutMs = deps.cssReadyTimeoutMs ?? DEFAULT_CSS_READY_TIMEOUT_MS;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timeoutId = setTimeout(() => {
      deps.warn(
        `[plugin:${pluginId}] stylesheet ${url} did not load within ${timeoutMs}ms; publishing the frontend without it`,
      );
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([applied, timedOut]);
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

async function activateContentScripts(
  pluginId: string,
  hash: string,
  generation: number,
  registrations: readonly PluginContentScriptRegistration[],
  controller: AbortController,
  statusOwner: symbol,
  cssRelease: (() => void) | null,
  deps: PluginFrontendReconcileDeps,
): Promise<
  | { ok: true; activation: ActivePluginFrontendGeneration }
  | { ok: false; failure: PluginFrontendFailure }
> {
  const activation: ActivePluginFrontendGeneration = {
    generation,
    hash,
    controller,
    statusOwner,
    scripts: [],
    cssRelease,
    disposed: false,
  };
  try {
    for (const registration of registrations) {
      const dispose = await mountWithTimeout(
        pluginId,
        registration,
        generation,
        controller,
        statusOwner,
        deps,
      );
      activation.scripts.push({ id: registration.id, dispose });
    }
    return { ok: true, activation };
  } catch (error) {
    controller.abort();
    await disposeGeneration(pluginId, activation, deps);
    const scriptId =
      error instanceof ContentScriptMountError ? error.scriptId : null;
    const message = errorMessage(error);
    deps.warn(
      `[plugin:${pluginId}] content script${scriptId === null ? "" : ` "${scriptId}"`} mount failed: ${message}`,
    );
    return {
      ok: false,
      failure: { phase: "mount", message, scriptId },
    };
  }
}

export async function reconcilePluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  onChanges?: () => void,
): Promise<void> {
  if (state.discarded) return;
  const {
    candidates,
    startingPluginIds,
    serverServices = null,
  } = await deps.fetchCandidates();
  if (state.discarded) return;
  state.serverServices = serverServices;
  state.picks = deps.uiServicePicks?.() ?? new Map();
  const candidateIds = new Set(candidates.map((c) => c.pluginId));
  if (
    [...state.records.keys()].some((pluginId) => !candidateIds.has(pluginId)) ||
    candidates.some((candidate) => !isCandidateApplied(candidate, state))
  ) {
    onChanges?.();
  }
  deps.setLoadingPlugins([
    ...startingPluginIds,
    ...candidates
      .filter((candidate) => !isCandidateApplied(candidate, state))
      .map((candidate) => candidate.pluginId),
  ]);
  const removed = [...state.records.keys()].filter(
    (pluginId) => !candidateIds.has(pluginId),
  );
  for (const pluginId of removed) {
    state.pendingControllers.get(pluginId)?.abort();
    state.pendingControllers.delete(pluginId);
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.delete(pluginId);
    forgetEntry(pluginId, state);
    state.failedImportAttempts.delete(pluginId);
    state.appliedHashes.delete(pluginId);
    state.diagnostics.delete(pluginId);
    deps.diagnosticsChanged?.();
  }
  state.expected = new Set(
    candidates
      .filter((candidate) => !isCandidateApplied(candidate, state))
      .map(({ pluginId }) => pluginId),
  );
  let closeSlotBatch = deps.beginSlotBatch();
  try {
    await reconcileCandidates(candidates, state, deps, () => {
      closeSlotBatch();
      closeSlotBatch = deps.beginSlotBatch();
    });
    state.expected.clear();
    await settleEntries(state, deps);
    deps.uiServicesChanged?.(state.entries);
  } finally {
    for (const { pluginId } of candidates) deps.settlePluginLoad(pluginId);
    closeSlotBatch();
  }
}

async function reconcileCandidates(
  candidates: readonly PluginFrontendCandidate[],
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
  priorityLoaded: () => void,
): Promise<void> {
  const priorityPluginIds = deps.priorityPluginIds();
  const ordered = orderPluginFrontendCandidates(candidates, priorityPluginIds);
  let pendingPriority = ordered.filter((candidate) =>
    priorityPluginIds.includes(candidate.pluginId),
  ).length;
  let untaken = 0;
  const prefetched = new Set<string>();
  const prefetchAhead = () => {
    if (pendingPriority > 0) return;
    for (const candidate of ordered.slice(
      untaken,
      untaken + PLUGIN_FRONTEND_DOWNLOAD_AHEAD,
    )) {
      if (
        prefetched.has(candidate.pluginId) ||
        !candidate.bundle.compatible ||
        isCandidateApplied(candidate, state)
      ) {
        continue;
      }
      prefetched.add(candidate.pluginId);
      deps.prefetchModule(candidate.bundle.jsUrl);
      for (const url of candidate.bundle.staticChunkUrls) {
        deps.prefetchModule(url);
      }
    }
  };
  if (pendingPriority === 0) priorityLoaded();
  await runWithConcurrencyLimit(
    ordered,
    PLUGIN_FRONTEND_LOAD_CONCURRENCY,
    async (candidate, index) => {
      if (!priorityPluginIds.includes(candidate.pluginId)) {
        await deps.whenScreenPainted();
      }
      untaken = index + 1;
      prefetchAhead();
      try {
        await reconcileCandidate(candidate, state, deps);
      } finally {
        state.expected.delete(candidate.pluginId);
        if (!state.waiting.has(candidate.pluginId))
          deps.settlePluginLoad(candidate.pluginId);
        if (priorityPluginIds.includes(candidate.pluginId)) {
          pendingPriority -= 1;
          if (pendingPriority === 0) priorityLoaded();
        }
      }
    },
  );
}

function isCandidateApplied(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
): boolean {
  const previous = state.records.get(candidate.pluginId);
  if (previous?.status === "waiting")
    return (
      state.waiting.get(candidate.pluginId)?.candidate.bundle.hash ===
      candidate.bundle.hash
    );
  return (
    previous !== undefined &&
    previous.status !== "failed" &&
    state.appliedHashes.get(candidate.pluginId) === candidate.bundle.hash
  );
}

function forgetEntry(
  pluginId: string,
  state: PluginFrontendReconcileState,
): void {
  state.entries.delete(pluginId);
  state.modules.delete(pluginId);
  state.waiting.delete(pluginId);
  state.appliedServices.delete(pluginId);
}

function uiServiceFacts(state: PluginFrontendReconcileState): UiServiceFacts {
  return {
    entries: state.entries,
    expected: state.expected,
    serverServices: state.serverServices,
    picks: state.picks,
    isActive: (pluginId) => state.activeGenerations.has(pluginId),
  };
}

function uiEntryOf(definition: unknown): UiEntry | null {
  return isPluginAppDefinition(definition) &&
    Reflect.get(definition, "apiVersion") === "plugin.1"
    ? parseGraphAppEntry(definition)
    : null;
}

async function stopEntry(
  pluginId: string,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  await stopUsersOf(pluginId, state, deps);
  deps.removeRegistrations(pluginId);
  deps.flushSlotBatch();
  await deactivateCommittedGeneration(pluginId, state, deps);
  const loaded = state.modules.get(pluginId);
  if (loaded === undefined) return;
  state.waiting.set(pluginId, loaded);
  state.records.set(pluginId, { pluginId, status: "waiting", detail: "" });
}

async function stopUsersOf(
  pluginId: string,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  const uses = state.uses.get(pluginId) ?? [];
  for (const [user, providers] of [...state.uses]) {
    if (!providers.includes(pluginId) || uses.includes(user)) continue;
    state.uses.delete(user);
    if (state.activeGenerations.has(user)) await stopEntry(user, state, deps);
  }
}

function servicesOf({ used, serves }: UiEntryState): string {
  return [...used, "", ...serves].join();
}

function settleEntries(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  const settled = state.settling.then(() => settleEntriesNow(state, deps));
  state.settling = settled.catch(() => {});
  return settled;
}

async function settleEntriesNow(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  while (!state.discarded) {
    const facts = uiServiceFacts(state);
    const stateOf = (pluginId: string) =>
      uiEntryState(facts, pluginId, state.entries.get(pluginId)!);
    const stopped = [...state.modules].find(
      ([pluginId]) =>
        state.activeGenerations.has(pluginId) &&
        (stateOf(pluginId).missing.length > 0 ||
          stateOf(pluginId).standby !== null),
    );
    if (stopped !== undefined) {
      await stopEntry(stopped[0], state, deps);
      continue;
    }
    const ready = [...state.waiting].filter(([pluginId]) => {
      const { loading, missing, standby } = stateOf(pluginId);
      return !loading && missing.length === 0 && standby === null;
    });
    const coming = new Set(ready.map(([pluginId]) => pluginId));
    const next =
      ready.find(
        ([pluginId]) =>
          !stateOf(pluginId).optionalLoading &&
          !optionalUiProviders(facts, state.entries.get(pluginId)!).some(
            (provider) => coming.has(provider),
          ),
      ) ?? (state.expected.size === 0 ? ready[0] : undefined);
    if (next !== undefined) {
      const [pluginId, loaded] = next;
      state.waiting.delete(pluginId);
      await applyLoadedCandidate(loaded, state, deps);
      deps.settlePluginLoad(pluginId);
      continue;
    }
    const changed = [...state.modules].find(
      ([pluginId]) =>
        state.activeGenerations.has(pluginId) &&
        !state.waiting.has(pluginId) &&
        !stateOf(pluginId).optionalLoading &&
        servicesOf(stateOf(pluginId)) !== state.appliedServices.get(pluginId),
    );
    if (changed === undefined) break;
    await applyLoadedCandidate(changed[1], state, deps);
  }
  for (const pluginId of state.waiting.keys()) {
    const { missing, standby } = uiEntryState(
      uiServiceFacts(state),
      pluginId,
      state.entries.get(pluginId)!,
    );
    if (missing.length === 0 && standby === null) continue;
    const detail = standby ?? `Waiting for ${missing.join(", ")}`;
    const known = state.records.get(pluginId);
    if (known?.status === "waiting" && known.detail === detail) continue;
    state.records.set(pluginId, { pluginId, status: "waiting", detail });
    publishDiagnostic(state, deps, {
      pluginId,
      status: "waiting",
      active: null,
      detail,
      lastFailure: null,
    });
  }
}

function startRestoredLazyParts(
  parts: readonly RestoredLazyPart[],
  pluginId: string,
  registrations: ReturnType<typeof collectPluginAppRegistrations>,
): Promise<void> | null {
  const pageComponents: unknown[] = [];
  const shownComponents: unknown[] = [];
  for (const part of parts) {
    const components = restoredPartComponents(part, pluginId, registrations);
    (holdsPage(part) ? pageComponents : shownComponents).push(...components);
  }
  void loadLazyComponents(shownComponents);
  const loading = loadLazyComponents(pageComponents);
  if (loading === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    loading,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ORDERED_REVEAL_BOUND_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function reconcileCandidate(
  candidate: PluginFrontendCandidate,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  const pluginId = candidate.pluginId;
  if (isCandidateApplied(candidate, state)) return;
  const previous = state.records.get(pluginId);
  deps.resetCrashedSlots(pluginId);
  const previousAttempt = state.failedImportAttempts.get(pluginId);
  let retryCount =
    previous?.status === "failed" &&
    previousAttempt?.hash === candidate.bundle.hash
      ? previousAttempt.count + 1
      : 0;
  const importAttempt = () =>
    loadPluginFrontend(
      {
        ...candidate,
        bundle: {
          ...candidate.bundle,
          jsUrl:
            retryCount === 0
              ? candidate.bundle.jsUrl
              : appendPluginImportRetry(candidate.bundle.jsUrl, retryCount),
        },
      },
      {
        importModule: deps.importModule,
        prefetchModule: deps.prefetchModule,
        warn: deps.warn,
      },
    );
  if (candidate.bundle.cssUrl !== null)
    deps.prefetchCss(candidate.bundle.cssUrl);
  const restoredParts = deps.restoredLazyParts();
  if (restoredParts.some((part) => namesPlugin(part, pluginId))) {
    for (const url of candidate.bundle.lazyChunkUrls) deps.prefetchModule(url);
  }
  let record = await importAttempt();
  for (const delayMs of deps.importRetryDelaysMs) {
    if (record.status !== "failed" || state.discarded) break;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    retryCount += 1;
    record = await importAttempt();
  }
  state.expected.delete(pluginId);
  if (record.status === "failed") {
    forgetEntry(pluginId, state);
    state.failedImportAttempts.set(pluginId, {
      hash: candidate.bundle.hash,
      count: retryCount,
    });
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: {
        phase: "load",
        message: record.error,
        scriptId: null,
      },
    });
    return;
  }
  state.failedImportAttempts.delete(pluginId);
  if (record.status === "needs-update") {
    forgetEntry(pluginId, state);
    await deactivateCommittedGeneration(pluginId, state, deps);
    state.records.set(pluginId, record);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "needs-update",
      active: null,
      sdkMajor: record.sdkMajor,
      sdkVersion: record.sdkVersion,
      lastFailure: null,
    });
    return;
  }

  forgetEntry(pluginId, state);
  const loaded = { candidate, record };
  let entry: UiEntry | null = null;
  try {
    entry = uiEntryOf(record.module.default);
  } catch {}
  if (entry === null || !hasPluginDependencies(pluginId, entry)) {
    await applyLoadedCandidate(loaded, state, deps);
    return;
  }
  state.entries.set(pluginId, entry);
  state.modules.set(pluginId, loaded);
  state.waiting.set(pluginId, loaded);
  await settleEntries(state, deps);
}

async function applyLoadedCandidate(
  { candidate, record }: LoadedCandidate,
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): Promise<void> {
  const { pluginId } = candidate;
  const restoredParts = deps.restoredLazyParts();
  const facts = uiServiceFacts(state);
  const entry = state.entries.get(pluginId);
  deps.resetCrashedSlots(pluginId);
  if (entry !== undefined) {
    state.appliedServices.set(
      pluginId,
      servicesOf(uiEntryState(facts, pluginId, entry)),
    );
  }

  const controller = new AbortController();
  const clients = state.clients.stage(
    pluginId,
    controller.signal,
    async (read, signal, publish) => {
      const { watchRpcStream, rpcQueryHostFor } =
        await import("./plugin-sdk-hooks");
      if (signal.aborted) return;
      await watchRpcStream(
        rpcQueryHostFor(read.pluginId, appQueryClient),
        read,
        signal,
        publish,
      );
    },
    createAppThreads(appQueryClient, controller.signal),
    {
      ...createAppResources(appQueryClient, controller.signal),
      "@bb/sdk": getPluginBoundSdk(sdk, pluginId, appQueryClient),
      "@bb/realtime": appRealtime(pluginId, controller.signal, (receive) =>
        wsManager.onPluginSignal(receive),
      ),
      ...appActions(
        controller.signal,
        () => focusedPluginActions(pluginId),
        createAppWorkspace(appQueryClient, controller.signal),
      ),
    },
  );
  let appContext: object | undefined;
  const compactProviders = new Set<string>();
  let collected: ReturnType<typeof collectPluginAppRegistrations>;
  try {
    const definition = record.module.default;
    if (!isPluginAppDefinition(definition)) {
      throw new Error(
        "the bundle's default export is not definePluginApp(...) from @get-bb/plugin-sdk/app",
      );
    }
    collected = collectPluginAppRegistrations(
      definition,
      (message) => {
        deps.warn(`[plugin:${pluginId}] ${message}`);
      },
      createAppOutlet,
      {
        signal: controller.signal,
        async call(id, method, input, signal) {
          const { callPluginRpc } = await import("./plugin-sdk-hooks");
          signal.throwIfAborted();
          return callPluginRpc(fetch, id, method, input, signal);
        },
      },
      clients.binding,
      {
        pluginId,
        capture(context) {
          appContext = context;
        },
        added(slot, entry) {
          if (
            slot !== "shell.providerIcon" ||
            !("activity" in entry) ||
            entry.activity === undefined
          )
            return;
          if (
            entry.activity !== "compact" ||
            !("providerKind" in entry) ||
            entry.providerKind !== "agent" ||
            !("providerId" in entry) ||
            typeof entry.providerId !== "string"
          ) {
            throw new Error('Only agent providers support activity: "compact"');
          }
          compactProviders.add(entry.providerId);
        },
        realtime: (id) =>
          appRealtime(id, controller.signal, (receive) =>
            wsManager.onPluginSignal(receive),
          ),
        available: (service) =>
          uiServiceState(facts, pluginId, service).kind === "available",
        published: candidate.published ?? false,
        share: (service, name, value) =>
          sharePart(pluginId, service, name, value),
        serves: ({ id }) => {
          const provider = uiProvider(facts, id);
          return provider.kind !== "plugin" || provider.pluginId === pluginId;
        },
      },
    );
  } catch (error) {
    controller.abort();
    const message = errorMessage(error);
    deps.warn(`[plugin:${pluginId}] frontend registration failed: ${message}`);
    await deactivateCommittedGeneration(pluginId, state, deps);
    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: message,
    };
    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: { phase: "setup", message, scriptId: null },
    });
    return;
  }

  const restoredPage = startRestoredLazyParts(
    restoredParts,
    pluginId,
    collected,
  );
  const generation = (state.generationByPluginId.get(pluginId) ?? 0) + 1;
  state.generationByPluginId.set(pluginId, generation);
  await applyCssBeforePublish(pluginId, candidate.bundle.cssUrl, deps);
  if (restoredPage !== null) await restoredPage;
  const replacesActiveGeneration = state.activeGenerations.has(pluginId);
  const cssRelease =
    collected.contentScripts.length > 0 ? deps.retainCss(pluginId) : null;
  const disposeFailures = await deactivateCommittedGeneration(
    pluginId,
    state,
    deps,
    false,
  );
  const statusOwner = Symbol(
    `${pluginId}:content-script-generation:${generation}`,
  );
  state.pendingControllers.set(pluginId, controller);
  state.pendingStatusOwners.set(pluginId, statusOwner);
  const activationResult = await activateContentScripts(
    pluginId,
    candidate.bundle.hash,
    generation,
    collected.contentScripts,
    controller,
    statusOwner,
    cssRelease,
    deps,
  );
  state.pendingControllers.delete(pluginId);
  state.pendingStatusOwners.delete(pluginId);
  if (state.discarded) {
    if (activationResult.ok) {
      await runContentScriptDisposers(
        pluginId,
        activationResult.activation,
        deps,
      );
    }
    return;
  }
  if (!activationResult.ok) {
    deps.removeRegistrations(pluginId);
    void deps.applyCss(pluginId, null);
    const failed: PluginFrontendRecord = {
      pluginId,
      status: "failed",
      error: activationResult.failure.message,
    };
    state.records.set(pluginId, failed);
    publishDiagnostic(state, deps, {
      pluginId,
      status: "failed",
      active: null,
      lastFailure: activationResult.failure,
    });
    return;
  }

  state.activeGenerations.set(pluginId, activationResult.activation);
  if (entry !== undefined)
    state.uses.set(pluginId, usedUiProviders(facts, entry));
  clients.commit();
  const registrations: PluginRegistrationSet = appContext
    ? Object.assign(collected, { appContext })
    : collected;
  if (compactProviders.size > 0) {
    registrations.providerIcons = collected.providerIcons.map((icon) =>
      icon.providerKind === "agent" && compactProviders.has(icon.providerId)
        ? { ...icon, activity: "compact" }
        : icon,
    );
  }
  deps.setRegistrations(pluginId, registrations);
  if (replacesActiveGeneration) deps.flushSlotBatch();
  state.records.set(pluginId, record);
  state.appliedHashes.set(pluginId, candidate.bundle.hash);
  publishDiagnostic(state, deps, {
    pluginId,
    status: "active",
    active: {
      generation: activationResult.activation.generation,
      hash: activationResult.activation.hash,
      contentScriptIds: activationResult.activation.scripts.map(({ id }) => id),
    },
    lastFailure: disposeFailures[0] ?? null,
  });
}

export function discardPluginFrontends(
  state: PluginFrontendReconcileState,
  deps: PluginFrontendReconcileDeps,
): void {
  if (state.discarded) return;
  state.discarded = true;
  for (const controller of state.pendingControllers.values()) {
    controller.abort();
  }
  for (const [pluginId, activation] of state.activeGenerations) {
    if (activation.disposed) continue;
    void runContentScriptDisposers(pluginId, activation, deps);
  }
}

export function createPluginFrontendReconcileScheduler(args: {
  run: () => Promise<void>;
  debounceMs?: number;
}): { schedule: () => void } {
  const debounceMs = args.debounceMs ?? 250;
  let inFlight = false;
  let queued = false;
  const execute = async (): Promise<void> => {
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    try {
      await args.run();
    } finally {
      inFlight = false;
      if (queued) {
        queued = false;
        void execute();
      }
    }
  };
  const scheduler = createDebouncedCallbackScheduler({
    debounceMs,
    maxWaitMs: debounceMs * 4,
    onFlush: () => void execute(),
  });
  return { schedule: () => scheduler.schedule() };
}

const state = createPluginFrontendReconcileState();
let bootPromise: Promise<void> | null = null;
let browserDiagnosticsSnapshot: ReadonlyMap<string, PluginFrontendDiagnostic> =
  new Map();
const browserDiagnosticsListeners = new Set<() => void>();

function publishLoadFailed(): void {
  setPluginFrontendLoadFailed(
    [...state.records.values()].some(
      ({ status }) => status !== "loaded" && status !== "waiting",
    ),
  );
}

function publishBrowserDiagnostics(): void {
  browserDiagnosticsSnapshot = new Map(state.diagnostics);
  publishLoadFailed();
  for (const listener of browserDiagnosticsListeners) listener();
}

const PLUGIN_SLOT_BATCH_MAX_HOLD_MS = 150;

const PLUGIN_FRONTEND_IMPORT_RETRY_DELAYS_MS = [500, 2_000];

const browserReconcileDeps: PluginFrontendReconcileDeps = {
  fetchCandidates: () =>
    fetchFrontendCandidates(appQueryClient, "await-refresh"),
  importModule: (url) => import(/* @vite-ignore */ url),
  importRetryDelaysMs: PLUGIN_FRONTEND_IMPORT_RETRY_DELAYS_MS,
  applyCss: applyPluginCss,
  prefetchCss: prefetchPluginCss,
  prefetchModule: prefetchPluginModule,
  retainCss: retainPluginCss,
  priorityPluginIds: () => frontendPriorityPluginIds(window.location.pathname),
  restoredLazyParts: () =>
    restoredLazyParts(window.location.pathname, readStoredPanelTabs),
  whenScreenPainted: whenScreenPainted,
  resetCrashedSlots: resetCrashedPluginSlots,
  setRegistrations: setPluginSlotRegistrations,
  removeRegistrations: removePluginSlotRegistrations,
  setLoadingPlugins: setLoadingPluginFrontends,
  settlePluginLoad: settleLoadingPluginFrontend,
  beginSlotBatch: () =>
    beginPluginSlotBatch({ maxHoldMs: PLUGIN_SLOT_BATCH_MAX_HOLD_MS }),
  flushSlotBatch: flushPluginSlotChanges,
  warn: (message) => console.warn(message),
  diagnosticsChanged: publishBrowserDiagnostics,
  uiServicePicks: readUiServicePicks,
  uiServicesChanged: publishUiServiceChoices,
};

export function getPluginFrontendDiagnostics(): ReadonlyMap<
  string,
  PluginFrontendDiagnostic
> {
  return browserDiagnosticsSnapshot;
}

export function subscribePluginFrontendDiagnostics(
  listener: () => void,
): () => void {
  browserDiagnosticsListeners.add(listener);
  return () => {
    browserDiagnosticsListeners.delete(listener);
  };
}

interface PluginFrontendPageLifecycleDeps {
  restore: () => void;
  discard: () => void;
}

export function createPluginFrontendPageLifecycle(
  deps: PluginFrontendPageLifecycleDeps,
): {
  onPageHide: (event: { persisted: boolean }) => void;
  onPageShow: (event: { persisted: boolean }) => void;
} {
  return {
    onPageHide(event) {
      if (event.persisted) return;
      deps.discard();
    },
    onPageShow(event) {
      if (!event.persisted) return;
      deps.restore();
    },
  };
}

let pageLifecycleListenersInstalled = false;

function installPluginFrontendPageLifecycle(): void {
  if (pageLifecycleListenersInstalled) return;
  pageLifecycleListenersInstalled = true;
  const lifecycle = createPluginFrontendPageLifecycle({
    restore: () => schedulePluginFrontendReconcile(),
    discard: () => discardPluginFrontends(state, browserReconcileDeps),
  });
  const retryFailedImports = () => {
    if (!state.discarded && state.failedImportAttempts.size > 0) {
      schedulePluginFrontendReconcile();
    }
  };
  subscribeUiServicePicks(schedulePluginFrontendReconcile);
  window.addEventListener("online", retryFailedImports);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") retryFailedImports();
  });
  window.addEventListener("pagehide", (event) => lifecycle.onPageHide(event));
  window.addEventListener("pageshow", (event) => lifecycle.onPageShow(event));
}

export function bootPluginFrontends(): Promise<void> {
  bootPromise ??= (async () => {
    installPluginRuntime();
    installPluginFrontendPageLifecycle();
    const restoredParts = browserReconcileDeps.restoredLazyParts();
    if (restoredParts.some(holdsPage)) preloadPluginSdkMembers();
    startRestoredCoreContributionParts(restoredParts);
    await reconcilePluginFrontends(state, {
      ...browserReconcileDeps,
      fetchCandidates: () =>
        fetchFrontendCandidates(appQueryClient, "reuse-cached"),
    });
    publishLoadFailed();
  })().catch((error: unknown) => {
    setPluginFrontendLoadFailed(true);
    console.warn(
      `plugin frontend boot failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return bootPromise;
}

async function runLiveReconcile(): Promise<void> {
  try {
    await bootPromise;
    if (state.discarded) return;
    await markPluginShellSummaryStale({ queryClient: appQueryClient });
    await reconcilePluginFrontends(state, browserReconcileDeps, () =>
      setPluginFrontendReconcilePending(true),
    );
    publishLoadFailed();
  } catch (error) {
    console.warn(
      `plugin frontend reconcile failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    setPluginFrontendReconcilePending(false);
  }
}

let liveScheduler: { schedule: () => void } | null = null;

export function schedulePluginFrontendReconcile(): void {
  if (bootPromise === null) return;
  liveScheduler ??= createPluginFrontendReconcileScheduler({
    run: runLiveReconcile,
  });
  liveScheduler.schedule();
}
