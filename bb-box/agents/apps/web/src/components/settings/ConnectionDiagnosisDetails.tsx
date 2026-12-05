import { useAtomValue } from "@effect/atom-react";
import { connectionHeadline } from "@bb-box/agents-client/connection";

import { connectionStateAtom } from "~/state/connection";
import type { EnvironmentPresentation } from "~/state/environments";

/** The failure headline alone, for banners outside Settings; null while connected or nothing failed. */
export function ConnectionDiagnosisHeadline({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const state = useAtomValue(connectionStateAtom);
  if (environment.connection.phase === "connected") return null;
  return connectionHeadline(state, environment.label);
}
