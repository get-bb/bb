import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

export interface Live<T> {
  readonly value?: T;
  readonly error?: string;
}
interface Entry {
  read(): Promise<unknown>;
  current: Live<unknown>;
  run: number;
  readonly listeners: Set<() => void>;
}

const nothing: Live<never> = {};
const entries = new Map<string, Entry>();

export function messageOf(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason);
  return text.replace(/^HTTP \d{3}: /u, "");
}

async function load(entry: Entry): Promise<void> {
  entry.run += 1;
  const { run } = entry;
  let next: Live<unknown>;
  try {
    next = { value: await entry.read() };
  } catch (reason) {
    next = { ...entry.current, error: messageOf(reason) };
  }
  if (run !== entry.run) return;
  entry.current = next;
  for (const listener of entry.listeners) listener();
}

export function refreshLive(): void {
  for (const entry of entries.values()) void load(entry);
}

export function useLive<T>(
  key: string | null,
  read: () => Promise<T>,
): Live<T> {
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  const subscribe = useCallback(
    (listener: () => void) => {
      if (key === null) return () => {};
      let entry = entries.get(key);
      if (entry === undefined) {
        const readThisKey = latest.current;
        entry = {
          read: readThisKey,
          current: nothing,
          run: 0,
          listeners: new Set(),
        };
        entries.set(key, entry);
        void load(entry);
      }
      const shown = entry;
      shown.listeners.add(listener);
      return () => {
        shown.listeners.delete(listener);
        if (shown.listeners.size === 0) entries.delete(key);
      };
    },
    [key],
  );
  return useSyncExternalStore(subscribe, () =>
    key === null ? nothing : (entries.get(key)?.current ?? nothing),
  ) as Live<T>;
}
