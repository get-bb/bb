import { z } from "zod";
import { projectSourceSchema, projectSourceFolderSchema } from "@bb/domain";
import {
  createProjectRequestSchema,
  createProjectSourceRequestSchema,
  updateProjectSourceRequestSchema,
  operationResponseSchema,
  projectResponseSchema,
  reorderProjectRequestSchema,
} from "@bb/server-contract";
import { describeService } from "@get-bb/plugin";
import {
  Projects,
  ProjectEdits,
  ProjectSources,
  type Project,
  type ProjectSource,
  type ProjectFolder,
} from "@get-bb/plugin/projects";
import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

const id = z.string().min(1);
const filter = z.strictObject({ includePersonal: z.boolean().optional() });
const path = createProjectRequestSchema.shape.source.shape.path;
const create = z.strictObject({
  name: createProjectRequestSchema.shape.name,
  path,
});
const [local, clone] = createProjectSourceRequestSchema.options;
const source = z.discriminatedUnion("type", [
  local.omit({ hostId: true }),
  clone.omit({ hostId: true }),
]);
const update = z.strictObject({
  path: path.optional(),
  isDefault: z.literal(true).optional(),
});
const project: z.ZodType<Project> = projectResponseSchema;
const checkout: z.ZodType<ProjectSource> = projectSourceSchema;
const folder: z.ZodType<ProjectFolder> = projectSourceFolderSchema;

export function builtinProjects(
  api: (caller: ServiceCaller) => PluginBbSdk["projects"],
) {
  return [
    builtinSource(describeService(Projects), {
      async list(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [query] = z.tuple([filter.optional()]).parse(args);
        const rows = await api(caller).list({ ...query, signal });
        signal.throwIfAborted();
        return project.array().parse(rows);
      },
      async get(caller, ...args) {
        const signal = takeReadSignal(caller, args, 1);
        const [projectId] = z.tuple([id]).parse(args);
        const row = await api(caller).get({ projectId, signal });
        signal.throwIfAborted();
        return project.parse(row);
      },
    }),
    builtinSource(describeService(ProjectEdits), {
      async create(caller, ...args) {
        const [hostId, input] = z.tuple([id, create]).parse(args);
        return project.parse(
          await api(caller).create({
            name: input.name,
            source: { hostId, type: "local_path", path: input.path },
          }),
        );
      },
      async rename(caller, ...args) {
        const [projectId, name] = z.tuple([id, create.shape.name]).parse(args);
        return project.parse(await api(caller).update({ projectId, name }));
      },
      async reorder(caller, ...args) {
        const [projectId, neighbors] = z
          .tuple([id, reorderProjectRequestSchema.strict()])
          .parse(args);
        return project
          .array()
          .parse(await api(caller).reorder({ projectId, ...neighbors }));
      },
      async delete(caller, ...args) {
        const [projectId] = z.tuple([id]).parse(args);
        return operationResponseSchema.parse(
          await api(caller).delete({ projectId }),
        );
      },
    }),
    builtinSource(describeService(ProjectSources), {
      async add(caller, ...args) {
        const [hostId, projectId, input] = z
          .tuple([id, id, source])
          .parse(args);
        return checkout.parse(
          await api(caller).sources.add({ ...input, projectId, hostId }),
        );
      },
      async update(caller, ...args) {
        const [projectId, sourceId, input] = z
          .tuple([id, id, update])
          .parse(args);
        const request = updateProjectSourceRequestSchema.parse({
          type: "local_path",
          ...input,
        });
        return checkout.parse(
          await api(caller).sources.update({ projectId, sourceId, ...request }),
        );
      },
      async remove(caller, ...args) {
        const [projectId, sourceId] = z.tuple([id, id]).parse(args);
        return operationResponseSchema.parse(
          await api(caller).sources.delete({ projectId, sourceId }),
        );
      },
      async folders(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [projectId, sourceId] = z.tuple([id, id]).parse(args);
        const rows = await api(caller).sources.experimental_folders.list({
          projectId,
          sourceId,
          signal,
        });
        signal.throwIfAborted();
        return folder.array().parse(rows);
      },
      async addFolder(caller, ...args) {
        const [projectId, sourceId, value] = z
          .tuple([id, id, path])
          .parse(args);
        return folder.parse(
          await api(caller).sources.experimental_folders.add({
            projectId,
            sourceId,
            path: value,
          }),
        );
      },
      async updateFolder(caller, ...args) {
        const [projectId, sourceId, folderId, value] = z
          .tuple([id, id, id, path])
          .parse(args);
        return folder.parse(
          await api(caller).sources.experimental_folders.update({
            projectId,
            sourceId,
            folderId,
            path: value,
          }),
        );
      },
      async removeFolder(caller, ...args) {
        const [projectId, sourceId, folderId] = z
          .tuple([id, id, id])
          .parse(args);
        return operationResponseSchema.parse(
          await api(caller).sources.experimental_folders.remove({
            projectId,
            sourceId,
            folderId,
          }),
        );
      },
    }),
  ];
}
