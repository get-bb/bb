import { z } from "zod";
import { environmentSchema } from "@bb/domain";
import {
  updateEnvironmentRequestSchema,
  environmentPathsQuerySchema,
  workspaceSearchPathListResponseSchema,
  environmentReposResponseSchema,
  commitActionResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  EnvironmentWorkspace,
  EnvironmentEdits,
  EnvironmentCommits,
  type WorkspaceRepo,
  type CommitReceipt,
  type EnvironmentChanges,
} from "@get-bb/plugin/environments";
import type { ProjectPath } from "@get-bb/plugin/projects";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinRead, builtinSource } from "./builtin-service-sources.js";
const id = z.string().min(1);
const target = z.tuple([id]);
const search = z.tuple([
  id,
  environmentPathsQuerySchema.strict().extend({
    limit: z.number().int().positive().optional(),
    includeFiles: z.boolean(),
    includeDirectories: z.boolean(),
  }),
]);
const update = updateEnvironmentRequestSchema.strict();
const patch: z.ZodType<EnvironmentChanges> = z.union([
  update.required({ name: true }),
  update.required({ mergeBaseBranch: true }),
]);
const changes = z.tuple([id, patch]);
const matches: z.ZodType<{ paths: ProjectPath[]; truncated: boolean }> =
  workspaceSearchPathListResponseSchema;
const repos: z.ZodType<{ repos: WorkspaceRepo[]; truncated: boolean }> =
  environmentReposResponseSchema;
const receipt: z.ZodType<CommitReceipt> = commitActionResponseSchema;
type Environments = PluginBbSdk["environments"];
export function builtinEnvironmentWorkspace(
  api: (caller: ServiceCaller) => Environments,
) {
  const read = builtinRead(api);
  return [
    builtinSource(describeService(EnvironmentWorkspace), {
      paths: read(
        search,
        (sdk, [environmentId, input], signal) =>
          sdk.paths({ environmentId, ...input, signal }),
        matches,
      ),
      repos: read(
        target,
        (sdk, [environmentId], signal) =>
          sdk.experimental_repos({ environmentId, signal }),
        repos,
      ),
    }),
    builtinSource(describeService(EnvironmentEdits), {
      async update(caller, ...args) {
        const [environmentId, input] = changes.parse(args);
        return environmentSchema.parse(
          await api(caller).update({ environmentId, ...input }),
        );
      },
    }),
    builtinSource(describeService(EnvironmentCommits), {
      async commit(caller, ...args) {
        const [environmentId] = target.parse(args);
        return receipt.parse(await api(caller).commit({ environmentId }));
      },
    }),
  ];
}
