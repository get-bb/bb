import { useCallback, useSyncExternalStore } from "react";

export interface Live<T> {
  readonly value?: T;
  readonly error?: string;
}
interface Entry {
  read(): Promise<unknown>;
  current: Live<unknown>;
  /** Counts the reads, so that a slow old one never wins. */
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

/** Read everything that is on screen again. */
export function refreshLive(): void {
  for (const entry of entries.values()) void load(entry);
}

/** One read for everyone who shows the same key. A null key reads nothing. */
export function useLive<T>(
  key: string | null,
  read: () => Promise<T>,
): Live<T> {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (key === null) return () => {};
      let entry = entries.get(key);
      if (entry === undefined) {
        entry = { read, current: nothing, run: 0, listeners: new Set() };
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
    // The key says everything about what `read` returns.
    [key],
  );
  return useSyncExternalStore(subscribe, () =>
    key === null ? nothing : (entries.get(key)?.current ?? nothing),
  ) as Live<T>;
}
