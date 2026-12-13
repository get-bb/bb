import type { OperationResponse } from "@bb/server-contract";
import type {
  NewThreadExecution,
  MachineEnvironmentReplace,
  MachineEnvironmentSet,
  ProjectMachineEnvironmentList,
  CommandListResponse,
  CopyProjectAttachmentsRequest,
  CreateProjectRequest,
  CreateProjectSourceRequest,
  CreateProjectSourceFolderRequest,
  UpdateProjectSourceFolderRequest,
  ProjectBranchesResponse,
  ProjectBranchesQuery,
  ProjectCommandsQuery,
  ProjectFilesQuery,
  ProjectResponse,
  ProjectWithThreadsResponse,
  ProjectListQuery,
  ProjectPathsQuery,
  PromptHistoryResponse,
  PromptHistoryQuery,
  ReorderProjectRequest,
  SidebarBootstrapResponse,
  UpdateProjectRequest,
  UpdateProjectSourceRequest,
  UploadedPromptAttachment,
  WorkspaceSearchPathListResponse,
  WorkspaceFileListResponse,
} from "@bb/server-contract";
import { uploadedPromptAttachmentSchema } from "@bb/server-contract";
import { assertPromptAttachmentSize } from "../prompt-attachment-size.js";
import type {
  ProjectExecutionDefaults,
  ProjectSource,
  ProjectSourceFolder,
} from "@bb/domain";
import {
  booleanQueryValue,
  decimalQueryValue,
  signalRequestArgs,
  type CreateSdkAreaArgs,
} from "./common.js";

export interface ProjectListArgs {
  include?: ProjectListQuery["include"];
  includePersonal?: boolean;
  signal?: AbortSignal;
}

export interface ProjectCreateArgs extends CreateProjectRequest {}

export interface ProjectGetArgs {
  projectId: string;
  signal?: AbortSignal;
}

export interface ProjectUpdateArgs extends UpdateProjectRequest {
  projectId: string;
}

export interface ProjectDeleteArgs {
  projectId: string;
}

export interface ProjectReorderArgs extends ReorderProjectRequest {
  projectId: string;
}

export interface ProjectPromptHistoryArgs extends Omit<
  PromptHistoryQuery,
  "limit"
> {
  limit?: number | string;
  projectId: string;
  signal?: AbortSignal;
}

export type ProjectWorkspaceRoutingArgs =
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never };

export type ProjectFilesArgs = ProjectWorkspaceRoutingArgs &
  Omit<ProjectFilesQuery, "environmentId" | "hostId" | "limit"> & {
    limit?: number | string;
    projectId: string;
    signal?: AbortSignal;
  };

export type ProjectPathsArgs = ProjectWorkspaceRoutingArgs &
  Omit<
    ProjectPathsQuery,
    "environmentId" | "hostId" | "includeDirectories" | "includeFiles" | "limit"
  > & {
    includeDirectories: boolean | "true" | "false";
    includeFiles: boolean | "true" | "false";
    limit?: number | string;
    projectId: string;
    signal?: AbortSignal;
  };

export type ProjectCommandsArgs = ProjectWorkspaceRoutingArgs &
  Omit<ProjectCommandsQuery, "environmentId" | "hostId"> & {
    projectId: string;
    signal?: AbortSignal;
  };

export type ProjectFileContentArgs = ProjectWorkspaceRoutingArgs & {
  path: string;
  projectId: string;
  signal?: AbortSignal;
};

export interface ProjectBranchesArgs extends Omit<
  ProjectBranchesQuery,
  "limit"
> {
  limit?: number | string;
  projectId: string;
  signal?: AbortSignal;
}

export interface ProjectDefaultExecutionOptionsArgs {
  projectId: string;
  signal?: AbortSignal;
}

export type ProjectNewThreadExecutionArgs = (
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never }
) & {
  projectId: string;
  parentThreadId?: string;
  providerId?: string;
  model?: string;
  signal?: AbortSignal;
};

export interface ProjectSidebarBootstrapArgs {
  view?: "compact";
  attention?: "ids";
  limit?: number;
  signal?: AbortSignal;
}

export interface ProjectAttachmentFileLike {
  arrayBuffer(): Promise<ArrayBuffer>;
  readonly name: string;
  readonly type?: string;
}

export type ProjectAttachmentUploadFile =
  | ArrayBuffer
  | Blob
  | ProjectAttachmentFileLike
  | Uint8Array;

interface ProjectAttachmentUploadArgsBase {
  mimeType?: string;
  projectId: string;
}

