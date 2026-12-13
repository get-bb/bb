import {
  operationResponseSchema,
  type OperationResponse,
} from "@bb/server-contract";
import { waitForNextPoll } from "../job-wait.js";
import { createPluginsArea } from "./plugins.js";
import { createRetiredEnvironmentMembers } from "./retired-environment-members.js";
import {
  environmentSchema,
  type Environment,
  type EnvironmentHolder,
  type EnvironmentStatus,
  type JsonValue,
} from "@bb/domain";
import {
  commitActionResponseSchema,
  environmentReposResponseSchema,
  updateEnvironmentRequestSchema,
  type CommitActionResponse,
  type EnvironmentArchiveThreadsResponse,
  type EnvironmentPathsQuery,
  type EnvironmentReposResponse,
  type UpdateEnvironmentRequest,
  type WorkspaceSearchPathListResponse,
  type SystemEnvironmentProvider,
} from "@bb/server-contract";
import {
  booleanQueryValue,
  decimalQueryValue,
  signalRequestArgs,
  type CreateSdkAreaArgs,
} from "./common.js";

export interface EnvironmentActionArgs {
  environmentId: string;
}

export interface EnvironmentGetArgs extends EnvironmentActionArgs {
  signal?: AbortSignal;
}

type EnvironmentMergeBaseBranchUpdateValue = Exclude<
  UpdateEnvironmentRequest["mergeBaseBranch"],
  undefined
>;

type EnvironmentNameUpdateValue = Exclude<
  UpdateEnvironmentRequest["name"],
  undefined
>;

interface EnvironmentMergeBaseBranchUpdate {
  mergeBaseBranch: EnvironmentMergeBaseBranchUpdateValue;
  name?: EnvironmentNameUpdateValue;
}

interface EnvironmentNameUpdate {
  mergeBaseBranch?: EnvironmentMergeBaseBranchUpdateValue;
  name: EnvironmentNameUpdateValue;
}

type EnvironmentUpdateFields =
  | EnvironmentMergeBaseBranchUpdate
  | EnvironmentNameUpdate;

export type EnvironmentUpdateArgs = EnvironmentUpdateFields & {
  environmentId: string;
};

export interface EnvironmentCommitArgs {
  environmentId: string;
}

export interface EnvironmentPathsArgs extends Omit<
  EnvironmentPathsQuery,
  "includeDirectories" | "includeFiles" | "limit"
> {
  environmentId: string;
  includeDirectories: boolean | "true" | "false";
  includeFiles: boolean | "true" | "false";
  limit?: number | string;
  signal?: AbortSignal;
}

export interface EnvironmentReposArgs {
  environmentId: string;
  signal?: AbortSignal;
}

export type EnvironmentArchiveThreadsResult = EnvironmentArchiveThreadsResponse;
export type EnvironmentCommitResult = CommitActionResponse;
export type EnvironmentGetResult = Environment;
export type EnvironmentPathsResult = WorkspaceSearchPathListResponse;
export type EnvironmentUpdateResult = Environment;
export interface EnvironmentListArgs {
  environmentProviderId?: string;
  /** Only environments with this holder: `"user"`, `"plugin:<pluginId>"` or `"thread:<threadId>"`. */
  heldBy?: EnvironmentHolder;
  hostId?: string;
  instanceKey?: string;
  /**
   * Page size. A caller that needs every row pages with `offset` until a
   * page comes back shorter than its `limit`.
   */
  limit: number;
  /** Rows to skip, in the list's own order; defaults to 0. */
  offset?: number;
  path?: string;
  projectId?: string;
  signal?: AbortSignal;
  status?: EnvironmentStatus;
}
export type EnvironmentListResult = Environment[];
interface EnvironmentCreateBaseArgs {
  projectId: string;
  /** Defaults to the project's default checkout machine. */
  hostId?: string;
  /**
   * Instead of `hostId`: an existing machine, or a new one started from a
   * machine provider for this environment. Experimental: see docs/api_to_audit.md.
   */
  machine?:
    | { type: "existing"; hostId: string }
    | { type: "new"; machineProviderId: string; inputs?: JsonValue | null };
  /**
   * Defaults to the Worktree provider (Personal folder for the personal
   * project). A provider id that starts its own machine is accepted too.
   */
  provider?: { id: string; inputs?: JsonValue };
  name?: string;
  /** Resolve once the environment is ready, and throw if it fails. Defaults to false. */
  wait?: boolean;
  signal?: AbortSignal;
}
/**
 * `hold: "user"` keeps the environment until the user deletes it and lets
 * threads join it. `hold: "plugin"` keeps it for plugin `pluginId`: threads
 * cannot join it, and it loses the hold when that plugin's provider hands it
 * to a new thread from `create`, or when that plugin is disabled or
 * uninstalled. `hold: "thread"` keeps it for thread `threadId`, the way a
 * thread keeps the environment it runs in: bb removes it after that thread is
 * archived or deleted, and a machine started for it belongs to that thread
 * too. Experimental: see docs/api_to_audit.md.
 */
