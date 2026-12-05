// agents: the page's server and how its connection stands, as the views read them
// (state/connection.ts).
import { useAtomValue } from "@effect/atom-react";
import type { ConnectionPresentation } from "@bb-box/agents-client/connection";
import { Atom } from "effect/reactivity";

import { connectionPresentationAtom, pageServerAtom } from "./connection";
import { usePreparedConnection } from "./session";

export interface EnvironmentPresentation {
  readonly label: string;
  readonly displayUrl: string;
  readonly connection: ConnectionPresentation;
}

/** The page's server and its connection, null while no server is known. */
export const environmentPresentationAtom = Atom.make(
  (get): EnvironmentPresentation | null => {
    const server = get(pageServerAtom).server;
    const connection = get(connectionPresentationAtom);
    if (server === null || connection === null) return null;
    const previous = get.self<EnvironmentPresentation | null>();
    if (
      previous._tag === "Some" &&
      previous.value !== null &&
      previous.value.label === server.label &&
      previous.value.displayUrl === server.httpBaseUrl &&
      previous.value.connection === connection
    ) {
      return previous.value;
    }
    return { label: server.label, displayUrl: server.httpBaseUrl, connection };
  },
).pipe(Atom.withLabel("agents-environment-presentation"));

/** Whether the page has named the one server yet (false on a signed-out page). */
const serverKnownAtom = Atom.make(
  (get): boolean => get(pageServerAtom).server !== null,
).pipe(Atom.withLabel("web-server-known"));

/** Whether the platform has named the one server yet. */
export function useServerKnown(): boolean {
  return useAtomValue(serverKnownAtom);
}

/** Whether the page has begun looking for its server, and the server with its connection. */
export function useEnvironmentPresentation() {
  return {
    isReady: useAtomValue(pageServerAtom).isReady,
    presentation: useAtomValue(environmentPresentationAtom),
  };
}

export function useEnvironment(): EnvironmentPresentation | null {
  return useAtomValue(environmentPresentationAtom);
}

export function usePrimaryEnvironment(): EnvironmentPresentation | null {
  return useEnvironment();
}

export function useEnvironmentHttpBaseUrl(): string | null {
  return usePreparedConnection()?.httpBaseUrl ?? null;
}

const labelAtom = Atom.make(
  (get) => get(environmentPresentationAtom)?.label ?? null,
);
const connectedAtom = Atom.make(
  (get) => get(environmentPresentationAtom)?.connection.phase === "connected",
);

export function useEnvironmentLabel() {
  return useAtomValue(labelAtom);
}

/** Agents' one server is in the cloud. */
export function useEnvironmentMachine() {
  return useEnvironment() === null ? null : ("cloud" as const);
}

export function useEnvironmentConnected() {
  return useAtomValue(connectedAtom);
}
