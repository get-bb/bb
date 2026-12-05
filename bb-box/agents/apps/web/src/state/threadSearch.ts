// agents: what was said in the person's threads, found as they type in the palette or the
// sidebar (`@bb-box/agents-client`'s `createThreadSearch`: the history plugin's `history.search`,
// matched to the rows the page has), made by the page for the person signed in. A
// query is read when first asked, kept a minute after nothing asks, and read again when asked
// after 30 seconds.
import type {
  ThreadSearch,
  ThreadSearchMatch,
} from "@bb-box/agents-client/search";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { thisPage } from "../page";

export type { ThreadSearchMatch };

export interface ThreadSearchResultsState {
  readonly matches: ReadonlyArray<ThreadSearchMatch>;
  readonly isLoading: boolean;
}

let searchStore: Promise<ThreadSearch | undefined> | undefined;

/** The page's search, once it knows who is signed in. Undefined: nobody is, or there is no page. */
function threadSearch(): Promise<ThreadSearch | undefined> {
  if (searchStore !== undefined) return searchStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  searchStore = thisPage()
    .threadSearch()
    .catch(() => undefined);
  // Signed out (or not yet known): asked again next time.
  void searchStore.then((search) => {
    if (search === undefined) searchStore = undefined;
  });
  return searchStore;
}

const searchFamily = Atom.family((query: string) =>
  Atom.make(
    Effect.tryPromise({
      try: async () => {
        const search = await threadSearch();
        if (search === undefined)
          throw new Error("You are signed out. Sign in again.");
        return search.search(query);
      },
      catch: (error) =>
        error instanceof Error ? error : new Error(String(error)),
    }),
  ).pipe(
    Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
    Atom.setIdleTTL(60_000),
    Atom.withLabel(`agents-thread-search:${query}`),
  ),
);

/** The matches of a query (as the person typed it, trimmed), and whether they are being read. */
export const threadSearchResultsAtom = Atom.family((query: string) =>
  Atom.make((get): ThreadSearchResultsState => {
    const result = get(searchFamily(query));
    return {
      matches: Option.getOrNull(AsyncResult.value(result)) ?? [],
      isLoading: result.waiting,
    };
  }).pipe(Atom.withLabel(`web:thread-search:${query}`)),
);
