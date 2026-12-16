import { defineService, local } from "./contract.js";
import type { FilePathEntry, FileSnapshot } from "./workspace.js";

type Scope =
  | { hostId: string; environmentId?: never }
  | { hostId?: never; environmentId?: string };
type Filter = { query?: string; limit?: number };
type Query<I, O> = (
  projectId: string,
  input: I,
  signal?: AbortSignal,
) => Promise<O>;
export type ProjectPath = Omit<FilePathEntry, "rootPath"> & {
  folderPath: string | null;
};
export interface ProjectCommand {
  name: string;
  source: "skill" | "command";
  origin: "builtin" | "project" | "user";
  description: string | null;
  argumentHint: string | null;
  submitOnSelect: boolean;
  pluginId?: string;
}
export interface ProjectCheckout {
  checkout:
    | { kind: "branch"; branchName: string; headSha: string | null }
    | { kind: "detached"; headSha: string | null }
    | { kind: "unborn"; branchName: string | null }
    | { kind: "unknown"; reason: string };
  defaultBranch: string | null;
  isWorktree: boolean;
  defaultBranchRelation:
    | "equal"
    | "local-behind"
    | "local-ahead"
    | "diverged"
    | "unknown"
    | null;
  defaultWorktreeBaseBranch: string | null;
  hasUncommittedChanges: boolean;
  operation:
    | { kind: "none" }
    | {
        kind: "merge" | "rebase" | "cherry-pick" | "revert";
        hasConflicts: boolean;
      }
    | { kind: "unknown"; reason: string; hasConflicts: boolean };
  originDefaultBranch: string | null;
  branches: string[];
  branchesTruncated: boolean;
  remoteBranches: string[];
  remoteBranchesTruncated: boolean;
  selectedBranch: { name: string; kind: "local" | "remote" | "missing" } | null;
}
type Content = Pick<
  FileSnapshot,
  "content" | "contentEncoding" | "sizeBytes"
> & { mimeType: string };
export const ProjectWorkspace = defineService("projects/workspace", {
  files:
    local<
      Query<
        Scope & Filter,
        { files: { name: string; path: string }[]; truncated: boolean }
      >
    >(),
  paths: local<
    Query<
      Scope &
        Filter & {
          includeFiles: boolean;
          includeDirectories: boolean;
          folders?: "main" | "extra";
        },
      { paths: ProjectPath[]; truncated: boolean }
    >
  >(),
  read: local<Query<Scope & { path: string }, Content>>(),
  commands:
    local<
      Query<Scope & { provider: string }, { commands: ProjectCommand[] }>
    >(),
  branches:
    local<
      (
        hostId: string,
        projectId: string,
        input: Filter & { selectedBranch?: string },
        signal?: AbortSignal,
      ) => Promise<ProjectCheckout>
    >(),
});

type Execution = { providerId: string; model: string };
type Defaults = Execution & {
  serviceTier: string;
  reasoningLevel: string;
  permissionMode: "accept-edits" | "auto" | "full";
};
export const ProjectExecution = defineService("projects/execution", {
  defaults:
    local<
      (projectId: string, signal?: AbortSignal) => Promise<Defaults | null>
    >(),
  forNewThread: local<
    Query<
      Scope & {
        parentThreadId?: string;
        providerId?: string;
        model?: string;
      },
      Execution
    >
  >(),
});

export interface ProjectAttachment {
  sourceProjectId?: string;
  type: "localImage" | "localFile";
  path: string;
  name: string;
  mimeType?: string;
  sizeBytes: number;
}
export const ProjectAttachments = defineService("projects/attachments", {
  upload:
    local<
      (
        projectId: string,
        input: { filename: string; bytes: Uint8Array; mimeType?: string },
      ) => Promise<ProjectAttachment>
    >(),
  copy: local<
    (
      projectId: string,
      input: { sourceProjectId: string; paths: string[] },
    ) => Promise<{ ok: true; progress: "complete" | "in-progress" }>
  >(),
  read: local<
    (
      projectId: string,
      path: string,
      signal?: AbortSignal,
    ) => Promise<{ bytes: Uint8Array; mimeType: string; sizeBytes: number }>
  >(),
});
