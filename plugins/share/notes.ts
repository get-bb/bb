import { useSyncExternalStore } from "react";

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();

function set(threadId: string, text: string | null): void {
  if (text === null) drafts.delete(threadId);
  else drafts.set(threadId, text);
  for (const listener of listeners) listener();
}

export const writeDraft = (threadId: string, text: string): void =>
  set(threadId, text);
export const closeNote = (threadId: string): void => set(threadId, null);
export function toggleNote(threadId: string): void {
  set(threadId, drafts.has(threadId) ? null : "");
}

export function useDraft(threadId: string | null): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (threadId === null ? null : (drafts.get(threadId) ?? null)),
  );
}
