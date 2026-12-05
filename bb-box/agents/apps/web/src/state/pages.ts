// agents: links to what the page shows of a thread outside its timeline's text (a message's
// pictures and files, visuals, media on a machine, the person's uploads): `@bb-box/agents-client`'s
// `createPages` (`pages.link`), made by the page for the person signed in. A link is asked for when
// first shown, kept an hour after nothing shows it, read again when shown after five minutes, and
// every half hour while it is shown (links run out), as the `assets.createUrl` query was. See
// docs/backend-for-front.md, "Pages: visuals, panels, plugin pages, signed links".
import {
  PageMissingError,
  type PageLink,
  type PageResource,
  type Pages,
} from "@bb-box/agents-client/pages";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { thisPage } from "../page";

export type { PageLink, PageResource };

const LINK_REFRESH_INTERVAL_MS = 30 * 60_000;
const LINK_STALE_TIME_MS = 5 * 60_000;
const LINK_IDLE_TTL_MS = 60 * 60_000;

let pagesStore: Promise<Pages | undefined> | undefined;

/** The page's links, once it knows who is signed in. Undefined: nobody is, or there is no page. */
function pages(): Promise<Pages | undefined> {
  if (pagesStore !== undefined) return pagesStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  pagesStore = thisPage()
    .pages()
    .catch(() => undefined);
  // Signed out (or not yet known): asked again next time.
  void pagesStore.then((made) => {
    if (made === undefined) pagesStore = undefined;
  });
  return pagesStore;
}

/** The link to what `resource` names, asked for now (for a link used once, not shown). */
export async function linkOf(resource: PageResource): Promise<PageLink> {
  const made = await pages();
  if (made === undefined) throw new Error("You are signed out. Sign in again.");
  return made.link(resource);
}

/** Whether a link was refused because what it names is not there for this person. */
export const isPageMissing = (error: unknown): boolean =>
  error instanceof PageMissingError;

const linkFamily = Atom.family((key: string) => {
  const resource = JSON.parse(key) as PageResource;
  return Atom.make(
    Effect.tryPromise({
      try: async () => {
        return linkOf(resource);
      },
      catch: (error) =>
        error instanceof Error ? error : new Error(String(error)),
    }),
  ).pipe(
    Atom.swr({ staleTime: LINK_STALE_TIME_MS, revalidateOnMount: true }),
    Atom.setIdleTTL(LINK_IDLE_TTL_MS),
    Atom.withRefresh(LINK_REFRESH_INTERVAL_MS),
    Atom.setIdleTTL(LINK_IDLE_TTL_MS),
    Atom.withLabel(`agents-page-link:${key}`),
  );
});

/** The link to what `resource` names, as an atom; its failure is the refusal. */
export const pageLink = (target: {
  readonly resource: PageResource;
}): Atom.Atom<AsyncResult.AsyncResult<PageLink, Error>> =>
  linkFamily(JSON.stringify(target.resource));

const linksFamily = Atom.family((key: string) => {
  const resources = JSON.parse(key) as ReadonlyArray<PageResource>;
  return Atom.make((get) =>
    resources.map((resource) => get(pageLink({ resource }))),
  ).pipe(
    Atom.setIdleTTL(LINK_IDLE_TTL_MS),
    Atom.withLabel(`agents-page-links:${key}`),
  );
});

/** The links to each of `resources`, in order. */
export const pageLinks = (target: {
  readonly resources: ReadonlyArray<PageResource>;
}) => linksFamily(JSON.stringify(target.resources));
