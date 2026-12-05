import type { ConnectionPresentation } from "@bb-box/agents-client/connection";
import { SCRATCH_WORKSPACE_ROOT } from "../state/projectEntities.ts";
import { SourceControlProviderKind } from "@bb-box/agents-shared/types";

export type AddProjectRemoteSource = SourceControlProviderKind | "url";

export function canCreateProjectInEnvironment(
  connectionPhase: ConnectionPresentation["phase"] | null | undefined,
): boolean {
  return connectionPhase === "connected";
}

export function availableScratchWorkspaceRoot(
  connectionPhase: ConnectionPresentation["phase"] | null | undefined,
): string | null {
  return canCreateProjectInEnvironment(connectionPhase)
    ? SCRATCH_WORKSPACE_ROOT
    : null;
}

export interface AddProjectRemoteSourceReadinessEntry {
  readonly ready: boolean;
  readonly hint: string | null;
}
