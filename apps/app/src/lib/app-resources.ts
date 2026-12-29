import {
  hashKey,
  QueryObserver,
  queryOptions,
  type QueryClient,
  type QueryObserverOptions,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  AppPreferences,
  AppSystem,
  AppTerminals,
  AppSidebar,
  AppDialogs,
  WorkspaceSnapshot,
  AppProviders,
  AppHosts,
  AppProjects,
  AppEnvironments,
  Observable,
  ResourceSnapshot,
} from "@get-bb/plugin-sdk/next";
import type { RealtimeSubscriptionTarget } from "@bb/server-contract";
import { environmentQueryOptions } from "@/hooks/queries/environment-queries";
import { hostsQueryOptions } from "@/hooks/queries/host-queries";
import { newestSession } from "@/hooks/cache-owners/terminal-cache-owner";
import {
  terminalSessionQueryKey,
  projectsQueryKey,
} from "@/hooks/queries/query-keys";
import {
  uiPreferencesQueryOptions,
  systemConfigQueryOptions,
  systemProviderCatalogQueryOptions,
  selectProviderDirectory,
  liveSystemExecutionOptionsQueryOptions,
  systemProviderStatesQueryOptions,
} from "@/hooks/queries/system-queries";
import { BbHttpError, sdk } from "./sdk";
import { threadTabsQueryOptions } from "@/hooks/queries/thread-tabs-query";
import { getDefaultStore } from "jotai";
import { splitLayoutAtom } from "./split-layout/atoms";
import { sidebarNavigationOptions } from "@/hooks/queries/sidebar-navigation-query";
import { localHostStatusAtom } from "./system-config-atoms";
import { listPanes } from "./split-layout/ops";
import { wsManager } from "./ws";

type Listener = () => void;
const loading = { status: "loading", data: null } as const;
const missing = { status: "notFound", data: null } as const;
const failures = new WeakMap<Error, ResourceSnapshot<never>>();
function failed(error: Error) {
  let snapshot = failures.get(error);
  if (!snapshot) {
    snapshot = { status: "error", data: null, error };
    failures.set(error, snapshot);
  }
  return snapshot;
}

