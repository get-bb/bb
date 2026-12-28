import { defineService, method, state } from "@get-bb/plugin";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { gitBranchNameSchema, isValidGitBranchName } from "@bb/domain";
import {
  GIT_DIFF_MAX_DIFF_BYTES,
  GIT_DIFF_MAX_FILE_LIST_BYTES,
  GIT_PATCHES_MAX_KEYS,
  GIT_STATUS_MAX_KEYS,
  GIT_VIEWED_MAX_PATHS,
  gitDiffRepoSchema,
  gitDiffResultSchema,
  gitFileSideQuerySchema,
  gitFileSideResultSchema,
  gitFilesResultSchema,
  gitFilesTag,
  gitOtherRepoChangesRowSchema,
  gitPatchResultSchema,
  gitRefsTag,
  gitStatusResultSchema,
  gitStatusRowSchema,
  gitStatusTag,
  gitViewedFileSchema,
  gitViewedTag,
  workspaceDiffTargetSchema,
} from "./contract.js";
import {
  BRANCH_LIST_LIMIT_MAX,
  BRANCH_LIST_QUERY_MAX_LENGTH,
  gitBranchOptionsSchema,
} from "bb-environment-provider-host/git-types";

const gitDiffQuerySchema = workspaceDiffTargetSchema.refine(
  (target) =>
    !("mergeBaseBranch" in target) ||
    isValidGitBranchName(target.mergeBaseBranch),
  { message: "Invalid git branch name" },
);

const environmentInputSchema = z
  .object({ environmentId: z.string().min(1) })
  .strict();