export type ProjectAttachmentUploadArgs = ProjectAttachmentUploadArgsBase &
  (
    | {
        clientFile: ProjectAttachmentFileLike;
        filename?: string;
      }
    | {
        clientFile: ArrayBuffer | Blob | Uint8Array;
        filename: string;
      }
  );

export interface ProjectAttachmentReadArgs {
  path: string;
  projectId: string;
  signal?: AbortSignal;
}

export interface ProjectAttachmentCopyArgs extends CopyProjectAttachmentsRequest {
  projectId: string;
}

export type ProjectSourceAddArgs = CreateProjectSourceRequest & {
  projectId: string;
};

export interface ProjectSourceUpdateArgs extends UpdateProjectSourceRequest {
  projectId: string;
  sourceId: string;
}

export interface ProjectSourceDeleteArgs {
  projectId: string;
  sourceId: string;
}

export interface ProjectSourceFolderListArgs {
  projectId: string;
  sourceId: string;
  signal?: AbortSignal;
}

export interface ProjectSourceFolderAddArgs extends CreateProjectSourceFolderRequest {
  projectId: string;
  sourceId: string;
}

export interface ProjectSourceFolderUpdateArgs extends UpdateProjectSourceFolderRequest {
  folderId: string;
  projectId: string;
  sourceId: string;
}

export interface ProjectSourceFolderRemoveArgs {
  folderId: string;
  projectId: string;
  sourceId: string;
}

export type ProjectBranchesResult = ProjectBranchesResponse;
export interface ProjectAttachmentReadResult {
  bytes: Uint8Array;
  mimeType: string;
  sizeBytes: number;
}
export type ProjectAttachmentUploadResult = UploadedPromptAttachment;
export type ProjectCommandsResult = CommandListResponse;
export type ProjectCreateResult = ProjectResponse;
export type ProjectDefaultExecutionOptionsResult =
  ProjectExecutionDefaults | null;
export type ProjectNewThreadExecutionResult = NewThreadExecution;
export type ProjectDeleteResult = OperationResponse;
export interface ProjectFileContentResult {
  content: string;
  contentEncoding: "utf8" | "base64";
  mimeType: string;
  sizeBytes: number;
}
export type ProjectFilesResult = WorkspaceFileListResponse;
export type ProjectGetResult = ProjectResponse;
export type ProjectListResult =
  | ProjectResponse[]
  | ProjectWithThreadsResponse[];
export type ProjectPathsResult = WorkspaceSearchPathListResponse;
export type ProjectPromptHistoryResult = PromptHistoryResponse;
export type ProjectReorderResult = ProjectResponse[];
export type ProjectSidebarBootstrapResult = SidebarBootstrapResponse;
export type ProjectSourceAddResult = ProjectSource;
export type ProjectSourceDeleteResult = OperationResponse;
export type ProjectSourceUpdateResult = ProjectSource;
export type ProjectUpdateResult = ProjectResponse;

export interface ProjectSourceFoldersArea {
  add(args: ProjectSourceFolderAddArgs): Promise<ProjectSourceFolder>;
  list(args: ProjectSourceFolderListArgs): Promise<ProjectSourceFolder[]>;
  remove(args: ProjectSourceFolderRemoveArgs): Promise<OperationResponse>;
  update(args: ProjectSourceFolderUpdateArgs): Promise<ProjectSourceFolder>;
}

export interface ProjectSourcesArea {
  add(args: ProjectSourceAddArgs): Promise<ProjectSourceAddResult>;
  experimental_folders: ProjectSourceFoldersArea;
  delete(args: ProjectSourceDeleteArgs): Promise<ProjectSourceDeleteResult>;
  update(args: ProjectSourceUpdateArgs): Promise<ProjectSourceUpdateResult>;
}

export interface ProjectAttachmentsArea {
  copy(args: ProjectAttachmentCopyArgs): Promise<OperationResponse>;
  read(args: ProjectAttachmentReadArgs): Promise<ProjectAttachmentReadResult>;
  upload(
    args: ProjectAttachmentUploadArgs,
  ): Promise<ProjectAttachmentUploadResult>;
}

