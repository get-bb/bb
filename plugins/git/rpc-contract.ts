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

export const gitRpcContract = defineRpcContract({
  status: {
    experimental_description:
      "Git status of each environment's folder, keyed by environment id. Branch comparison uses the environment's merge base.",
    input: z
      .object({
        keys: z.array(z.string().min(1)).min(1).max(GIT_STATUS_MAX_KEYS),
      })
      .strict(),
    output: z.record(z.string(), gitStatusRowSchema),
    keyTags: (key) => [gitStatusTag(key)],
  },
  otherRepoChanges: {
    experimental_description:
      "Uncommitted change counts of each environment's repositories other than its main one, keyed by environment id. repos is null when the environment has none.",
    input: z
      .object({
        keys: z.array(z.string().min(1)).min(1).max(GIT_STATUS_MAX_KEYS),
      })
      .strict(),
    output: z.record(z.string(), gitOtherRepoChangesRowSchema),
    keyTags: (key) => [gitFilesTag(key)],
  },
  workspaceStatus: {
    experimental_description:
      "Git status of one environment's folder, compared with mergeBaseBranch when given.",
    input: environmentInputSchema
      .extend({ mergeBaseBranch: gitBranchNameSchema.optional() })
      .strict(),
    output: gitStatusResultSchema,
    tags: ({ environmentId }) => [gitStatusTag(environmentId)],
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
    tags: ({ environmentId }) => [gitFilesTag(environmentId)],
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
    tags: ({ environmentId }) => [gitFilesTag(environmentId)],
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
    tags: ({ environmentId }) => [gitFilesTag(environmentId)],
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
    tags: ({ environmentId }) => [gitRefsTag(environmentId)],
  },
  fetchRemoteBranches: {
    experimental_description:
      "Start a background fetch of origin, or of the only remote when there is no origin, for an environment's repository, at most once every 30 seconds per repository. Refreshed branches arrive through branches.",
    input: environmentInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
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
    tags: ({ environmentId }) => [gitViewedTag(environmentId)],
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
  refresh: {
    experimental_description:
      "Drop an environment's cached git reads and refresh every view of them, for example after a commit.",
    input: environmentInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
  },
});

function fromV1<Input, Output>(
  name: string,
  {
    input,
    output,
    experimental_description,
  }: { input: Input; output: Output; experimental_description?: string },
) {
  return {
    input,
    output,
    description: experimental_description ?? "",
    alias: { method: name, discoverable: true },
  };
}

export const Git = defineService(
  "bb--git",
  {
    status: state({
      ...fromV1("status", gitRpcContract.status),
      keyTags: (key) => [gitStatusTag(key)],
    }),
    otherRepoChanges: state({
      ...fromV1("otherRepoChanges", gitRpcContract.otherRepoChanges),
      keyTags: (key) => [gitFilesTag(key)],
    }),
    workspaceStatus: state({
      ...fromV1("workspaceStatus", gitRpcContract.workspaceStatus),
      tags: ({ input }) => [gitStatusTag(input.environmentId)],
    }),
    diff: state({
      ...fromV1("diff", gitRpcContract.diff),
      tags: ({ input }) => [gitFilesTag(input.environmentId)],
    }),
    files: state({
      ...fromV1("files", gitRpcContract.files),
      tags: ({ input }) => [gitFilesTag(input.environmentId)],
    }),
    patches: state({
      ...fromV1("patches", gitRpcContract.patches),
      keyTags: () => [],
    }),
    repos: state({
      ...fromV1("repos", gitRpcContract.repos),
      tags: ({ input }) => [gitFilesTag(input.environmentId)],
    }),
    fileSide: method(fromV1("fileSide", gitRpcContract.fileSide)),
    branches: state({
      ...fromV1("branches", gitRpcContract.branches),
      tags: ({ input }) => [gitRefsTag(input.environmentId)],
    }),
    fetchRemoteBranches: method(
      fromV1("fetchRemoteBranches", gitRpcContract.fetchRemoteBranches),
    ),
    viewed: state({
      ...fromV1("viewed", gitRpcContract.viewed),
      tags: ({ input }) => [gitViewedTag(input.environmentId)],
    }),
    markViewed: method(fromV1("markViewed", gitRpcContract.markViewed)),
    clearViewed: method(fromV1("clearViewed", gitRpcContract.clearViewed)),
    setMergeBase: method(fromV1("setMergeBase", gitRpcContract.setMergeBase)),
    refresh: method(fromV1("refresh", gitRpcContract.refresh)),
  },
  {
    description:
      "Git status, changed files, diffs and Viewed marks for bb environments.",
    formerly: {
      "bb--git:workingTree": {
        status: "status",
        files: "files",
        diff: "diff",
        repos: "repos",
        otherRepoChanges: "otherRepoChanges",
      },
    },
  },
);
