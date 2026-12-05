// agents: how far the person's rows (state/threadRows.ts) are known, as the views that wait
// for "the thread list" read it: `empty` (nothing yet), `cached` (kept from an earlier visit,
// or the list could not be read again) or `live` (read, and heard as it changes).
import type { ThreadRowsStatus } from "@bb-box/agents-client/threadRows";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import {
  connectionStateAtom,
  pageServerAtom,
  type PageServerState,
} from "./connection";
import { threadRowsKnownAtom, threadRowsStateAtom } from "./threadRows";

export type EnvironmentShellStatus = ThreadRowsStatus;

export const shellStatusAtom = Atom.make(
  (get) => get(threadRowsStateAtom).status,
).pipe(Atom.withLabel("agents-thread-rows-status"));

export function useEnvironmentShellStatus(): EnvironmentShellStatus {
  return useAtomValue(shellStatusAtom);
}

export function useEnvironmentShellHasSnapshot(): boolean {
  return useAtomValue(threadRowsKnownAtom);
}

/**
 * The rows were read, and are heard as they change: whatever they lack is not there. Before the
 * page knows its server, nothing proves a thread is absent.
 */
export function createAllEnvironmentProjectSnapshotsReadyAtom(input: {
  readonly serverAtom: Atom.Atom<PageServerState>;
  readonly statusAtom: Atom.Atom<EnvironmentShellStatus>;
}) {
  return Atom.make((get) => {
    const server = get(input.serverAtom);
    if (!server.isReady || server.server === null) return false;
    return get(input.statusAtom) === "live";
  }).pipe(Atom.withLabel("web-all-environment-project-snapshots-ready"));
}

export const allEnvironmentProjectSnapshotsReadyAtom =
  createAllEnvironmentProjectSnapshotsReadyAtom({
    serverAtom: pageServerAtom,
    statusAtom: shellStatusAtom,
  });

/** The rows are live, or the page has stopped trying to reach the server for now. */
export const allReachableShellsLiveAtom = Atom.make((get) => {
  const server = get(pageServerAtom);
  if (!server.isReady || server.server === null) return false;
  if (get(shellStatusAtom) === "live") return true;
  const connection = get(connectionStateAtom);
  return (
    connection.phase === "offline" ||
    (connection.phase === "backoff" && connection.attempt > 2)
  );
}).pipe(Atom.withLabel("web-all-reachable-shells-live"));