const calls = {
  status: {
    experimental_description:
      "Git status of each environment's folder, keyed by environment id. Branch comparison uses the environment's merge base.",
    input: z
      .object({
        keys: z.array(z.string().min(1)).min(1).max(GIT_STATUS_MAX_KEYS),
      })
      .strict(),
    output: z.record(z.string(), gitStatusRowSchema),
    keyTags: (key: string) => [gitStatusTag(key)],
  },
  workspaceStatus: {
    experimental_description:
      "Git status of one environment's folder, compared with mergeBaseBranch when given.",
    input: environmentInputSchema
      .extend({ mergeBaseBranch: gitBranchNameSchema.optional() })
      .strict(),
    output: gitStatusResultSchema,
    tags: ({ environmentId }: { environmentId: string }) => [
      gitStatusTag(environmentId),
    ],
  },
  diff: {
    experimental_description:
      "The unified diff, file list and shortstat for one environment and target.",
    input: environmentInputSchema
      .extend({
        target: gitDiffQuerySchema,
        maxDiffBytes: z
          .number()
          .int()
          .min(1)
          .max(GIT_DIFF_MAX_DIFF_BYTES)
          .optional(),
        maxFileListBytes: z
          .number()
          .int()
          .min(1)
          .max(GIT_DIFF_MAX_FILE_LIST_BYTES)
          .optional(),
      })
      .strict(),
    output: gitDiffResultSchema,
    tags: ({ environmentId }: { environmentId: string }) => [
      gitFilesTag(environmentId),
    ],
  },
  files: {
    experimental_description:
      "Changed files with per-file line counts for one environment and target, with patches for small files.",
    input: environmentInputSchema
      .extend({
        target: gitDiffQuerySchema,
        ignoreWhitespace: z.boolean(),
      })
      .strict(),
    output: gitFilesResultSchema,
    tags: ({ environmentId }: { environmentId: string }) => [
      gitFilesTag(environmentId),
    ],
  },
  patches: {
    experimental_description:
      "One file's patch per key. Build keys with the contract's gitPatchKey from a files entry's path and revision.",
    input: z
      .object({
        keys: z.array(z.string().min(1)).min(1).max(GIT_PATCHES_MAX_KEYS),
      })
      .strict(),
    output: z.record(z.string(), gitPatchResultSchema),
    keyTags: () => [],
  },
  repos: {
    experimental_description:
      "Git repositories of an environment: its main folder, extra folders, and repos found inside them. Empty when there are none.",
    input: environmentInputSchema,
    output: z
      .object({ repos: z.array(gitDiffRepoSchema.omit({ error: true })) })
      .strict(),
    tags: ({ environmentId }: { environmentId: string }) => [
      gitFilesTag(environmentId),
    ],
  },
  fileSide: {
    experimental_description:
      "The old or new side of one changed file, for expanding diff context.",
    input: environmentInputSchema
      .extend({ query: gitFileSideQuerySchema })
      .strict(),
    output: gitFileSideResultSchema,
  },
  branches: {
    experimental_description:
      "Local and remote branches to compare an environment against.",
    input: environmentInputSchema
      .extend({
        query: z.string().max(BRANCH_LIST_QUERY_MAX_LENGTH).optional(),
        limit: z.number().int().min(1).max(BRANCH_LIST_LIMIT_MAX).optional(),
        selectedBranch: gitBranchNameSchema.optional(),
      })
      .strict(),
    output: gitBranchOptionsSchema,
    tags: ({ environmentId }: { environmentId: string }) => [
      gitRefsTag(environmentId),
    ],
  },
  viewed: {
    experimental_description:
      "Files marked Viewed for an environment and diff target.",
    input: environmentInputSchema
      .extend({
        target: gitDiffQuerySchema,
        paths: z
          .array(z.string().min(1).max(4096))
          .max(GIT_VIEWED_MAX_PATHS)
          .optional(),
      })
      .strict(),
    output: z.object({ files: z.array(gitViewedFileSchema) }).strict(),
    tags: ({ environmentId }: { environmentId: string }) => [
      gitViewedTag(environmentId),
    ],
  },
  markViewed: {
    experimental_description:
      "Mark a file Viewed at a revision returned by files.",
    input: environmentInputSchema
      .extend({
        target: gitDiffQuerySchema,
        path: z.string().min(1).max(4096),
        revision: z.string().min(1).max(1024),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  clearViewed: {
    experimental_description:
      "Clear one file's Viewed mark, or every mark for the target.",
    input: environmentInputSchema
      .extend({
        target: gitDiffQuerySchema,
        path: z.string().min(1).max(4096).optional(),
      })
      .strict(),
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  refresh: {
    experimental_description:
      "Drop an environment's cached git reads and refresh every view of them, for example after a commit.",
    input: environmentInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
  },
};
const ownCalls = {
  otherRepoChanges: {
    experimental_description:
      "Uncommitted change counts of each environment's repositories other than its main one, keyed by environment id. repos is null when the environment has none.",
    input: z
      .object({
        keys: z.array(z.string().min(1)).min(1).max(GIT_STATUS_MAX_KEYS),
      })
      .strict(),
    output: z.record(z.string(), gitOtherRepoChangesRowSchema),
    keyTags: (key: string) => [gitFilesTag(key)],
  },
  fetchRemoteBranches: {
    experimental_description:
      "Start a background fetch of origin, or of the only remote when there is no origin, for an environment's repository, at most once every 30 seconds per repository. Refreshed branches arrive through branches.",
    input: environmentInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  setMergeBase: {
    experimental_description:
      "Compare an environment against a branch, or null for its default.",
    input: environmentInputSchema
      .extend({ mergeBaseBranch: gitBranchNameSchema.nullable() })
      .strict(),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true) }).strict(),
      z
        .object({
          ok: z.literal(false),
          environmentStatus: z.enum([
            "creating",
            "provisioning",
            "ready",
            "error",
            "destroyed",
          ]),
        })
        .strict(),
    ]),
  },
};
export const gitRpcContract = defineRpcContract({ ...calls, ...ownCalls });

const forEnvironment = <Method extends string>(
  method: Method,
  role: "viewer" | "editor" = "viewer",
) => ({
  id: z.string().min(1),
  access: { environment: role },
  alias: { method, id: "environmentId", discoverable: true },
});
const without = { environmentId: true } as const;

