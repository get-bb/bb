import * as v from "valibot";
import { defineService, local } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
const environmentId = v.nullable(id);
const installed = v.pipe(v.string(), v.regex(/^skill_[a-f0-9]{64}$/u));
const revision = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/u));
const workspace = { projectId: id, environmentId };
const scope = v.strictObject(workspace);
const summary = v.object({
  id: installed,
  name: v.string(),
  description: v.nullable(v.string()),
  providers: v.array(id),
  scope: v.picklist([
    "bb-builtin",
    "bb-user",
    "bb-project",
    "provider-user",
    "provider-project",
    "shared-user",
    "shared-project",
    "plugin",
  ]),
  pluginId: v.nullable(id),
  filePath: v.string(),
  manageable: v.boolean(),
  registrySkillId: v.nullable(id),
});
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0));
const registrySkill = v.object({
  id,
  source: id,
  skillId: id,
  name: id,
  installs: count,
  stars: v.nullable(count),
  installUrl: v.nullable(v.pipe(id, v.url())),
  url: v.pipe(id, v.url()),
  topic: v.nullable(v.string()),
  summary: v.nullable(v.string()),
});
const pageSize = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const search = v.strictObject({
  query: v.optional(v.string()),
  page: v.optional(count),
  perPage: v.optional(pageSize),
});
const page = v.object({
  skills: v.array(registrySkill),
  pagination: v.object({
    page: count,
    perPage: pageSize,
    total: count,
    hasMore: v.boolean(),
  }),
  ranking: v.picklist(["trending", "all-time"]),
});
const content = v.strictObject({
  ...workspace,
  path: v.pipe(id, v.maxLength(4096)),
});
const update = v.strictObject({
  ...workspace,
  content: v.pipe(id, v.maxLength(1000000)),
  revision,
});
const detail = v.object({
  id,
  source: id,
  skillId: id,
  hash: v.nullable(v.string()),
  files: v.nullable(v.array(v.object({ path: id, contents: v.string() }))),
});
const skillFiles = v.object({ files: v.array(id), truncated: v.boolean() });
const skillContent = v.object({ content: v.string(), revision });

export const skillQueries = {
  list: {
    args: v.strictTuple([id, v.strictObject({ environmentId })]),
    output: v.object({ skills: v.array(summary) }),
  },
  files: { args: v.strictTuple([installed, scope]), output: skillFiles },
  read: { args: v.strictTuple([installed, content]), output: skillContent },
  update: {
    args: v.strictTuple([installed, update]),
    output: v.object({ filePath: id, revision }),
  },
  remove: {
    args: v.strictTuple([installed, scope]),
    output: v.object({ deletedPath: id }),
  },
};
export const registryQueries = {
  search: { args: v.strictTuple([search]), output: page },
  get: { args: v.strictTuple([id]), output: registrySkill },
  entries: {
    args: v.strictTuple([
      v.pipe(v.array(id), v.minLength(1), v.maxLength(200)),
    ]),
    output: v.object({ entries: v.array(registrySkill) }),
  },
  detail: {
    args: v.strictTuple([id, v.strictObject({ source: id })]),
    output: detail,
  },
  repositoryStars: {
    args: v.strictTuple([id]),
    output: v.object({ stars: count }),
  },
  install: {
    args: v.strictTuple([id]),
    output: v.object({ ok: v.literal(true), filePath: id }),
  },
};
type Location = v.InferInput<typeof scope>;
export const Skills = defineService("skills", {
  list: local<
    (
      projectId: string,
      input: Pick<Location, "environmentId">,
      signal?: AbortSignal,
    ) => Promise<v.InferOutput<typeof skillQueries.list.output>>
  >(),
  files:
    local<
      (
        skillId: string,
        input: Location,
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof skillFiles>>
    >(),
  read: local<
    (
      skillId: string,
      input: v.InferInput<typeof content>,
      signal?: AbortSignal,
    ) => Promise<v.InferOutput<typeof skillContent>>
  >(),
  update:
    local<
      (
        skillId: string,
        input: v.InferInput<typeof update>,
      ) => Promise<v.InferOutput<typeof skillQueries.update.output>>
    >(),
  remove:
    local<
      (
        skillId: string,
        input: Location,
      ) => Promise<v.InferOutput<typeof skillQueries.remove.output>>
    >(),
});
export const SkillRegistry = defineService("skills/registry", {
  search:
    local<
      (
        input: v.InferInput<typeof search>,
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof page>>
    >(),
  get: local<
    (
      registrySkillId: string,
      signal?: AbortSignal,
    ) => Promise<v.InferOutput<typeof registrySkill>>
  >(),
  entries:
    local<
      (
        ids: readonly string[],
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof registryQueries.entries.output>>
    >(),
  detail:
    local<
      (
        skillId: string,
        input: { source: string },
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof detail>>
    >(),
  repositoryStars:
    local<
      (
        source: string,
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof registryQueries.repositoryStars.output>>
    >(),
  install:
    local<
      (
        registrySkillId: string,
      ) => Promise<v.InferOutput<typeof registryQueries.install.output>>
    >(),
});
