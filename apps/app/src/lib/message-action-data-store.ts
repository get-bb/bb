import { useSyncExternalStore } from "react";
import type { PluginMessageActionSlot } from "./plugin-slots";

export function messageActionSlotKey(slot: PluginMessageActionSlot): string {
  return `${slot.pluginId}/${slot.id}/${slot.generation}`;
}

export type MessageActionData = ReadonlyMap<string, { data: unknown }>;

const listeners = new Set<() => void>();
const collectedData = new Map<string, { data: unknown }>();
let snapshot: MessageActionData = new Map();
let queued = false;

function changed(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    snapshot = new Map(collectedData);
    for (const listener of listeners) listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): MessageActionData {
  return snapshot;
}

export function useMessageActionData(): MessageActionData {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function publishMessageActionData(key: string, data: unknown): void {
  const current = collectedData.get(key);
  if (current !== undefined && Object.is(current.data, data)) return;
  collectedData.set(key, { data });
  changed();
}

export function dropMessageActionData(key: string): void {
  if (!collectedData.delete(key)) return;
  changed();
}
