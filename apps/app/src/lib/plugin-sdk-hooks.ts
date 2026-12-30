import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk";
import {
  createRpcQueryHooks,
  type RpcQueryHost,
} from "@get-bb/plugin-sdk/internal/rpc-query-host";
import { trySocketRead } from "./socket-reads";
import { subscribeComposerSubmitted } from "./composer-submissions";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  ComposerView,
  PluginComposerApi,
  PluginComposerScope,
  PluginComposerTextEffect,
  PluginRealtimeConnectionState,
  PluginRpcContract,
  PluginRpcClient,
  PluginEnvironmentProvider,
  PluginEnvironmentProvidersState,
  PluginSettingsState,
  ExperimentalPanelController,
  ExperimentalPanelTabs,
  ExperimentalFixedTabTargetState,
  ExperimentalPluginFixedTabReference,
  JsonValue,
} from "@get-bb/plugin-sdk";
import {
  useCurrentPluginId,
  PluginSlotOwnershipContext,
  usePluginId,
} from "@/components/plugin/plugin-context";
import {
  composerScopeIdentity,
  useOptionalPluginComposerView,
  usePluginComposerHost,
  usePluginComposerHostDraft,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  getActiveComposer,
  subscribeActiveComposer,
} from "@/lib/active-composer";
import { activeComposerHandle } from "@/lib/active-composer-handle";
import {
  getComposerEditorBridges,
  subscribeComposerEditorBridges,
  useComposerEditorBridge,
} from "@/lib/composer-editor-registry";
import { createComposerHandleBinding } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  composerHandleController,
  listedComposerHandles,
  type ComposerSource,
} from "@/lib/plugin-composer-handle";
import { useThread } from "@/hooks/queries/thread-queries";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { requestComposerFocus } from "@/lib/composer-focus-requests";
import { setComposerTextEffect } from "@/lib/composer-text-effects";
import { createKeyedListeners } from "@/lib/keyed-listeners";
import {
  usePromptDraftController,
  usePromptDraftSnapshot,
  type PromptDraftController,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import { emptyPromptDraftState, isPromptDraftEmpty } from "@bb/client-core";
import { useRouteState } from "@/hooks/useRouteState";
import { useServerConnectionState } from "@/hooks/useServerConnectionState";
import { wsManager } from "@/lib/ws";
import { pluginSdkSettingsQueryKey } from "@/hooks/queries/query-keys";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import {
  createPluginPanelController,
  withRetiredAppPanelMembers,
} from "@/lib/plugin-panel-controller";
import {
  getAnyPanelTabOwnerId,
  getThreadFixedTabOwnerId,
  getPluginFixedTabOwnerId,
  useAppFixedTabTarget,
} from "@/lib/app-fixed-tab-navigation";
export { useSdk, useBbNavigate } from "./plugin-navigation-hooks";
export { usePluginCanOpenFileExternally } from "./plugin-file-open-hooks";
type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "json">>;

const subscribeToNoComposerSelection = () => () => {};
const getNoComposerSelection = () => null;

function serializePluginRpcInput(value: unknown): string {
  const ancestors = new Set<object>();
  function assertJson(current: unknown, path: string): void {
    if (
      current === null ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return;
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) {
        throw new Error(`rpc input at ${path} contains a non-finite number`);
      }
      return;
    }
    if (typeof current !== "object") {
      throw new Error(`rpc input at ${path} is not a JSON value`);
    }
    if (ancestors.has(current)) {
      throw new Error(`rpc input at ${path} is cyclic`);
    }
    ancestors.add(current);
    try {
      if (Array.isArray(current)) {
        current.forEach((item, index) => assertJson(item, `${path}[${index}]`));
        return;
      }
      const prototype = Object.getPrototypeOf(current) as object | null;
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error(`rpc input at ${path} must be a plain JSON object`);
      }
      for (const key of Reflect.ownKeys(current)) {
        if (typeof key === "symbol") {
          throw new Error(`rpc input at ${path} contains a symbol key`);
        }
      }
      for (const [key, child] of Object.entries(current)) {
        assertJson(child, `${path}.${key}`);
      }
    } finally {
      ancestors.delete(current);
    }
  }
  assertJson(value, "$input");
  return JSON.stringify(value);
}

