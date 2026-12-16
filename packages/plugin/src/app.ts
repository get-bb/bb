import { useSyncExternalStore } from "react";
import type { Observation, Snapshot } from "./observations.js";
export type { Observation, Snapshot } from "./observations.js";

export function useObserve<T>(source: Observation<T>): Snapshot<T> {
  return useSyncExternalStore(source.subscribe, source.getSnapshot);
}
