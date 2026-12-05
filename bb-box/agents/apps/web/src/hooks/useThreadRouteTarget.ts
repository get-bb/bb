import type { ScopedThreadRef } from "@bb-box/agents-shared/types";
import { useParams } from "@tanstack/react-router";

import {
  resolveThreadRouteRef,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "../threadRoutes";

// The router re-runs selectors on every store update (preloads, location state,
// same-route navigations) and compares with ===. Selecting the string params keeps
// those updates from reaching consumers; the target is then built once per id change.
export function useThreadRouteTarget(): ThreadRouteTarget | null {
  const threadId = useParams({
    strict: false,
    select: (params) => params.threadId,
  });
  const draftId = useParams({
    strict: false,
    select: (params) => params.draftId,
  });
  return resolveThreadRouteTarget({ threadId, draftId });
}

export function useThreadRouteRef(): ScopedThreadRef | null {
  const threadId = useParams({
    strict: false,
    select: (params) => params.threadId,
  });
  return resolveThreadRouteRef({ threadId });
}
