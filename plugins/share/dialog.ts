import { useSyncExternalStore } from "react";
import type { Place } from "./people";

const listeners = new Set<() => void>();
let shown: Place | null = null;

function show(next: Place | null): void {
  shown = next;
  for (const listener of listeners) listener();
}

export const openShare = (place: Place): void => show(place);
export const closeShare = (): void => show(null);

export function useShareDialog(): Place | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
}