export interface ProjectsArea {
  machineEnvironment(args: {
    projectId: string;
  }): Promise<ProjectMachineEnvironmentList>;
  replaceMachineEnvironment(
    args: { projectId: string } & MachineEnvironmentReplace,
  ): Promise<ProjectMachineEnvironmentList>;
  setMachineEnvironmentVariable(
    args: { projectId: string } & MachineEnvironmentSet,
  ): Promise<ProjectMachineEnvironmentList>;
  deleteMachineEnvironmentVariable(args: {
    projectId: string;
    name: string;
  }): Promise<ProjectMachineEnvironmentList>;
  attachments: ProjectAttachmentsArea;
  branches(args: ProjectBranchesArgs): Promise<ProjectBranchesResult>;
  commands(args: ProjectCommandsArgs): Promise<ProjectCommandsResult>;
  create(args: ProjectCreateArgs): Promise<ProjectCreateResult>;
  defaultExecutionOptions(
    args: ProjectDefaultExecutionOptionsArgs,
  ): Promise<ProjectDefaultExecutionOptionsResult>;
  delete(args: ProjectDeleteArgs): Promise<ProjectDeleteResult>;
  fileContent(args: ProjectFileContentArgs): Promise<ProjectFileContentResult>;
  files(args: ProjectFilesArgs): Promise<ProjectFilesResult>;
  get(args: ProjectGetArgs): Promise<ProjectGetResult>;
  list(args?: ProjectListArgs): Promise<ProjectListResult>;
  /**
   * The provider and model a new thread in the project would start with.
   * Omitted `providerId` and `model` resolve the way thread creation does:
   * the parent thread's, then the project's remembered defaults, then the
   * user's default provider and its catalog default model on the host the
   * thread would run on (`environmentId`, `hostId`, or the project's default).
   */
  newThreadExecution(
    args: ProjectNewThreadExecutionArgs,
  ): Promise<ProjectNewThreadExecutionResult>;
  paths(args: ProjectPathsArgs): Promise<ProjectPathsResult>;
  promptHistory(
    args: ProjectPromptHistoryArgs,
  ): Promise<ProjectPromptHistoryResult>;
  reorder(args: ProjectReorderArgs): Promise<ProjectReorderResult>;
  sidebarBootstrap(
    args?: ProjectSidebarBootstrapArgs,
  ): Promise<ProjectSidebarBootstrapResult>;
  sources: ProjectSourcesArea;
  update(args: ProjectUpdateArgs): Promise<ProjectUpdateResult>;
}

function projectUpdateJson(args: ProjectUpdateArgs): UpdateProjectRequest {
  return {
    name: args.name,
  };
}

function projectSourceAddJson(
  args: ProjectSourceAddArgs,
): CreateProjectSourceRequest {
  if (args.type === "local_path") {
    return { hostId: args.hostId, path: args.path, type: args.type };
  }
  return {
    hostId: args.hostId,
    type: args.type,
    ...(args.remoteUrl !== undefined ? { remoteUrl: args.remoteUrl } : {}),
    ...(args.targetPath !== undefined ? { targetPath: args.targetPath } : {}),
  };
}

function projectSourceUpdateJson(
  args: ProjectSourceUpdateArgs,
): UpdateProjectSourceRequest {
  return {
    isDefault: args.isDefault,
    path: args.path,
    type: args.type,
  };
}

function embeddedAttachmentFilename(
  clientFile: ProjectAttachmentUploadFile,
): string | undefined {
  if ("name" in clientFile && typeof clientFile.name === "string") {
    return clientFile.name;
  }
  return undefined;
}

function projectListQuery(input: ProjectListArgs): ProjectListQuery {
  return {
    ...(input.include === undefined ? {} : { include: input.include }),
    ...(input.includePersonal === undefined
      ? {}
      : { includePersonal: input.includePersonal ? "true" : "false" }),
  };
}

function embeddedAttachmentMimeType(
  clientFile: ProjectAttachmentUploadFile,
): string | undefined {
  if ("type" in clientFile && typeof clientFile.type === "string") {
    return clientFile.type;
  }
  return undefined;
}

function hasAttachmentArrayBuffer(
  clientFile: ProjectAttachmentUploadFile,
): clientFile is Blob | ProjectAttachmentFileLike {
  return "arrayBuffer" in clientFile;
}

async function attachmentBytes(
  clientFile: ProjectAttachmentUploadFile,
  filename: string,
): Promise<ArrayBuffer> {
  if (hasAttachmentArrayBuffer(clientFile)) {
    if ("size" in clientFile && typeof clientFile.size === "number") {
      assertPromptAttachmentSize(filename, clientFile.size);
    }
    const bytes = await clientFile.arrayBuffer();
    assertPromptAttachmentSize(filename, bytes.byteLength);
    return bytes;
  }
  assertPromptAttachmentSize(filename, clientFile.byteLength);
  if (ArrayBuffer.isView(clientFile)) {
    return Uint8Array.from(clientFile).buffer;
  }
  return clientFile.slice(0);
}

