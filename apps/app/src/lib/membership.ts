import { useSyncExternalStore } from "react";

let member = false;
const listeners = new Set<() => void>();

export function setMembership(next: boolean): void {
  if (next === member) return;
  member = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether somebody other than the owner of this bb uses this window. */
export function useIsMember(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => member,
    () => false,
  );
}