function resources<D extends object, T extends object, K extends QueryKey>(
  client: QueryClient,
  signal: AbortSignal,
  options: (
    id: string,
  ) => QueryObserverOptions<D, Error, D, D, K> & { queryKey: K },
  target: (id: string) => RealtimeSubscriptionTarget,
  select: (data: D, id: string) => T | undefined,
) {
  const observe = observations(client, signal, select);
  function read(id: string) {
    checkId(id);
    return observe(id, options(id), target(id));
  }
  return {
    observe: read,
    byId(id: string) {
      checkId(id);
      return { id, observe: () => read(id) };
    },
  };
}
function checkId(id: string) {
  if (typeof id !== "string" || !id.trim())
    throw new TypeError("Expected a resource id");
}
function observations<D extends object, T extends object>(
  client: QueryClient,
  signal: AbortSignal,
  select: (data: D, id: string) => T | undefined,
) {
  type Snapshot = ResourceSnapshot<T>;
  type Source = Observable<Snapshot>;
  const active = new Map<string, Source>();
  const snapshots = new WeakMap<T, Snapshot>();
  return function observe<K extends QueryKey>(
    id: string,
    query: QueryObserverOptions<D, Error, D, D, K> & { queryKey: K },
    watch?: RealtimeSubscriptionTarget | RealtimeSubscriptionTarget[],
  ): Source {
    const watches = watch ? (Array.isArray(watch) ? watch : [watch]) : [];
    const key = hashKey([id, query.queryKey]);
    const current = active.get(key);
    if (current) return current;
    const listeners = new Set<Listener>();
    let observer: QueryObserver<D, Error, D, D, K> | undefined;
    function getSnapshot(): Snapshot {
      if (signal.aborted) return loading;
      const state = client.getQueryState<D>(query.queryKey);
      if (state?.error instanceof BbHttpError && state.error.status === 404)
        return missing;
      if (state?.data === undefined)
        return state?.error ? failed(state.error) : loading;
      const data = select(state.data, id);
      if (!data) return missing;
      let value = snapshots.get(data);
      if (!value) {
        value = { status: "ready", data };
        snapshots.set(data, value);
      }
      return value;
    }
    function stop() {
      signal.removeEventListener("abort", stop);
      active.delete(key);
      listeners.clear();
      observer?.destroy();
      observer = undefined;
      for (const target of watches) wsManager.unsubscribe(target);
    }
    function start() {
      observer = new QueryObserver(client, query);
      active.set(key, source);
      signal.addEventListener("abort", stop, { once: true });
      let last = getSnapshot();
      try {
        for (const target of watches) wsManager.subscribe(target);
        observer.subscribe(() => {
          const next = getSnapshot();
          if (next === last) return;
          last = next;
          for (const entry of [...listeners]) {
            if (!listeners.has(entry)) continue;
            try {
              entry();
            } catch (error) {
              console.error("Resource listener failed", error);
            }
          }
        });
      } catch (error) {
        stop();
        throw error;
      }
    }
    const source: Source = {
      getSnapshot,
      subscribe(listener) {
        if (signal.aborted) return () => {};
        const shared = active.get(key);
        if (shared && shared !== source) return shared.subscribe(listener);
        const entry = () => listener();
        listeners.add(entry);
        if (listeners.size === 1) start();
        return () => {
          if (listeners.delete(entry) && !listeners.size) stop();
        };
      },
    };
    return source;
  };
}
export function providerResources(
  client: QueryClient,
  signal: AbortSignal,
): AppProviders {
  type Catalog = Parameters<typeof selectProviderDirectory>[0];
  const lists = new WeakMap<
    Catalog,
    ReturnType<typeof selectProviderDirectory>
  >();
  const directory = observations(client, signal, (catalog: Catalog) => {
    let list = lists.get(catalog);
    if (!list) {
      list = selectProviderDirectory(catalog);
      lists.set(catalog, list);
    }
    return list;
  });
  const system = { kind: "system" } as const;
  const models = observations(
    client,
    signal,
    (data: Awaited<ReturnType<typeof sdk.providers.models>>) => data,
  );
  const state = observations(
    client,
    signal,
    (data: Awaited<ReturnType<typeof sdk.system.providerStates>>, id) =>
      data.providers.find((p) => p.providerId === id),
  );
  const usage = observations(
    client,
    signal,
    (data: Awaited<ReturnType<typeof sdk.system.usageLimits>>) => data,
  );
  const providers: AppProviders = {
    observe: () =>
      directory("directory", systemProviderCatalogQueryOptions(), system),
    models(id, route) {
      checkId(id);
      return models(
        id,
        liveSystemExecutionOptionsQueryOptions({ ...route, providerId: id }),
        system,
      );
    },
    state(id, route) {
      checkId(id);
      return state(id, systemProviderStatesQueryOptions(route));
    },
    usage(id, { hostId }: { hostId?: string } = {}) {
      checkId(id);
      return usage(
        id,
        queryOptions({
          queryKey: ["system-provider-usage", id, hostId ?? null],
          queryFn: ({ signal }) =>
            sdk.system.usageLimits({ providerId: id, hostId, signal }),
          staleTime: 60000,
        }),
      );
    },
  };
  const compatible = {
    ...providers,
    byId(id: string) {
      checkId(id);
      return {
        id,
        models: (route?: Parameters<AppProviders["models"]>[1]) => ({
          observe: () => providers.models(id, route),
        }),
        state: (route?: Parameters<AppProviders["state"]>[1]) => ({
          observe: () => providers.state(id, route),
        }),
        usage: (route?: Parameters<AppProviders["usage"]>[1]) => ({
          observe: () => providers.usage(id, route),
        }),
      };
    },
  };
  return compatible;
}

function directory<D extends object, K extends QueryKey>(
  client: QueryClient,
  signal: AbortSignal,
  query: QueryObserverOptions<D, Error, D, D, K> & { queryKey: K },
  target: RealtimeSubscriptionTarget,
) {
  const read = observations(client, signal, (data: D) => data);
  return { observe: () => read("directory", query, target) };
}
function listed<T extends { id: string }, K extends QueryKey>(
  client: QueryClient,
  signal: AbortSignal,
  query: QueryObserverOptions<T[], Error, T[], T[], K> & { queryKey: K },
  target: RealtimeSubscriptionTarget,
) {
  const all = directory(client, signal, query, target);
  const one = resources(
    client,
    signal,
    () => query,
    () => target,
    (rows, id) => rows.find((row) => row.id === id),
  );
  function observe(): ReturnType<typeof all.observe>;
  function observe(id: string): ReturnType<typeof one.observe>;
  function observe(id?: string) {
    return id === undefined ? all.observe() : one.observe(id);
  }
  return { ...one, observe };
}
export function createAppResources(client: QueryClient, signal: AbortSignal) {
  const hosts = { ...hostsQueryOptions(false), staleTime: 60000 };
  const projects = {
    queryKey: projectsQueryKey(),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      sdk.projects.list({ includePersonal: true, signal }),
  };
  return {
    "@bb/preferences": directory(client, signal, uiPreferencesQueryOptions(), {
      kind: "system",
    }) satisfies AppPreferences,
    "@bb/system": directory(client, signal, systemConfigQueryOptions(), {
      kind: "system",
    }) satisfies AppSystem,
    "@bb/terminals": terminalResources(client, signal),
    "@bb/sidebar": sidebarService(client, signal),
    "@bb/dialogs": dialogService(signal),
    "@bb/providers": providerResources(client, signal),
    "@bb/projects": listed(client, signal, projects, {
      kind: "project-list",
    }) satisfies AppProjects,
    "@bb/environments": resources(
      client,
      signal,
      (id) => ({ ...environmentQueryOptions(id), staleTime: 5_000 }),
      (environmentId) => ({ kind: "environment-detail", environmentId }),
      (env) => env,
    ) satisfies AppEnvironments,
    "@bb/hosts": listed(client, signal, hosts, {
      kind: "host-list",
    }) satisfies AppHosts,
  };
}