export async function callPluginRpc(
  fetchImpl: FetchLike,
  pluginId: string,
  method: string,
  input?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  try {
    let serializedInput: string;
    try {
      serializedInput = serializePluginRpcInput(input ?? null);
    } catch (error) {
      throw experimental_PluginRpcCallError.from(error, "invalid_input");
    }
    const candidate =
      fetchImpl === globalThis.fetch
        ? trySocketRead(pluginId, method, serializedInput, signal)
        : undefined;
    const socketResponse = candidate && (await candidate);
    if (candidate) signal?.throwIfAborted();
    const response =
      socketResponse ??
      (await fetchImpl(
        `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/${encodeURIComponent(method)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: serializedInput,
          signal,
        },
      ));
    const body = (await response.json().catch(() => null)) as {
      ok?: unknown;
      result?: unknown;
      error?: unknown;
    } | null;
    if (!response.ok || body?.ok !== true) {
      const structured =
        typeof body?.error === "object" && body.error !== null
          ? body.error
          : null;
      const message =
        structured !== null &&
        typeof Reflect.get(structured, "message") === "string"
          ? String(Reflect.get(structured, "message"))
          : typeof body?.error === "string"
            ? body.error
            : `rpc "${method}" failed (HTTP ${response.status})`;
      const error = new Error(message);
      Reflect.set(error, "status", response.status);
      if (structured !== null) {
        const code = Reflect.get(structured, "code");
        const issues = Reflect.get(structured, "issues");
        if (typeof code === "string") Reflect.set(error, "code", code);
        if (Array.isArray(issues)) Reflect.set(error, "issues", issues);
      }
      throw experimental_PluginRpcCallError.from(
        error,
        response.ok ? "invalid_response" : "handler_error",
      );
    }
    return body.result;
  } catch (error) {
    throw experimental_PluginRpcCallError.from(error);
  }
}

export async function fetchPluginSdkSettings(
  fetchImpl: FetchLike,
  pluginId: string,
): Promise<Record<string, string | number | boolean> | null> {
  const response = await fetchImpl(
    `/api/v1/plugins/${encodeURIComponent(pluginId)}/settings`,
  );
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    values?: unknown;
  } | null;
  if (
    body?.ok !== true ||
    typeof body.values !== "object" ||
    body.values === null
  ) {
    return null;
  }
  const values: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(body.values)) {
    if (
      typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      typeof value === "boolean"
    ) {
      values[key] = value;
    }
  }
  return values;
}

export function useRpc<
  Contract extends PluginRpcContract = PluginRpcContract,
>(): PluginRpcClient<Contract> {
  const pluginId = usePluginId();
  const client = useMemo(
    () => ({
      call: (method: string, input?: unknown) =>
        callPluginRpc(fetch, pluginId, method, input),
    }),
    [pluginId],
  );
  return client as PluginRpcClient<Contract>;
}

export function useRealtime(
  channel: string,
  handler: (payload: unknown) => void,
): void {
  const pluginId = usePluginId();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(
    () =>
      wsManager.onPluginSignal((signal) => {
        if (signal.pluginId !== pluginId || signal.channel !== channel) return;
        handlerRef.current(signal.payload);
      }),
    [pluginId, channel],
  );
}

export function useRealtimeConnectionState(): PluginRealtimeConnectionState {
  return useServerConnectionState();
}

export function useSettings(): PluginSettingsState {
  const pluginId = usePluginId();
  const query = useQuery({
    queryKey: pluginSdkSettingsQueryKey(pluginId),
    queryFn: () => fetchPluginSdkSettings(fetch, pluginId),
    staleTime: 30_000,
  });
  return {
    values: query.data ?? undefined,
    isLoading: query.isLoading,
  };
}

const EMPTY_ENVIRONMENT_PROVIDERS: readonly PluginEnvironmentProvider[] = [];

export function useEnvironmentProviders(): PluginEnvironmentProvidersState {
  const { providers } = useSystemEnvironmentProviders();
  return useMemo<PluginEnvironmentProvidersState>(
    () =>
      providers === undefined
        ? { status: "loading", providers: EMPTY_ENVIRONMENT_PROVIDERS }
        : {
            status: "ready",
            providers: providers.map((provider) => ({
              id: provider.id,
              displayName: provider.displayName,
              description: provider.description,
              icon: provider.icon,
              logoUrl: provider.logoUrl,
              pluginId: provider.pluginId,
              machineProviderId: provider.machineProviderId,
            })),
          },
    [providers],
  );
}

function useExperimentalAppPanel(): ExperimentalPanelController {
  const pluginId = usePluginId();
  const { panel } = useAppNavigationHost();
  return useMemo(
    () =>
      withRetiredAppPanelMembers(
        createPluginPanelController(pluginId, () => panel),
      ),
    [panel, pluginId],
  );
}

function useExperimentalFixedTabTarget<Target extends JsonValue>(
  tab:
    | import("@get-bb/plugin-sdk").ExperimentalTabTargetReference<Target>
    | ExperimentalPluginFixedTabReference<Target>,
): ExperimentalFixedTabTargetState<Target> | null {
  const pluginId = usePluginId();
  const state = useAppFixedTabTarget(
    !("context" in tab)
      ? getPluginFixedTabOwnerId(pluginId, tab.panelId)
      : tab.context.kind === "thread"
        ? getThreadFixedTabOwnerId(pluginId)
        : tab.context.kind === "panel"
          ? getAnyPanelTabOwnerId(pluginId)
          : getPluginFixedTabOwnerId(pluginId, tab.context.panelId),
    tab.id,
  );
  if (state === null || tab.experimental_target === undefined) return null;
  try {
    if (!tab.experimental_target.validate(state.target)) return null;
  } catch {
    return null;
  }
  return {
    clear: state.clear,
    sequence: state.sequence,
    target: state.target,
  };
}

function useExperimentalPanelTabs(): ExperimentalPanelTabs {
  const { panel } = useAppNavigationHost();
  return useSyncExternalStore(
    panel.subscribeTabs,
    panel.getTabs,
    panel.getTabs,
  );
}

export {
  useExperimentalAppPanel as experimental_useAppPanel,
  useExperimentalFixedTabTarget as experimental_useFixedTabTarget,
  useExperimentalPanelTabs as experimental_usePanelTabs,
};

function createComposerScopeOwnership(scopeKey: string) {
  let active = true;
  return {
    scopeKey,
    activate() {
      active = true;
    },
    invalidate() {
      active = false;
    },
    isActive() {
      return active;
    },
  };
}

let composerVisualOwnerSequence = 0;

interface ComposerReadTracking {
  draft: boolean;
  selection: boolean;
}

function createComposerReadTracking(): ComposerReadTracking {
  return { draft: false, selection: false };
}

function trackComposerReads(
  handle: PluginComposerApi,
  tracking: ComposerReadTracking,
): PluginComposerApi {
  return new Proxy(handle, {
    get(target, property, receiver) {
      if (
        property === "text" ||
        property === "draft" ||
        property === "isEmpty" ||
        property === "attachmentCount"
      ) {
        tracking.draft = true;
      }
      if (property === "selection") {
        tracking.selection = true;
      }
      return Reflect.get(target, property, receiver);
    },
  });
}

interface ComposerSubmissionSubscriptions {
  add(unsubscribe: () => void): void;
  delete(unsubscribe: () => void): void;
  unsubscribeAll(): void;
}

function createComposerSubmissionSubscriptions(): ComposerSubmissionSubscriptions {
  const unsubscribes = new Set<() => void>();
  return {
    add(unsubscribe) {
      unsubscribes.add(unsubscribe);
    },
    delete(unsubscribe) {
      unsubscribes.delete(unsubscribe);
    },
    unsubscribeAll() {
      for (const unsubscribe of unsubscribes) unsubscribe();
      unsubscribes.clear();
    },
  };
}

function nextComposerVisualOwnerOrder(): number {
  const order = composerVisualOwnerSequence;
  composerVisualOwnerSequence += 1;
  return order;
}

type ComposerInputLockListener = () => void;
type ComposerInputLockOwner = string | symbol;

const inputLocksByStorageKey = new Map<
  string,
  Map<ComposerInputLockOwner, string>
>();
const inputLockListeners = createKeyedListeners<string>();

export function getComposerInputLock(storageKey: string | null): boolean {
  if (storageKey === null) return false;
  return (inputLocksByStorageKey.get(storageKey)?.size ?? 0) > 0;
}

function setComposerInputLock(
  storageKey: string | null,
  pluginId: string,
  locked: boolean,
  owner: ComposerInputLockOwner,
): void {
  if (storageKey === null) return;
  const wasLocked = getComposerInputLock(storageKey);
  let owners = inputLocksByStorageKey.get(storageKey);
  if (locked) {
    if (!owners) {
      owners = new Map();
      inputLocksByStorageKey.set(storageKey, owners);
    }
    owners.set(owner, pluginId);
  } else {
    owners?.delete(owner);
    if (owners?.size === 0) inputLocksByStorageKey.delete(storageKey);
  }
  if (getComposerInputLock(storageKey) !== wasLocked) {
    inputLockListeners.notify(storageKey);
  }
}

function subscribeComposerInputLock(
  storageKey: string | null,
  listener: ComposerInputLockListener,
): () => void {
  if (storageKey === null) return () => {};
  return inputLockListeners.subscribe(storageKey, listener);
}

export function useComposerInputLock(storageKey: string | null): boolean {
  const subscribe = useCallback(
    (listener: ComposerInputLockListener) =>
      subscribeComposerInputLock(storageKey, listener),
    [storageKey],
  );
  const getSnapshot = useCallback(
    () => getComposerInputLock(storageKey),
    [storageKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

type ComposerDraftSource = Pick<
  PromptDraftController,
  "getCurrent" | "subscribe"
>;

const EMPTY_COMPOSER_DRAFT = emptyPromptDraftState();
const NO_COMPOSER_DRAFT_SOURCE: ComposerDraftSource = {
  getCurrent: () => EMPTY_COMPOSER_DRAFT,
  subscribe: () => () => {},
};

function useComposerDraftSource(
  composerHost: PluginComposerHost | null,
  routeDraft: PromptDraftController,
): ComposerDraftSource {
  const hostGetCurrent = composerHost?.getCurrent;
  const hostSubscribe = composerHost?.subscribeDraft;
  return useMemo(
    () =>
      hostGetCurrent !== undefined && hostSubscribe !== undefined
        ? { getCurrent: hostGetCurrent, subscribe: hostSubscribe }
        : routeDraft,
    [hostGetCurrent, hostSubscribe, routeDraft],
  );
}

function useFallbackComposerScope(
  hostScope: PluginComposerScope | undefined,
): PluginComposerScope {
  const { projectId, threadId } = useRouteState();
  const { data: routeThread } = useThread(threadId ?? "", {
    enabled: hostScope === undefined,
  });
  const environmentId = routeThread?.environmentId ?? null;
  return useMemo(() => {
    if (hostScope !== undefined) return hostScope;
    if (threadId === undefined || projectId === undefined) {
      return { kind: "new-thread", projectId: projectId ?? null };
    }
    return { kind: "thread", threadId, projectId, environmentId };
  }, [environmentId, hostScope, projectId, threadId]);
}

export function useComposerView(): ComposerView {
  const providedView = useOptionalPluginComposerView();
  const composerHost = usePluginComposerHost();
  const { projectId, threadId } = useRouteState();
  const routeScope: PromptDraftScope = useMemo(
    () =>
      threadId !== undefined && projectId !== undefined
        ? { kind: "thread", projectId, threadId }
        : { kind: "new-thread" },
    [projectId, threadId],
  );
  const routeDraft = usePromptDraftController(routeScope);
  const draftSource = useComposerDraftSource(composerHost, routeDraft);
  const draft = usePromptDraftSnapshot(
    providedView === undefined ? draftSource : NO_COMPOSER_DRAFT_SOURCE,
  );
  const scope = useFallbackComposerScope(
    providedView?.scope ?? composerHost?.scope,
  );
  const fallback = useMemo<ComposerView>(
    () => ({
      scope,
      layout: "expanded",
      draft: {
        text: draft.text,
        isEmpty: isPromptDraftEmpty(draft),
        attachmentCount: draft.attachments.length,
      },
      run: { isRunning: false, isSubmitting: false },
    }),
    [draft, scope],
  );
  return providedView ?? fallback;
}

export function useComposer(): PluginComposerApi {
  const pluginId = usePluginId();
  const slotOwnershipRegistry = useContext(PluginSlotOwnershipContext);
  const composerHost = usePluginComposerHost();
  const [readTracking] = useState(createComposerReadTracking);
  const { projectId, threadId } = useRouteState();
  const routeScope: PromptDraftScope = useMemo(
    () =>
      threadId !== undefined && projectId !== undefined
        ? { kind: "thread", projectId, threadId }
        : { kind: "new-thread" },
    [projectId, threadId],
  );
  const routeDraft = usePromptDraftController(routeScope);
  const draftSource = useComposerDraftSource(composerHost, routeDraft);
  const subscribeToReadDraft = useCallback(
    (onChange: () => void) =>
      draftSource.subscribe(() => {
        if (readTracking.draft) onChange();
      }),
    [draftSource, readTracking],
  );
  useSyncExternalStore(
    subscribeToReadDraft,
    draftSource.getCurrent,
    draftSource.getCurrent,
  );
  const subscribeSelection = composerHost?.subscribeSelection;
  const subscribeToReadSelection = useCallback(
    (onChange: () => void) =>
      subscribeSelection === undefined
        ? subscribeToNoComposerSelection()
        : subscribeSelection(() => {
            if (readTracking.selection) onChange();
          }),
    [readTracking, subscribeSelection],
  );
  const selectionSnapshot = useCallback(
    () => composerHost?.getSelection?.() ?? null,
    [composerHost],
  );
  useSyncExternalStore(
    subscribeToReadSelection,
    selectionSnapshot,
    getNoComposerSelection,
  );
  const textEffectKey = composerHost?.textEffectKey ?? routeDraft.storageKey;
  useComposerEditorBridge(textEffectKey);

  const scope = useFallbackComposerScope(composerHost?.scope);
  const scopeOwnershipKey = [
    pluginId,
    composerScopeIdentity(scope),
    textEffectKey,
  ].join("\u0000");
  const scopeOwnership = useMemo(
    () => createComposerScopeOwnership(scopeOwnershipKey),
    [scopeOwnershipKey],
  );
  const { visualStateOwner, visualStateOwnerOrder } = useMemo(
    () => ({
      visualStateOwner: Symbol(`${pluginId}:${scopeOwnershipKey}`),
      visualStateOwnerOrder: nextComposerVisualOwnerOrder(),
    }),
    [pluginId, scopeOwnershipKey],
  );
  const releaseVisualState = useCallback(() => {
    scopeOwnership.invalidate();
    setComposerTextEffect(textEffectKey, pluginId, null, visualStateOwner);
    setComposerInputLock(textEffectKey, pluginId, false, visualStateOwner);
  }, [pluginId, scopeOwnership, textEffectKey, visualStateOwner]);
  const registerVisualStateOwner = useCallback(() => {
    slotOwnershipRegistry?.register(visualStateOwner, releaseVisualState);
  }, [releaseVisualState, slotOwnershipRegistry, visualStateOwner]);
  const setTextEffect = useCallback(
    (effect: PluginComposerTextEffect | null) => {
      if (!scopeOwnership.isActive()) return;
      if (effect !== null) registerVisualStateOwner();
      setComposerTextEffect(
        textEffectKey,
        pluginId,
        effect,
        visualStateOwner,
        visualStateOwnerOrder,
      );
    },
    [
      pluginId,
      registerVisualStateOwner,
      scopeOwnership,
      textEffectKey,
      visualStateOwner,
      visualStateOwnerOrder,
    ],
  );
  const setInputLock = useCallback(
    (locked: boolean) => {
      if (!scopeOwnership.isActive()) return;
      if (locked) registerVisualStateOwner();
      setComposerInputLock(textEffectKey, pluginId, locked, visualStateOwner);
    },
    [
      pluginId,
      registerVisualStateOwner,
      scopeOwnership,
      textEffectKey,
      visualStateOwner,
    ],
  );
  useEffect(() => {
    scopeOwnership.activate();
    return () => {
      releaseVisualState();
      slotOwnershipRegistry?.unregister(visualStateOwner);
    };
  }, [
    releaseVisualState,
    scopeOwnership,
    slotOwnershipRegistry,
    visualStateOwner,
  ]);

  const [submissionSubscriptions] = useState(
    createComposerSubmissionSubscriptions,
  );
  useEffect(
    () => () => submissionSubscriptions.unsubscribeAll(),
    [submissionSubscriptions],
  );
  const onSubmitted = useCallback(
    (listener: () => void) => {
      const unsubscribe = subscribeComposerSubmitted(scope, listener);
      submissionSubscriptions.add(unsubscribe);
      return () => {
        unsubscribe();
        submissionSubscriptions.delete(unsubscribe);
      };
    },
    [scope, submissionSubscriptions],
  );

  const source = useMemo<ComposerSource>(
    () =>
      composerHost ?? {
        scope,
        textEffectKey: routeDraft.storageKey,
        getCurrent: routeDraft.getCurrent,
        setDraft: routeDraft.setDraft,
        focus: () => requestComposerFocus(routeDraft.storageKey),
      },
    [
      composerHost,
      routeDraft.getCurrent,
      routeDraft.setDraft,
      routeDraft.storageKey,
      scope,
    ],
  );
  const controller = useMemo(
    () =>
      composerHandleController(pluginId, source, {
        setTextEffect,
        setInputLock,
        onSubmitted,
      }),
    [onSubmitted, pluginId, setInputLock, setTextEffect, source],
  );
  const [binding, setBinding] = useState(() =>
    createComposerHandleBinding(textEffectKey, controller),
  );
  let currentBinding = binding;
  if (binding.key !== textEffectKey) {
    currentBinding = createComposerHandleBinding(textEffectKey, controller);
    setBinding(currentBinding);
  }
  currentBinding.update(controller);
  return useMemo(
    () => trackComposerReads(currentBinding.handle, readTracking),
    [currentBinding, readTracking],
  );
}

function createComposerDraftsStore(hosts: readonly PluginComposerHost[]) {
  let snapshot = hosts.map((host) => host.getCurrent());
  let selections = hosts.map((host) => host.getSelection?.() ?? null);
  return {
    subscribe(listener: () => void): () => void {
      const unsubscribes = hosts.flatMap((host) => [
        host.subscribeDraft(listener),
        ...(host.subscribeSelection === undefined
          ? []
          : [host.subscribeSelection(listener)]),
      ]);
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    getSnapshot() {
      const next = hosts.map((host) => host.getCurrent());
      const nextSelections = hosts.map((host) => host.getSelection?.() ?? null);
      if (
        next.some((draft, index) => draft !== snapshot[index]) ||
        nextSelections.some(
          (selection, index) => selection !== selections[index],
        )
      ) {
        snapshot = next;
        selections = nextSelections;
      }
      return snapshot;
    },
  };
}

export function useComposers(): readonly PluginComposerApi[] {
  const pluginId = usePluginId();
  const bridges = useSyncExternalStore(
    subscribeComposerEditorBridges,
    getComposerEditorBridges,
    getComposerEditorBridges,
  );
  const hosts = useMemo(
    () =>
      bridges
        .filter((bridge) => bridge.pluginCustomizable)
        .map((bridge) => bridge.host),
    [bridges],
  );
  const draftsStore = useMemo(() => createComposerDraftsStore(hosts), [hosts]);
  useSyncExternalStore(
    draftsStore.subscribe,
    draftsStore.getSnapshot,
    draftsStore.getSnapshot,
  );
  return useMemo(
    () => listedComposerHandles(pluginId, hosts),
    [hosts, pluginId],
  );
}

export function useActiveComposer(): PluginComposerApi | null {
  const pluginId = usePluginId();
  const active = useSyncExternalStore(
    subscribeActiveComposer,
    getActiveComposer,
    getActiveComposer,
  );
  const host = active?.host ?? null;
  usePluginComposerHostDraft(host);
  return useMemo(() => activeComposerHandle(pluginId, host), [host, pluginId]);
}

const rpcQueryHosts = new WeakMap<
  QueryClient,
  Map<string | null, RpcQueryHost>
>();

export { watchRpcStream } from "@get-bb/plugin-sdk/internal/rpc-query-host";
export function rpcQueryHostFor(
  pluginId: string | null,
  queryClient: QueryClient,
): RpcQueryHost {
  let hosts = rpcQueryHosts.get(queryClient);
  if (hosts === undefined) {
    hosts = new Map();
    rpcQueryHosts.set(queryClient, hosts);
  }
  const cached = hosts.get(pluginId);
  if (cached !== undefined) return cached;
  const host: RpcQueryHost = {
    pluginId,
    queryClient,
    call: (id, method, input, signal) =>
      callPluginRpc(fetch, id, method, input, signal),
    watch: (id, method, read) => {
      const target = {
        kind: "plugin-read",
        pluginId: id,
        method,
        read,
      } as const;
      wsManager.subscribe(target);
      return () => wsManager.unsubscribe(target);
    },
    subscribe: (id) => {
      const target = { kind: "plugin", pluginId: id } as const;
      wsManager.subscribe(target);
      return () => wsManager.unsubscribe(target);
    },
  };
  hosts.set(pluginId, host);
  return host;
}

export const {
  experimental_useRpcQuery,
  experimental_useRpcKeyedQuery,
  experimental_useRpcMutation,
  experimental_useRpcRefresh,
} = createRpcQueryHooks(() =>
  rpcQueryHostFor(useCurrentPluginId(), useQueryClient()),
);
