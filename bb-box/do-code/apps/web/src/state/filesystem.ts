import { resolveFilesystemReadAccess } from "~/model/state/filesystem";

import { useEnvironmentPresentation } from "./environments";
import { useEnvironmentQuery } from "./query";
import { environmentSession } from "./session";

export function useFilesystemReadAccess() {
  const session = useEnvironmentQuery(environmentSession.sessionStateAtom);
  const environment = useEnvironmentPresentation();
  return resolveFilesystemReadAccess({
    isCatalogReady: environment.isReady,
    connection: environment.presentation?.connection ?? null,
    session: session.data,
    sessionError: session.error,
  });
}
