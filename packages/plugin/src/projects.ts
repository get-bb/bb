import { defineService, local } from "./contract.js";

export {
  ProjectWorkspace,
  ProjectExecution,
  ProjectAttachments,
  type ProjectPath,
  type ProjectCommand,
  type ProjectAttachment,
  type ProjectCheckout,
} from "./project-workspace.js";

export interface ProjectSource {
  id: string;
  projectId: string;
  hostId: string;
  type: "local_path";
  path: string;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface ProjectFolder {
  id: string;
  projectSourceId: string;
  path: string;
  createdAt: number;
}
export interface Project {
  id: string;
  kind: "standard" | "personal";
  name: string;
  gitRemoteUrl: string | null;
  createdAt: number;
  updatedAt: number;
  sources: ProjectSource[];
}
type Operation = Promise<{ ok: true; progress: "complete" | "in-progress" }>;
type Position = {
  previousProjectId: string | null;
  nextProjectId: string | null;
};
export const Projects = defineService("projects", {
  get: local<(projectId: string, signal?: AbortSignal) => Promise<Project>>(),
  list: local<
    (
      filter?: { includePersonal?: boolean },
      signal?: AbortSignal,
    ) => Promise<Project[]>
  >(),
});

export const ProjectEdits = defineService("projects/edits", {
  create:
    local<
      (
        hostId: string,
        input: { name: string; path: string },
      ) => Promise<Project>
    >(),
  rename: local<(projectId: string, name: string) => Promise<Project>>(),
  reorder:
    local<(projectId: string, position: Position) => Promise<Project[]>>(),
  delete: local<(projectId: string) => Operation>(),
});

type SourceInput =
  | { type: "local_path"; path: string }
  | { type: "clone"; targetPath?: string; remoteUrl?: string };
type SourceUpdate =
  | { path: string; isDefault?: true }
  | { path?: string; isDefault: true };
export const ProjectSources = defineService("projects/sources", {
  add: local<
    (
      hostId: string,
      projectId: string,
      input: SourceInput,
    ) => Promise<ProjectSource>
  >(),
  update:
    local<
      (
        projectId: string,
        sourceId: string,
        input: SourceUpdate,
      ) => Promise<ProjectSource>
    >(),
  remove: local<(projectId: string, sourceId: string) => Operation>(),
  folders:
    local<
      (
        projectId: string,
        sourceId: string,
        signal?: AbortSignal,
      ) => Promise<ProjectFolder[]>
    >(),
  addFolder:
    local<
      (
        projectId: string,
        sourceId: string,
        path: string,
      ) => Promise<ProjectFolder>
    >(),
  updateFolder:
    local<
      (
        projectId: string,
        sourceId: string,
        folderId: string,
        path: string,
      ) => Promise<ProjectFolder>
    >(),
  removeFolder:
    local<
      (projectId: string, sourceId: string, folderId: string) => Operation
    >(),
});
