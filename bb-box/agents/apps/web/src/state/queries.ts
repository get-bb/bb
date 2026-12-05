import { useAtomValue } from "@effect/atom-react";
import { type ComposerPathSearchTarget } from "~/model/state/threads";
import type { PlaceEntry } from "@bb-box/agents-client/panels";
import type { ThreadId, TurnItemId } from "@bb-box/agents-shared/types";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import { useFilesystemReadAccess } from "./filesystem";
import { projectEnvironment } from "./projects";
import { useEnvironmentQuery } from "./query";
import {
  threadSearchResultsAtom,
  type ThreadSearchMatch,
} from "./threadSearch";
import { wholeThreadItem } from "./threadViews";

const PROJECT_PATH_SEARCH_DEBOUNCE_MS = 120;
const COMPOSER_PATH_SEARCH_LIMIT = 80;
const THREAD_SEARCH_DEBOUNCE_MS = 200;
const EMPTY_PROJECT_ENTRIES: ReadonlyArray<PlaceEntry> = [];
const EMPTY_THREAD_SEARCH_MATCHES: ReadonlyArray<ThreadSearchMatch> =
  Object.freeze([]);
const EMPTY_THREAD_SEARCH_ATOM = Atom.make({
  matches: EMPTY_THREAD_SEARCH_MATCHES,
  isLoading: false,
}).pipe(Atom.withLabel("web:thread-search:empty"));

export function useDebouncedValue<A>(value: A, delayMs: number): A {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [delayMs, value]);

  return debounced;
}

/** Searches while the server is connected. */
export function useThreadSearch(
  connected: boolean,
  query: string,
): {
  readonly matches: ReadonlyArray<ThreadSearchMatch>;
  readonly query: string;
  readonly isPending: boolean;
} {
  const normalizedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(
    normalizedQuery,
    THREAD_SEARCH_DEBOUNCE_MS,
  );
  const canSearch = connected && normalizedQuery.length >= 2;
  const settledQuery =
    canSearch && normalizedQuery === debouncedQuery ? debouncedQuery : null;
  const result = useAtomValue(
    settledQuery === null
      ? EMPTY_THREAD_SEARCH_ATOM
      : threadSearchResultsAtom(settledQuery),
  );
  const isDebouncing = canSearch && normalizedQuery !== debouncedQuery;
  return {
    matches: isDebouncing ? EMPTY_THREAD_SEARCH_MATCHES : result.matches,
    query: settledQuery ?? "",
    isPending: canSearch && (isDebouncing || result.isLoading),
  };
}

type ProjectPathSearchTarget = ComposerPathSearchTarget & {
  readonly kind?: PlaceEntry["kind"] | undefined;
  readonly imageOnly?: boolean | undefined;
};

export function areProjectPathSearchTargetsEqual(
  left: ProjectPathSearchTarget,
  right: ProjectPathSearchTarget,
): boolean {
  return (
    left.cwd === right.cwd &&
    left.query === right.query &&
    left.kind === right.kind &&
    left.imageOnly === right.imageOnly
  );
}

export function useProjectPathSearch(
  target: ProjectPathSearchTarget,
  limit: number,
  options?: { readonly allowEmptyQuery?: boolean },
) {
  const allowEmptyQuery = options?.allowEmptyQuery === true;
  const normalizedTarget = {
    cwd: target.cwd,
    query: target.query == null ? null : target.query.trim(),
    kind: target.kind,
    imageOnly: target.imageOnly,
  };
  const debouncedTarget = useDebouncedValue(
    normalizedTarget,
    PROJECT_PATH_SEARCH_DEBOUNCE_MS,
  );
  const fileAccess = useFilesystemReadAccess();
  const { canReadFiles } = fileAccess;
  const searchTarget =
    debouncedTarget.cwd !== null &&
    debouncedTarget.query !== null &&
    (allowEmptyQuery || debouncedTarget.query.length > 0)
      ? {
          cwd: debouncedTarget.cwd,
          query: debouncedTarget.query,
          limit,
          ...(debouncedTarget.kind ? { kind: debouncedTarget.kind } : {}),
          ...(debouncedTarget.imageOnly ? { imageOnly: true } : {}),
        }
      : null;
  const result = useEnvironmentQuery(
    canReadFiles && searchTarget !== null
      ? projectEnvironment.searchEntries(searchTarget)
      : null,
  );
  const hasTarget = searchTarget !== null;

  return {
    entries: result.data?.entries ?? EMPTY_PROJECT_ENTRIES,
    error:
      !hasTarget || fileAccess.isPending
        ? null
        : canReadFiles
          ? result.error
          : (fileAccess.error ?? "This connection cannot search host files."),
    isPending:
      !areProjectPathSearchTargetsEqual(normalizedTarget, debouncedTarget) ||
      (hasTarget && (fileAccess.isPending || result.isPending)),
    searchedTarget: debouncedTarget,
    searchedQuery: debouncedTarget.query ?? "",
    truncated: result.data?.truncated ?? false,
    refresh: result.refresh,
  };
}

export function useComposerPathSearch(target: ComposerPathSearchTarget) {
  return useProjectPathSearch(target, COMPOSER_PATH_SEARCH_LIMIT);
}

/**
 * One tool call's item with its whole output, which the timeline leaves out past a size: made
 * from the thread's state with nothing withheld. Mounted only while the row is open.
 */
const turnItemDetailFamily = Atom.family((key: string) => {
  const { threadId, itemId } = JSON.parse(key) as {
    threadId: string;
    itemId: string;
  };
  return Atom.make(
    Effect.promise(async () => {
      const item = await wholeThreadItem(threadId, itemId).catch(
        () => undefined,
      );
      return { item: item ?? null };
    }),
  ).pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`agents-turn-item:${key}`));
});

export function useTurnItemDetail(
  target: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
    readonly revision: string;
  } | null,
) {
  return useEnvironmentQuery(
    target === null
      ? null
      : turnItemDetailFamily(
          JSON.stringify({
            threadId: target.threadId,
            itemId: target.itemId,
            revision: target.revision,
          }),
        ),
  );
}
