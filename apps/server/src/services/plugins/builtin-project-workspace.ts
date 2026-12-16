import { z } from "zod";
import { projectExecutionDefaultsSchema } from "@bb/domain";
import {
  commandListResponseSchema,
  copyProjectAttachmentsRequestSchema,
  operationResponseSchema,
  projectBranchesQuerySchema,
  projectBranchesResponseSchema,
  projectFilesQuerySchema,
  uploadedPromptAttachmentSchema,
  workspaceFileListResponseSchema,
  workspaceSearchPathListResponseSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  ProjectWorkspace,
  ProjectExecution,
  ProjectAttachments,
  type ProjectPath,
  type ProjectCheckout,
  type ProjectCommand,
  type ProjectAttachment,
} from "@get-bb/plugin/projects";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const limit = z.number().int().positive().optional();
function routed<T extends z.ZodRawShape>(shape: T) {
  return z.union([
    z.strictObject({
      ...shape,
      hostId: id,
      environmentId: z.never().optional(),
    }),
    z.strictObject({
      ...shape,
      environmentId: id.optional(),
      hostId: z.never().optional(),
    }),
  ]);
}
const filter = { query: projectFilesQuerySchema.shape.query, limit };
const files = z.tuple([id, routed(filter)]);
const paths = z.tuple([
  id,
  routed({
    ...filter,
    includeFiles: z.boolean(),
    includeDirectories: z.boolean(),
    folders: z.enum(["main", "extra"]).optional(),
  }),
]);
const content = z.tuple([id, routed({ path: id })]);
const commands = z.tuple([id, routed({ provider: id })]);
const branches = z.tuple([
  id,
  id,
  projectBranchesQuerySchema.omit({ hostId: true }).extend({ limit }),
]);
const execution = { providerId: id, model: id };
const options = z.tuple([
  id,
  routed({
    providerId: id.optional(),
    model: id.optional(),
    parentThreadId: id.optional(),
  }),
]);
const sizeBytes = z.number().int().nonnegative();
const bytes = z.instanceof(Uint8Array);
const upload = z.strictObject({
  filename: id,
  bytes,
  mimeType: z.string().optional(),
});
const blob = z.object({ bytes, mimeType: id, sizeBytes });
const snapshot = z.object({
  content: z.string(),
  contentEncoding: z.enum(["utf8", "base64"]),
  mimeType: id,
  sizeBytes,
});
const checkouts: z.ZodType<ProjectCheckout> = projectBranchesResponseSchema;
const matches: z.ZodType<{ paths: ProjectPath[]; truncated: boolean }> =
  workspaceSearchPathListResponseSchema;
const available: z.ZodType<{ commands: ProjectCommand[] }> =
  commandListResponseSchema;
const uploaded: z.ZodType<ProjectAttachment> = uploadedPromptAttachmentSchema;

type Api = Pick<PluginBbSdk, "projects" | "environments">;
export function builtinProjectWorkspace(api: (caller: ServiceCaller) => Api) {
  function read<A extends unknown[], R>(
    args: z.ZodType<A> & { def: { items: readonly unknown[] } },
    get: (client: Api, input: A, signal: AbortSignal) => Promise<R>,
    response: z.ZodType<R>,
  ) {
    return async (caller: ServiceCaller, ...values: unknown[]) => {
      const signal = takeReadSignal(caller, values, args.def.items.length);
      const query = args.parse(values);
      const data = await get(api(caller), query, signal);
      signal.throwIfAborted();
      return response.parse(data);
    };
  }
  return [
    builtinSource(describeService(ProjectWorkspace), {
      files: read(
        files,
        ({ projects }, [projectId, input], signal) =>
          projects.files({ projectId, ...input, signal }),
        workspaceFileListResponseSchema,
      ),
      paths: read(
        paths,
        ({ projects }, [projectId, input], signal) =>
          projects.paths({ projectId, ...input, signal }),
        matches,
      ),
      commands: read(
        commands,
        ({ projects }, [projectId, input], signal) =>
          projects.commands({ projectId, ...input, signal }),
        available,
      ),
      branches: read(
        branches,
        ({ projects }, [hostId, projectId, input], signal) =>
          projects.branches({ hostId, projectId, ...input, signal }),
        checkouts,
      ),
      read: read(
        content,
        async ({ projects, environments }, [projectId, input], signal) => {
          if (input.environmentId !== undefined) {
            const env = await environments.get({
              environmentId: input.environmentId,
              signal,
            });
            signal.throwIfAborted();
            if (env.projectId !== projectId)
              throw Error("Environment belongs to another project");
          }
          return projects.fileContent({ projectId, ...input, signal });
        },
        snapshot,
      ),
    }),
    builtinSource(describeService(ProjectExecution), {
      defaults: read(
        z.tuple([id]),
        ({ projects }, [projectId], signal) =>
          projects.defaultExecutionOptions({ projectId, signal }),
        projectExecutionDefaultsSchema.nullable(),
      ),
      forNewThread: read(
        options,
        ({ projects }, [projectId, input], signal) =>
          projects.newThreadExecution({ projectId, ...input, signal }),
        z.object(execution),
      ),
    }),
    builtinSource(describeService(ProjectAttachments), {
      read: read(
        z.tuple([id, id]),
        ({ projects }, [projectId, path], signal) =>
          projects.attachments.read({ projectId, path, signal }),
        blob,
      ),
      async copy(caller, ...args) {
        const [projectId, input] = z
          .tuple([id, copyProjectAttachmentsRequestSchema])
          .parse(args);
        return operationResponseSchema.parse(
          await api(caller).projects.attachments.copy({ projectId, ...input }),
        );
      },
      async upload(caller, ...args) {
        const [projectId, { filename, bytes: clientFile, mimeType }] = z
          .tuple([id, upload])
          .parse(args);
        return uploaded.parse(
          await api(caller).projects.attachments.upload({
            projectId,
            filename,
            clientFile,
            mimeType,
          }),
        );
      },
    }),
  ];
}
