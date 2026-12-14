import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import type {
  AppThreads,
  Observable,
  ThreadSnapshot,
} from "@get-bb/plugin-sdk/next";
import { threadQueryOptions } from "@/hooks/queries/thread-queries";
import { wsManager } from "@/lib/ws";
import { sidebarThreadEntriesStoreFor } from "./sidebar-thread-entries";
import { threadReadSource, threadSnapshot } from "./thread-state";

type Source = Observable<ThreadSnapshot>;
type Listener = () => void;

export function createAppThreads(
  client: QueryClient,
  signal: AbortSignal,
): AppThreads {
  const active = new Map<string, Source>();
  const store = sidebarThreadEntriesStoreFor(client);
  const loading: ThreadSnapshot = { status: "loading", thread: null };
  function observe(id: string): Source {
    const current = active.get(id);
    if (current) return current;
    const read = threadReadSource(store, client, id);
    const listeners = new Set<Listener>();
    const target = { kind: "thread-detail" as const, threadId: id };
    let releaseDetail: (() => void) | undefined;
    let releaseEntry: (() => void) | undefined;
    let releaseRead: (() => void) | undefined;
    function syncDetail() {
      if (!listeners.size || store.get(id)) {
        releaseDetail?.();
        releaseDetail = undefined;
        return;
      }
      if (releaseDetail) return;
      const observer = new QueryObserver(
        client,
        threadQueryOptions(client, id),
      );
      wsManager.subscribe(target);
      releaseDetail = () => {
        observer.destroy();
        wsManager.unsubscribe(target);
      };
      observer.subscribe(() => {});
    }
    function stop() {
      signal.removeEventListener("abort", stop);
      listeners.clear();
      active.delete(id);
      releaseEntry?.();
      releaseRead?.();
      syncDetail();
    }
    function publish() {
      for (const listener of [...listeners]) {
        if (!listeners.has(listener)) continue;
        try {
          listener();
        } catch (error) {
          console.error("App thread listener failed", error);
        }
      }
    }
    const source: Source = {
      getSnapshot() {
        if (signal.aborted) return loading;
        const shared = active.get(id);
        if (shared && shared !== source) return shared.getSnapshot();
        return threadSnapshot(read.getSnapshot());
      },
      subscribe(listener) {
        if (signal.aborted) return () => {};
        const shared = active.get(id);
        if (shared && shared !== source) return shared.subscribe(listener);
        const entry = () => listener();
        listeners.add(entry);
        if (listeners.size === 1) {
          active.set(id, source);
          signal.addEventListener("abort", stop, { once: true });
          releaseEntry = store.subscribe(id, syncDetail);
          releaseRead = read.subscribe(publish);
          try {
            syncDetail();
          } catch (error) {
            stop();
            throw error;
          }
        }
        return () => {
          if (listeners.delete(entry) && !listeners.size) stop();
        };
      },
    };
    return source;
  }
  const threads = {
    observe(id: string) {
      if (typeof id !== "string" || !id.trim())
        throw new TypeError("Expected a thread id");
      return observe(id);
    },
    byId(id: string) {
      if (typeof id !== "string" || !id.trim())
        throw new TypeError("Expected a thread id");
      return { id, observe: () => observe(id) };
    },
  };
  return threads;
}