export function createAppWorkspace(
  client: QueryClient,
  signal: AbortSignal,
  store = getDefaultStore(),
) {
  const tabs = resources(
    client,
    signal,
    (id) => threadTabsQueryOptions(client, id),
    (threadId) => ({ kind: "thread-detail", threadId }),
    (data) => data,
  );
  const empty: WorkspaceSnapshot = { focusedPaneId: null, panes: [] };
  let previous: ReturnType<typeof layout> | undefined;
  function layout() {
    return store.get(splitLayoutAtom);
  }
  let snapshot = empty;
  const view: Observable<WorkspaceSnapshot> = {
    getSnapshot() {
      if (signal.aborted) return empty;
      const current = layout();
      if (current !== previous) {
        previous = current;
        snapshot = current
          ? {
              focusedPaneId: current.focusedPaneId,
              panes: listPanes(current.root).map(({ paneId, content }) => ({
                id: paneId,
                kind: content.kind,
                threadId: content.kind === "thread" ? content.threadId : null,
              })),
            }
          : empty;
      }
      return snapshot;
    },
    subscribe(listener) {
      if (signal.aborted) return () => {};
      const off = store.sub(splitLayoutAtom, listener);
      function stop() {
        signal.removeEventListener("abort", stop);
        off();
      }
      signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
  };
  return { observe: () => view, tabs: tabs.byId };
}

function terminalResources(
  client: QueryClient,
  signal: AbortSignal,
): AppTerminals {
  type Session = Awaited<ReturnType<typeof sdk.terminals.get>>;
  const observe = observations(client, signal, (data: Session) => data);
  const sessions: AppTerminals = {
    observe(terminalId) {
      checkId(terminalId);
      const key = terminalSessionQueryKey(terminalId);
      return observe(terminalId, {
        queryKey: key,
        queryFn: async ({ signal }) => {
          const session = await sdk.terminals.get({ terminalId, signal });
          return newestSession(client.getQueryData<Session>(key), session);
        },
        retry: false,
        refetchInterval: 5000,
      });
    },
    async output(terminalId, options) {
      checkId(terminalId);
      const scope = options?.signal
        ? AbortSignal.any([options.signal, signal])
        : signal;
      scope.throwIfAborted();
      return sdk.terminals.output({ ...options, terminalId, signal: scope });
    },
  };
  const compatible = {
    ...sessions,
    byId(id: string) {
      checkId(id);
      return {
        id,
        observe: () => sessions.observe(id),
        output: (opts?: Parameters<AppTerminals["output"]>[1]) =>
          sessions.output(id, opts),
      };
    },
  };
  return compatible;
}
function sidebarService(client: QueryClient, signal: AbortSignal): AppSidebar {
  const observe = observations(
    client,
    signal,
    (data: Awaited<ReturnType<typeof sdk.projects.sidebarBootstrap>>) => data,
  );
  return {
    observe: () =>
      observe("full", sidebarNavigationOptions(), [
        { kind: "project-list" },
        { kind: "environment-list" },
        { kind: "thread-list" },
        { kind: "host-list" },
      ]),
  };
}
export function dialogService(
  lifetime: AbortSignal,
  store = getDefaultStore(),
): AppDialogs {
  return {
    async pickFolder({ hostId, signal: caller }) {
      const signal = caller ? AbortSignal.any([caller, lifetime]) : lifetime;
      signal.throwIfAborted();
      const status = await store.get(localHostStatusAtom),
        clientHostId = status?.hostId;
      signal.throwIfAborted();
      if (
        !clientHostId ||
        hostId !== clientHostId ||
        !status?.supportsNativeFolderPicker
      )
        throw new Error("Native folder picker unavailable on this host");
      return sdk.hosts.pickFolder({ hostId, clientHostId, signal });
    },
  };
}