const members = {
  status: state({
    description: calls.status.experimental_description,
    input: calls.status.input,
    output: calls.status.output,
    keyTags: calls.status.keyTags,
    access: { environment: "viewer" },
    alias: { method: "status", discoverable: true },
  }),
  workspaceStatus: state({
    ...forEnvironment("workspaceStatus"),
    description: calls.workspaceStatus.experimental_description,
    input: calls.workspaceStatus.input.omit(without).optional(),
    output: calls.workspaceStatus.output,
    tags: ({ id }) => [gitStatusTag(id)],
  }),
  diff: state({
    ...forEnvironment("diff"),
    description: calls.diff.experimental_description,
    input: calls.diff.input.omit(without),
    output: calls.diff.output,
    tags: ({ id }) => [gitFilesTag(id)],
  }),
  files: state({
    ...forEnvironment("files"),
    description: calls.files.experimental_description,
    input: calls.files.input.omit(without),
    output: calls.files.output,
    tags: ({ id }) => [gitFilesTag(id)],
  }),
  patches: state({
    description: calls.patches.experimental_description,
    input: calls.patches.input,
    output: calls.patches.output,
    keyTags: calls.patches.keyTags,
    // The environment is inside each key.
    access: "everyone",
    alias: { method: "patches", discoverable: true },
  }),
  repos: state({
    ...forEnvironment("repos"),
    description: calls.repos.experimental_description,
    output: calls.repos.output,
    tags: ({ id }) => [gitFilesTag(id)],
  }),
  fileSide: method({
    ...forEnvironment("fileSide"),
    description: calls.fileSide.experimental_description,
    input: calls.fileSide.input.omit(without),
    output: calls.fileSide.output,
  }),
  branches: state({
    ...forEnvironment("branches"),
    description: calls.branches.experimental_description,
    input: calls.branches.input.omit(without).optional(),
    output: calls.branches.output,
    tags: ({ id }) => [gitRefsTag(id)],
  }),
  viewed: state({
    ...forEnvironment("viewed"),
    description: calls.viewed.experimental_description,
    input: calls.viewed.input.omit(without),
    output: calls.viewed.output,
    tags: ({ id }) => [gitViewedTag(id)],
  }),
  markViewed: method({
    ...forEnvironment("markViewed", "editor"),
    description: calls.markViewed.experimental_description,
    input: calls.markViewed.input.omit(without),
    output: calls.markViewed.output,
  }),
  clearViewed: method({
    ...forEnvironment("clearViewed", "editor"),
    description: calls.clearViewed.experimental_description,
    input: calls.clearViewed.input.omit(without),
    output: calls.clearViewed.output,
  }),
  refresh: method({
    ...forEnvironment("refresh"),
    description: calls.refresh.experimental_description,
    output: calls.refresh.output,
  }),
};
const description =
  "Git status, changed files, diffs and Viewed marks for bb environments.";

const version = "2.0";

export const Git = defineService("bb--git", members, { description, version });

export const GitService = defineService(
  "bb--git",
  {
    ...members,
    otherRepoChanges: state({
      description: ownCalls.otherRepoChanges.experimental_description,
      input: ownCalls.otherRepoChanges.input,
      output: ownCalls.otherRepoChanges.output,
      keyTags: ownCalls.otherRepoChanges.keyTags,
      access: { environment: "viewer" },
      alias: { method: "otherRepoChanges", discoverable: true },
    }),
    fetchRemoteBranches: method({
      ...forEnvironment("fetchRemoteBranches"),
      description: ownCalls.fetchRemoteBranches.experimental_description,
      output: ownCalls.fetchRemoteBranches.output,
    }),
    setMergeBase: method({
      ...forEnvironment("setMergeBase", "editor"),
      description: ownCalls.setMergeBase.experimental_description,
      input: ownCalls.setMergeBase.input.omit(without),
      output: ownCalls.setMergeBase.output,
    }),
  },
  {
    description,
    version,
  },
);
