import { useEffect, useSyncExternalStore } from "react";
import type { PluginMessageActionSlot } from "./plugin-slots";

export function messageActionSlotKey(slot: PluginMessageActionSlot): string {
  return `${slot.pluginId}/${slot.id}/${slot.generation}`;
}

function createStore<Snapshot>(read: () => Snapshot) {
  const listeners = new Set<() => void>();
  let snapshot = read();
  let queued = false;
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    changed(): void {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        snapshot = read();
        for (const listener of listeners) listener();
      });
    },
  };
}

const threadCounts = new Map<string, number>();
const threadIdsStore = createStore((): readonly string[] =>
  [...threadCounts.keys()].sort(),
);

export function useMessageActionThreadIds(): readonly string[] {
  return useSyncExternalStore(
    threadIdsStore.subscribe,
    threadIdsStore.getSnapshot,
    threadIdsStore.getSnapshot,
  );
}

export function useRetainMessageActionThread(
  threadId: string | null,
  retain: boolean,
): void {
  useEffect(() => {
    if (threadId === null || !retain) return undefined;
    const count = threadCounts.get(threadId) ?? 0;
    threadCounts.set(threadId, count + 1);
    if (count === 0) threadIdsStore.changed();
    return () => {
      const current = threadCounts.get(threadId) ?? 0;
      if (current > 1) {
        threadCounts.set(threadId, current - 1);
        return;
      }
      threadCounts.delete(threadId);
      threadIdsStore.changed();
    };
  }, [retain, threadId]);
}

export type MessageActionData = ReadonlyMap<string, { data: unknown }>;

const collectedData = new Map<string, { data: unknown }>();
const collectedStore = createStore(
  (): MessageActionData => new Map(collectedData),
);

export function useMessageActionData(): MessageActionData {
  return useSyncExternalStore(
    collectedStore.subscribe,
    collectedStore.getSnapshot,
    collectedStore.getSnapshot,
  );
}

export function publishMessageActionData(key: string, data: unknown): void {
  const current = collectedData.get(key);
  if (current !== undefined && Object.is(current.data, data)) return;
  collectedData.set(key, { data });
  collectedStore.changed();
}

export function dropMessageActionData(key: string): void {
  if (!collectedData.delete(key)) return;
  collectedStore.changed();
}