function resolveAttachmentFilename(input: ProjectAttachmentUploadArgs): string {
  const filename =
    input.filename ?? embeddedAttachmentFilename(input.clientFile);
  if (!filename || filename.trim().length === 0) {
    throw new Error("Project attachment filename must not be empty");
  }
  return filename;
}

function encodeProjectFilePath(path: string): string {
  const segments = path.split("/");
  if (
    path.includes("\0") ||
    path.includes("\\") ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    throw new Error(`Invalid file path: ${path}`);
  }
  return segments.map(encodeURIComponent).join("/");
}

function isUtf8FileContent(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType.startsWith("image/") && !mimeType.startsWith("image/svg+xml")) {
    return false;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array): string {
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const block =
      (first << 16) | ((second ?? 0) << 8) | (third === undefined ? 0 : third);
    encoded += BASE64_ALPHABET.charAt((block >> 18) & 63);
    encoded += BASE64_ALPHABET.charAt((block >> 12) & 63);
    encoded +=
      second === undefined ? "=" : BASE64_ALPHABET.charAt((block >> 6) & 63);
    encoded += third === undefined ? "=" : BASE64_ALPHABET.charAt(block & 63);
  }
  return encoded;
}

export function createProjectsArea(args: CreateSdkAreaArgs): ProjectsArea {
  const { transport } = args;
  const attachments: ProjectAttachmentsArea = {
    async copy(input) {
      const { projectId, ...json } = input;
      return transport.readJson(
        transport.api.v1.projects[":id"].attachments.copy.$post({
          param: { id: projectId },
          json,
        }),
      );
    },
    async read(input) {
      const response = await transport.resolve(
        transport.api.v1.projects[":id"].attachments.content.$get(
          {
            param: { id: input.projectId },
            query: { path: input.path },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        bytes,
        mimeType:
          response.headers.get("content-type") ?? "application/octet-stream",
        sizeBytes: bytes.byteLength,
      };
    },
    async upload(input) {
      const filename = resolveAttachmentFilename(input);
      const mimeType =
        input.mimeType ?? embeddedAttachmentMimeType(input.clientFile) ?? "";
      const bytes = await attachmentBytes(input.clientFile, filename);
      const file = new Blob([bytes], { type: mimeType });
      const form = new FormData();
      form.set("file", file, filename);
      const baseUrl = transport.baseUrl.replace(/\/$/u, "");
      const response = await transport.resolve(
        transport.fetch(
          `${baseUrl}/api/v1/projects/${encodeURIComponent(input.projectId)}/attachments`,
          {
            body: form,
            method: "POST",
          },
        ),
      );
      return uploadedPromptAttachmentSchema.parse(await response.json());
    },
  };
  const folders: ProjectSourceFoldersArea = {
    async add(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].folders.$post({
          param: { id: input.projectId, sourceId: input.sourceId },
          json: { path: input.path },
        }),
      );
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].folders.$get(
          { param: { id: input.projectId, sourceId: input.sourceId } },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async update(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].folders[
          ":folderId"
        ].$patch({
          param: {
            id: input.projectId,
            sourceId: input.sourceId,
            folderId: input.folderId,
          },
          json: { path: input.path },
        }),
      );
    },
    async remove(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].folders[
          ":folderId"
        ].$delete({
          param: {
            id: input.projectId,
            sourceId: input.sourceId,
            folderId: input.folderId,
          },
        }),
      );
    },
  };
  const sources: ProjectSourcesArea = {
    experimental_folders: folders,
    async add(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources.$post({
          param: { id: input.projectId },
          json: projectSourceAddJson(input),
        }),
      );
    },
    async delete(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].$delete({
          param: { id: input.projectId, sourceId: input.sourceId },
        }),
      );
    },
    async update(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].sources[":sourceId"].$patch({
          param: { id: input.projectId, sourceId: input.sourceId },
          json: projectSourceUpdateJson(input),
        }),
      );
    },
  };

  return {
    attachments,
    async branches(input) {
      const { limit, projectId, signal, ...query } = input;
      return transport.readJson(
        transport.api.v1.projects[":id"].branches.$get(
          {
            param: { id: projectId },
            query: { ...query, limit: decimalQueryValue(limit) },
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    async commands(input) {
      const { projectId, signal, ...query } = input;
      return transport.readJson(
        transport.api.v1.projects[":id"].commands.$get(
          {
            param: { id: projectId },
            query,
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    async create(input) {
      return transport.readJson(
        transport.api.v1.projects.$post({
          json: input,
        }),
      );
    },
    async delete(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].$delete({
          param: { id: input.projectId },
        }),
      );
    },
    async defaultExecutionOptions(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["default-execution-options"].$get(
          {
            param: { id: input.projectId },
            query: {},
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async newThreadExecution(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["new-thread-execution"].$get(
          {
            param: { id: input.projectId },
            query: {
              environmentId: input.environmentId,
              hostId: input.hostId,
              model: input.model,
              parentThreadId: input.parentThreadId,
              providerId: input.providerId,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async fileContent(input) {
      const { projectId, path, signal, environmentId, hostId } = input;
      const filePath = encodeProjectFilePath(path);
      const routePath =
        environmentId !== undefined
          ? `/environments/${encodeURIComponent(environmentId)}/files/${filePath}`
          : hostId !== undefined
            ? `/projects/${encodeURIComponent(projectId)}/hosts/${encodeURIComponent(hostId)}/files/${filePath}`
            : `/projects/${encodeURIComponent(projectId)}/files/${filePath}`;
      const response = await transport.resolve(
        transport.fetch(
          `${transport.baseUrl.replace(/\/+$/u, "")}/api/v1${routePath}`,
          signal === undefined ? undefined : { signal },
        ),
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      const mimeType =
        response.headers.get("content-type") ?? "application/octet-stream";
      const contentEncoding = isUtf8FileContent(bytes, mimeType)
        ? "utf8"
        : "base64";
      return {
        content:
          contentEncoding === "utf8"
            ? new TextDecoder().decode(bytes)
            : encodeBase64(bytes),
        contentEncoding,
        mimeType,
        sizeBytes: bytes.byteLength,
      };
    },
    async files(input) {
      const { limit, projectId, signal, ...query } = input;
      return transport.readJson(
        transport.api.v1.projects[":id"].files.$get(
          {
            param: { id: projectId },
            query: { ...query, limit: decimalQueryValue(limit) },
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    async machineEnvironment(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["machine-environment"].$get({
          param: { id: input.projectId },
        }),
      );
    },
    async replaceMachineEnvironment(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["machine-environment"].$put({
          param: { id: input.projectId },
          json: { variables: input.variables },
        }),
      );
    },
    async setMachineEnvironmentVariable(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["machine-environment"].$post({
          param: { id: input.projectId },
          json: { name: input.name, value: input.value, note: input.note },
        }),
      );
    },
    async deleteMachineEnvironmentVariable(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["machine-environment"].$delete({
          param: { id: input.projectId },
          json: { name: input.name },
        }),
      );
    },
    async get(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].$get(
          {
            param: { id: input.projectId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async list(input = {}) {
      const { signal, ...query } = input;
      return transport.readJson(
        transport.api.v1.projects.$get(
          {
            query: projectListQuery(query),
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    async paths(input) {
      const {
        includeDirectories,
        includeFiles,
        limit,
        projectId,
        signal,
        ...query
      } = input;
      return transport.readJson(
        transport.api.v1.projects[":id"].paths.$get(
          {
            param: { id: projectId },
            query: {
              ...query,
              includeDirectories: booleanQueryValue(includeDirectories),
              includeFiles: booleanQueryValue(includeFiles),
              limit: decimalQueryValue(limit),
            },
          },
          ...signalRequestArgs(signal),
        ),
      );
    },
    async promptHistory(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"]["prompt-history"].$get(
          {
            param: { id: input.projectId },
            query: { limit: decimalQueryValue(input.limit) },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async reorder(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].order.$patch({
          param: { id: input.projectId },
          json: {
            previousProjectId: input.previousProjectId,
            nextProjectId: input.nextProjectId,
          },
        }),
      );
    },
    async sidebarBootstrap(input = {}) {
      return transport.readJson(
        transport.api.v1["sidebar-bootstrap"].$get(
          input.view === undefined &&
            input.attention === undefined &&
            input.limit === undefined
            ? {}
            : {
                query: {
                  view: "compact",
                  ...(input.limit === undefined
                    ? {}
                    : { limit: String(input.limit) }),
                  ...(input.attention === undefined
                    ? {}
                    : { attention: input.attention }),
                },
              },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    sources,
    async update(input) {
      return transport.readJson(
        transport.api.v1.projects[":id"].$patch({
          param: { id: input.projectId },
          json: projectUpdateJson(input),
        }),
      );
    },
  };
}
