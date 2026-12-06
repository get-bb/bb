import { useMediaQuery } from "./use-media-query.js";

export const POINTER_COARSE_QUERY = "(pointer: coarse)";

export const COMPACT_POINTER_COARSE_QUERY =
  "(max-width: 767px) and (pointer: coarse)";

export function usePointerCoarse(): boolean {
  return useMediaQuery(POINTER_COARSE_QUERY);
}

export function useCompactPointerCoarse(): boolean {
  return useMediaQuery(COMPACT_POINTER_COARSE_QUERY);
}
