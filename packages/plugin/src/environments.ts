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
