import {
  QueryObserver,
  type QueryClient,
  type QueryObserverOptions,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  AppHosts,
  AppProjects,
  AppEnvironments,
  AppResource,
  Observable,
  ResourceSnapshot,
} from "@get-bb/plugin-sdk/next";
import type { RealtimeSubscriptionTarget } from "@bb/server-contract";
import { environmentQueryOptions } from "@/hooks/queries/environment-queries";
import { hostsQueryOptions } from "@/hooks/queries/host-queries";
import { projectsQueryKey } from "@/hooks/queries/query-keys";
import { BbHttpError, sdk } from "./sdk";
import { wsManager } from "./ws";

type Listener = () => void;
const loading = { status: "loading", data: null } as const;
const missing = { status: "notFound", data: null } as const;
const failed = { status: "error", data: null } as const;

function resources<D, T extends object, K extends QueryKey>(
  client: QueryClient,
  signal: AbortSignal,
  options: (
    id: string,
  ) => QueryObserverOptions<D, Error, D, D, K> & { queryKey: K },
  target: (id: string) => RealtimeSubscriptionTarget,
  select: (data: D, id: string) => T | undefined,
) {
  type Snapshot = ResourceSnapshot<T>;
  type Source = Observable<Snapshot>;
  const active = new Map<string, Source>();
  const snapshots = new WeakMap<T, Snapshot>();
  function observe(id: string): Source {
    const current = active.get(id);
    if (current) return current;
    const query = options(id);
    const watch = target(id);
    const listeners = new Set<Listener>();
    let observer: QueryObserver<D, Error, D, D, K> | undefined;
    function getSnapshot(): Snapshot {
      if (signal.aborted) return loading;
      const state = client.getQueryState<D>(query.queryKey);
      if (state?.data === undefined) {
        if (!state?.error) return loading;
        return state.error instanceof BbHttpError && state.error.status === 404
          ? missing
          : failed;
      }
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
      active.delete(id);
      listeners.clear();
      observer?.destroy();
      observer = undefined;
      wsManager.unsubscribe(watch);
    }
    function start() {
      observer = new QueryObserver(client, query);
      active.set(id, source);
      signal.addEventListener("abort", stop, { once: true });
      let last = getSnapshot();
      try {
        wsManager.subscribe(watch);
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
        const shared = active.get(id);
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
  }
  return {
    byId(id: string): AppResource<T> {
      if (typeof id !== "string" || !id.trim())
        throw new TypeError("Expected a resource id");
      return { id, observe: () => observe(id) };
    },
  };
}

export function createAppResources(client: QueryClient, signal: AbortSignal) {
  return {
    "@bb/projects": resources(
      client,
      signal,
      () => ({
        queryKey: projectsQueryKey(),
        queryFn: ({ signal }) =>
          sdk.projects.list({ includePersonal: true, signal }),
      }),
      () => ({ kind: "project-list" }),
      (projects, id) => projects.find((project) => project.id === id),
    ) satisfies AppProjects,
    "@bb/environments": resources(
      client,
      signal,
      (id) => ({ ...environmentQueryOptions(id), staleTime: 5_000 }),
      (environmentId) => ({ kind: "environment-detail", environmentId }),
      (env) => env,
    ) satisfies AppEnvironments,
    "@bb/hosts": resources(
      client,
      signal,
      () => ({ ...hostsQueryOptions(false), staleTime: 60_000 }),
      () => ({ kind: "host-list" }),
      (hosts, id) => hosts.find((host) => host.id === id),
    ) satisfies AppHosts,
  };
}