export type EnvironmentCreateArgs = EnvironmentCreateBaseArgs &
  (
    | { hold: "user" }
    | { hold: "plugin"; pluginId: string }
    | { hold: "thread"; threadId: string }
  );
export type EnvironmentCreateResult = Environment;
export interface EnvironmentDeleteArgs {
  environmentId: string;
}
export type EnvironmentDeleteResult = OperationResponse;
export interface EnvironmentListProvidersArgs {
  projectId?: string;
  hostId?: string;
  signal?: AbortSignal;
}
export type EnvironmentListProvidersResult = SystemEnvironmentProvider[];

export interface EnvironmentsArea {
  /** Create an environment before any thread exists; setup runs as for a thread. Experimental: see docs/api_to_audit.md. */
  experimental_create(
    args: EnvironmentCreateArgs,
  ): Promise<EnvironmentCreateResult>;
  experimental_cleanup(
    args: EnvironmentActionArgs & { recover?: boolean },
  ): Promise<OperationResponse>;
  archiveThreads(
    args: EnvironmentActionArgs,
  ): Promise<EnvironmentArchiveThreadsResult>;
  commit(args: EnvironmentCommitArgs): Promise<EnvironmentCommitResult>;
  get(args: EnvironmentGetArgs): Promise<EnvironmentGetResult>;
  /**
   * A page of the environments that match every filter given; `limit`, the
   * page size, is required. `heldBy` is `"user"`, `"plugin:<pluginId>"` or
   * `"thread:<threadId>"`. Destroyed environments are listed only with
   * `status: "destroyed"`.
   */
  list(args: EnvironmentListArgs): Promise<EnvironmentListResult>;
  listProviders(
    args?: EnvironmentListProvidersArgs,
  ): Promise<EnvironmentListProvidersResult>;
  delete(args: EnvironmentDeleteArgs): Promise<EnvironmentDeleteResult>;
  paths(args: EnvironmentPathsArgs): Promise<EnvironmentPathsResult>;
  /** Git repositories of a ready environment: its main folder, extra folders, and repos found inside them. Experimental: see docs/api_to_audit.md. */
  experimental_repos(
    args: EnvironmentReposArgs,
  ): Promise<EnvironmentReposResponse>;
  update(args: EnvironmentUpdateArgs): Promise<EnvironmentUpdateResult>;
}

function environmentUpdateJson(
  args: EnvironmentUpdateArgs,
): UpdateEnvironmentRequest {
  const request: UpdateEnvironmentRequest = {};
  if (args.mergeBaseBranch !== undefined) {
    request.mergeBaseBranch = args.mergeBaseBranch;
  }
  if (args.name !== undefined) {
    request.name = args.name;
  }
  return updateEnvironmentRequestSchema.parse(request);
}

function environmentPathsQuery(
  args: EnvironmentPathsArgs,
): EnvironmentPathsQuery {
  return {
    includeDirectories: booleanQueryValue(args.includeDirectories),
    includeFiles: booleanQueryValue(args.includeFiles),
    limit: decimalQueryValue(args.limit),
    query: args.query,
    ...(args.folders === undefined ? {} : { folders: args.folders }),
  };
}

