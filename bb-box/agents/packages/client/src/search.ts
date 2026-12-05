// What was said in the person's threads, found as they type in the palette or the sidebar: the
// history plugin's search (`history.search`), which asks only threads this person may read,
// said as one match per message in a thread they have a row for.
import type { ThreadRows } from "./threadRows.ts";

/** A hit of `history.search` (plugin `history`, `HitShape`), as far as it is read here. */
export type HistoryHit = {
  threadId: string;
  role: "user" | "assistant";
  at: number | null;
  snippet: string;
};

/** A message found: the thread a row is for, who said it, and the words around the match. */
export type ThreadSearchMatch = {
  readonly threadId: string;
  readonly source: "user" | "assistant";
  readonly snippet: string;
  /** When it was said, in milliseconds; null when the message does not say. */
  readonly at: number | null;
};

/** The longest snippet a match carries; a longer one is cut with an ellipsis. */
const SNIPPET_MAX = 240;
/** A query is searched from two characters to this many (trimmed). */
export const SEARCH_QUERY_MAX = 200;

/**
 * `rows` are the person's rows (`ThreadSummary`), active and archived. A hit in a thread with no
 * row is left out: the page could not open it, and a row is what says the person may read it here.
 */
export function searchMatches(
  hits: readonly HistoryHit[],
  rows: Iterable<{ id: string; parentId: string | null }>,
): ThreadSearchMatch[] {
  const known = new Set<string>();
  // A sub-thread is not a row of its own anywhere a person looks for threads: what was found
  // in one is a match in the thread that started it, where its card is.
  const parents = new Map<string, string>();
  for (const row of rows) {
    known.add(row.id);
    if (row.parentId !== null) parents.set(row.id, row.parentId);
  }
  const topOf = (threadId: string): string => {
    let top = threadId;
    for (let hops = 0; hops < 8 && parents.has(top); hops++)
      top = parents.get(top)!;
    return top;
  };
  return hits.flatMap((hit) => {
    const threadId = topOf(hit.threadId);
    if (!known.has(threadId)) return [];
    const snippet =
      hit.snippet.length <= SNIPPET_MAX
        ? hit.snippet
        : `${hit.snippet.slice(0, SNIPPET_MAX - 1)}…`;
    return [{ threadId, source: hit.role, snippet, at: hit.at }];
  });
}

export type ThreadSearch = {
  /**
   * The messages that match `query` (trimmed; two to `SEARCH_QUERY_MAX` characters, else none
   * are asked for), once the person's rows were read for the first time.
   */
  search(query: string, limit?: number): Promise<ThreadSearchMatch[]>;
};

export function createThreadSearch(options: {
  /** Call an operation of the gateway as the person (`POST /api/v1/ops/<op>`). */
  call: (op: string, input: Record<string, unknown>) => Promise<unknown>;
  rows: Pick<ThreadRows, "listed" | "state">;
}): ThreadSearch {
  return {
    async search(query, limit) {
      const trimmed = query.trim();
      if (trimmed.length < 2 || trimmed.length > SEARCH_QUERY_MAX) return [];
      await options.rows.listed();
      const found = (await options.call("history.search", {
        query: trimmed,
        ...(limit === undefined ? {} : { limit }),
      })) as { hits: HistoryHit[] };
      return searchMatches(found.hits, options.rows.state().rows.values());
    },
  };
}
