// agents: what the signed-in person may do in the page, as the app's views ask it (by
// scope), read once the page's connection is being made, and the server the page reaches
// meanwhile (`usePreparedConnection`).
import { useAtomValue } from "@effect/atom-react";
import {
  type AuthEnvironmentScope,
  type SessionGrantInput,
  sessionGrantsScope,
} from "@bb-box/agents-shared/types";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { thisPage } from "../page";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectionStateAtom, pageServerAtom } from "./connection";

/** The server the page is connecting or connected to. */
export interface PreparedConnection {
  readonly label: string;
  readonly httpBaseUrl: string;
}

/** The server, while the page's connection is being made or is up; null otherwise. */
const preparedConnectionAtom = Atom.make((get): PreparedConnection | null => {
  const server = get(pageServerAtom).server;
  const phase = get(connectionStateAtom).phase;
  if (server === null || (phase !== "connecting" && phase !== "connected"))
    return null;
  // The same while it stays prepared; a new one each time it is prepared again.
  const previous = Option.getOrNull(get.self<PreparedConnection | null>());
  return previous ?? { label: server.label, httpBaseUrl: server.httpBaseUrl };
}).pipe(Atom.withLabel("environment-prepared-connection"));

/**
 * What a signed-in person may do: threads and settings, and what the panels of a thread's
 * machine ask for (the terminal drawer, the files panel and `@` paths, the preview tab).
 * Nothing that writes files, runs git or manages the server from the browser.
 */
const PERMISSIONS: ReadonlyArray<AuthEnvironmentScope> = [
  "orchestration:read",
  "orchestration:operate",
  "settings:write",
  "terminal:read",
  "terminal:operate",
  "filesystem:read",
  "preview:operate",
];

const sessionStateAtom = Atom.make((get) => {
  const prepared = get(preparedConnectionAtom);
  if (prepared === null) return Effect.never;
  return Effect.tryPromise(async (): Promise<SessionGrantInput> =>
    (await thisPage().signedIn()) === undefined
      ? { authenticated: false }
      : { authenticated: true, permissions: PERMISSIONS },
  );
}).pipe(
  Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
  Atom.setIdleTTL(5 * 60_000),
  Atom.withLabel("environment-session-state"),
);

export const environmentSession = { preparedConnectionAtom, sessionStateAtom };

export function useEnvironmentScope(scope: AuthEnvironmentScope): boolean {
  const result = useAtomValue(sessionStateAtom);
  return sessionHasScope(result, scope);
}

function sessionHasScope(
  result: AsyncResult.AsyncResult<SessionGrantInput, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  const session = Option.getOrNull(AsyncResult.value(result));
  return (
    result._tag !== "Failure" &&
    session !== null &&
    sessionGrantsScope(session, scope)
  );
}

export function readEnvironmentScope(scope: AuthEnvironmentScope): boolean {
  return sessionHasScope(appAtomRegistry.get(sessionStateAtom), scope);
}

export function usePreparedConnection(): PreparedConnection | null {
  return useAtomValue(preparedConnectionAtom);
}

export function readPreparedConnection(): PreparedConnection | null {
  return appAtomRegistry.get(preparedConnectionAtom);
}
