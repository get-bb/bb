import { useEffect, useRef } from "react";

export function workspaceMutationRefreshToken(
  resourceKey: string,
  mutationId: string | null,
): string | null {
  return mutationId === null ? null : `${resourceKey}\u0000${mutationId}`;
}

/**
 * Refreshes once per mutation and resource. Disabled mutations stay pending,
 * which lets an editable file catch up after its local save finishes.
 *
 * do-code: `loadingAfresh` is Do Code's, and what follows is about it.
 * `loadingAfresh`: the resource is being asked for right now for the first time, with nothing
 * older on show. When the resource has only just come to this component (it mounted, or its
 * resource changed) that first load already holds the mutation it arrived with, so no second
 * one is asked for: a refresh there would end the first read and send the same one again.
 */
export function useWorkspaceMutationRefresh(input: {
  readonly enabled?: boolean;
  readonly loadingAfresh?: boolean; // do-code
  readonly mutationId: string | null;
  readonly refresh: () => void;
  readonly resourceKey: string;
}): void {
  const {
    enabled = true,
    loadingAfresh = false,
    mutationId,
    refresh,
    resourceKey,
  } = input;
  const handledTokenRef = useRef<string | null>(null);
  const seenResourceKeyRef = useRef<string | null>(null); // do-code

  useEffect(() => {
    if (!enabled) return;
    // do-code: whether the resource has only just come to this component.
    const arrived = seenResourceKeyRef.current !== resourceKey;
    seenResourceKeyRef.current = resourceKey;
    const token = workspaceMutationRefreshToken(resourceKey, mutationId);
    if (token === null || token === handledTokenRef.current) return;
    handledTokenRef.current = token;
    if (arrived && loadingAfresh) return; // do-code: its first load holds this mutation
    refresh();
    // do-code: a change of `loadingAfresh` alone runs this again and asks for nothing, since
    // its token was handled already.
  }, [enabled, loadingAfresh, mutationId, refresh, resourceKey]);
}
