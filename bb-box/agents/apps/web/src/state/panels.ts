// agents: a thread's panels as Agents says them (`@bb-box/agents-client`'s `createPanels`: its
// terminals, its files, its repository, from the machines and git plugins' operations), made by
// the page for the person signed in (page.ts). The terminal drawer, the Files and
// Diff panels and the thread's header read them through the atoms in terminal.ts, projects.ts,
// vcs.ts and review.ts. See DESIGN.md, "A thread's panels: terminal, files, diff".
import type { Panels } from "@bb-box/agents-client/panels";
import * as Effect from "effect/Effect";

import { thisPage } from "../page";

let panelsStore: Promise<Panels | undefined> | undefined;
let panelsNow: Panels | undefined;

/** The page's panels, once it knows who is signed in. Undefined: nobody is, or there is no page. */
export function threadPanels(): Promise<Panels | undefined> {
  if (panelsStore !== undefined) return panelsStore;
  if (typeof window === "undefined" || window.location === undefined) {
    return Promise.resolve(undefined);
  }
  panelsStore = thisPage()
    .panels()
    .then((panels) => (panelsNow = panels))
    .catch(() => undefined);
  // Signed out (or not yet known): asked again next time.
  void panelsStore.then((panels) => {
    if (panels === undefined) panelsStore = undefined;
  });
  return panelsStore;
}

/** The page's panels, where they are known already. */
export const readThreadPanels = (): Panels | undefined => panelsNow;

/** For tests: panels of their own, in place of the page's. */
export function setThreadPanelsForTests(panels: Panels | undefined): void {
  panelsNow = panels;
  panelsStore = Promise.resolve(panels);
}

/** The page's panels, or a failure that says the person is signed out. */
export async function needThreadPanels(): Promise<Panels> {
  const panels = await threadPanels();
  if (panels === undefined)
    throw new Error("You are signed out. Sign in again.");
  return panels;
}

/** Work with the page's panels as an Effect, failing with the panels' own error. */
export const withThreadPanels = <A>(
  work: (panels: Panels) => Promise<A>,
): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    try: async () => work(await needThreadPanels()),
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
  });