export function createEnvironmentsArea(
  args: CreateSdkAreaArgs,
): EnvironmentsArea {
  const { transport } = args;
  const area: EnvironmentsArea = {
    async archiveThreads(input) {
      return transport.readJson(
        transport.api.v1.environments[":id"]["archive-threads"].$post({
          param: { id: input.environmentId },
        }),
      );
    },
    async commit(input) {
      const body = await transport.readJson(
        transport.api.v1.environments[":id"].actions.$post({
          param: { id: input.environmentId },
          json: {
            action: "commit",
          },
        }),
      );
      return commitActionResponseSchema.parse(body);
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.environments.$get(
          {
            query: {
              ...(input?.projectId === undefined
                ? {}
                : { projectId: input.projectId }),
              ...(input?.hostId === undefined ? {} : { hostId: input.hostId }),
              ...(input?.environmentProviderId === undefined
                ? {}
                : { environmentProviderId: input.environmentProviderId }),
              ...(input?.heldBy === undefined ? {} : { heldBy: input.heldBy }),
              ...(input?.instanceKey === undefined
                ? {}
                : { instanceKey: input.instanceKey }),
              ...(input?.status === undefined ? {} : { status: input.status }),
              ...(input?.path === undefined ? {} : { path: input.path }),
              ...(input?.limit === undefined
                ? {}
                : { limit: String(input.limit) }),
              ...(input?.offset === undefined
                ? {}
                : { offset: String(input.offset) }),
            },
          },
          ...signalRequestArgs(input?.signal),
        ),
      );
    },
    async listProviders(input) {
      const response = await transport.readJson(
        transport.api.v1.system["environment-providers"].$get(
          {
            query: {
              ...(input?.projectId === undefined
                ? {}
                : { projectId: input.projectId }),
              ...(input?.hostId === undefined ? {} : { hostId: input.hostId }),
            },
          },
          ...signalRequestArgs(input?.signal),
        ),
      );
      return response.providers;
    },
    async experimental_create(input) {
      const body = await transport.readJson(
        transport.api.v1.environments.$post(
          {
            json: {
              projectId: input.projectId,
              ...(input.hostId === undefined ? {} : { hostId: input.hostId }),
              ...(input.machine === undefined
                ? {}
                : { machine: input.machine }),
              ...(input.provider === undefined
                ? {}
                : { provider: input.provider }),
              ...(input.name === undefined ? {} : { name: input.name }),
              heldBy:
                input.hold === "user"
                  ? "user"
                  : input.hold === "thread"
                    ? `thread:${input.threadId}`
                    : `plugin:${input.pluginId}`,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
      let environment = environmentSchema.parse(body);
      if (input.wait !== true) return environment;
      for (;;) {
        input.signal?.throwIfAborted();
        if (environment.status === "ready") return environment;
        if (
          environment.status === "error" ||
          environment.status === "destroyed"
        )
          throw new Error(
            environment.statusMessage ?? "Environment creation failed",
          );
        await waitForNextPoll(1000, input.signal);
        environment = await this.get({
          environmentId: environment.id,
          signal: input.signal,
        });
      }
    },
    async experimental_cleanup(input) {
      return transport.readJson(
        transport.api.v1.environments[":id"]["cleanup"].$post({
          param: { id: input.environmentId },
          query: { recover: input.recover === true ? "true" : "false" },
        }),
      );
    },
    async delete(input) {
      const body = await transport.readJson(
        transport.api.v1.environments[":id"].$delete({
          param: { id: input.environmentId },
        }),
      );
      return operationResponseSchema.parse(body);
    },
    async get(input) {
      const body = await transport.readJson(
        transport.api.v1.environments[":id"].$get(
          {
            param: { id: input.environmentId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
      return environmentSchema.parse(body);
    },
    async experimental_repos(input) {
      const body = await transport.readJson(
        transport.api.v1.environments[":id"].repos.$get(
          { param: { id: input.environmentId } },
          ...signalRequestArgs(input.signal),
        ),
      );
      return environmentReposResponseSchema.parse(body);
    },
    async paths(input) {
      return transport.readJson(
        transport.api.v1.environments[":id"].paths.$get(
          {
            param: { id: input.environmentId },
            query: environmentPathsQuery(input),
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async update(input) {
      return transport.readJson(
        transport.api.v1.environments[":id"].$patch({
          param: { id: input.environmentId },
          json: environmentUpdateJson(input),
        }),
      );
    },
  };
  return Object.assign(
    area,
    createRetiredEnvironmentMembers(createPluginsArea(args).callRpc),
  );
}
