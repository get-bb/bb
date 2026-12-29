import { useSyncExternalStore } from "react";
import type { Place } from "./people";

const listeners = new Set<() => void>();
/** The questions that agents wait for, instead of a place to share. */
export const QUESTIONS = "questions";
type Shown = Place | typeof QUESTIONS | null;
let shown: Shown = null;

function show(next: Shown): void {
  shown = next;
  for (const listener of listeners) listener();
}

export const openShare = (place: Place): void => show(place);
export const openQuestions = (): void => show(QUESTIONS);
export const closeShare = (): void => show(null);

export function useShareDialog(): Shown {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
  );
}
