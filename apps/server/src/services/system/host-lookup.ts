import type { SystemExecutionOptionsQuery } from "@bb/server-contract";
import type { WorkSessionDeps } from "../../types.js";
import { requireEnvironment } from "../lib/entity-lookup.js";
import {
  assertUsableHostId,
  requireConnectedPrimaryHostId,
} from "../hosts/primary-host.js";
import { findProjectDefaultSourceHostId } from "../projects/project-workspace.js";

type SystemHostLookupQuery = Pick<
  SystemExecutionOptionsQuery,
  "environmentId" | "hostId" | "projectId"
>;

export function resolveSystemLookupHostId(
  deps: WorkSessionDeps,
  query: SystemHostLookupQuery,
): string {
  if (query.environmentId) {
    const environment = requireEnvironment(deps.db, query.environmentId);
    assertUsableHostId(deps, { hostId: environment.hostId });
    return environment.hostId;
  }
  if (query.hostId) {
    assertUsableHostId(deps, { hostId: query.hostId });
    return query.hostId;
  }
  const projectHostId =
    query.projectId === undefined
      ? null
      : findProjectDefaultSourceHostId(deps, query.projectId);
  if (projectHostId !== null) {
    assertUsableHostId(deps, { hostId: projectHostId });
    return projectHostId;
  }
  return requireConnectedPrimaryHostId(deps);
}
