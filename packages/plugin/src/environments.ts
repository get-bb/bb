import type { Json } from "./schema.js";
import { defineService, local } from "./contract.js";
import type { EnvironmentInfo } from "./locations.js";
import type { ProjectPath } from "./project-workspace.js";

type Search = {
  includeFiles: boolean;
  includeDirectories: boolean;
  query?: string;
  limit?: number;
  folders?: "main" | "extra";
};
export interface WorkspaceRepo {
  rootPath: string;
  path: string;
  label: string;
  source: "main" | "folder" | "discovered";
}
export type EnvironmentChanges =
  | { name: string | null; mergeBaseBranch?: string | null }
  | { name?: string | null; mergeBaseBranch: string | null };
export interface CommitReceipt {
  ok: true;
  action: "commit";
  message: string;
  commitSha: string;
  commitSubject: string;
}
export const EnvironmentWorkspace = defineService("environments/workspace", {
  paths:
    local<
      (
        environmentId: string,
        input: Search,
        signal?: AbortSignal,
      ) => Promise<{ paths: ProjectPath[]; truncated: boolean }>
    >(),
  repos:
    local<
      (
        environmentId: string,
        signal?: AbortSignal,
      ) => Promise<{ repos: WorkspaceRepo[]; truncated: boolean }>
    >(),
});
export const EnvironmentEdits = defineService("environments/edits", {
  update:
    local<
      (
        environmentId: string,
        input: EnvironmentChanges,
      ) => Promise<EnvironmentInfo>
    >(),
});
export const EnvironmentCommits = defineService("environments/commits", {
  commit: local<(environmentId: string) => Promise<CommitReceipt>>(),
});

type Availability =
  | { status: "available" }
  | { status: "setup-required" | "unavailable"; message: string };
export interface ProviderChoice {
  id: string;
  environmentProviderId?: string;
  machineProviderId: string | null;
  pluginId: string;
  displayName: string;
  description: string | null;
  icon: string | null;
  logoUrl: string | null;
  requires: {
    projectCheckout: boolean;
    gitCheckout: boolean;
    gitRemote: boolean;
    projectless: boolean;
  };
  inputs: Json;
  acceptsEmptyInputs: boolean;
  availability: Availability | null;
  machineAvailability: Record<string, Availability | null>;
  machineInputs?: Json;
  machineAcceptsEmptyInputs?: boolean;
  machineProviderPluginId?: string;
}
export interface Provision {
  hold: "user" | "plugin";
  hostId?: string;
  machine?:
    | { type: "existing"; hostId: string }
    | { type: "new"; machineProviderId: string; inputs?: Json };
  provider?: { id: string; inputs?: Json };
  name?: string;
  wait?: boolean;
}
type Progress = Promise<{ ok: true; progress: "complete" | "in-progress" }>;
export const EnvironmentOptions = defineService("environments/options", {
  providers:
    local<
      (
        input?: { projectId?: string; hostId?: string },
        signal?: AbortSignal,
      ) => Promise<ProviderChoice[]>
    >(),
});
export const EnvironmentProvisioning = defineService(
  "environments/provisioning",
  {
    create:
      local<
        (
          projectId: string,
          input: Provision,
          signal?: AbortSignal,
        ) => Promise<EnvironmentInfo>
      >(),
  },
);
export const EnvironmentArchive = defineService("environments/archive", {
  archiveThreads:
    local<
      (
        environmentId: string,
      ) => Promise<{ ok: true; archivedThreadIds: string[] }>
    >(),
});
export const EnvironmentRemoval = defineService("environments/removal", {
  delete: local<(environmentId: string) => Progress>(),
  cleanup:
    local<(environmentId: string, input?: { recover?: boolean }) => Progress>(),
});
