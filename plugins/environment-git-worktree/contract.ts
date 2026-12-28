import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";
import { environmentHostProgressSchema } from "bb-environment-provider-host/progress";

export const worktreeBaseBranchSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("named"), name: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("default") }).strict(),
]);
export type WorktreeBaseBranch = z.infer<typeof worktreeBaseBranchSchema>;

export const discoveredWorktreeSchema = z
  .object({
    path: z.string().min(1),
    branch: z.string().nullable(),
    locked: z.boolean(),
    prunable: z.boolean(),
  })
  .strict();
export type DiscoveredWorktree = z.infer<typeof discoveredWorktreeSchema>;

export const ownedBranchSchema = z
  .object({
    name: z.string().min(1),
    repositoryPath: z.string().min(1),
    baseBranch: z.string().min(1).nullable(),
  })
  .strict();

const remoteBaseSchema = z
  .object({
    ref: z.string().min(1),
    commit: z.string().min(1),
    offline: z.boolean(),
  })
  .strict();

export type RemoteBase = z.infer<typeof remoteBaseSchema>;

export const createdFolderWorktreeSchema = z
  .object({
    sourcePath: z.string().min(1),
    path: z.string().min(1),
    baseBranch: z.string().min(1).nullable(),
    ownsBranch: z.boolean(),
  })
  .strict();
export type CreatedFolderWorktree = z.infer<typeof createdFolderWorktreeSchema>;

export const MAX_POOL_SIZE = 4;
export const MAX_FOLDERS = 64;

export const poolSizeSchema = z.number().int().min(0).max(MAX_POOL_SIZE);
export const poolFoldersSchema = z.array(z.string().min(1)).max(MAX_FOLDERS);

const warmPoolStatusSchema = z
  .object({
    pools: z.array(
      z
        .object({
          projectId: z.string().min(1),
          projectName: z.string(),
          size: poolSizeSchema,
          handedOff: z.number().int().min(0),
          missed: z.number().int().min(0),
          checkouts: z.array(
            z
              .object({
                hostId: z.string().min(1),
                hostName: z.string(),
                path: z.string().min(1),
                size: poolSizeSchema,
                hostSize: poolSizeSchema.nullable(),
                folders: poolFoldersSchema,
                ready: z.number().int().min(0),
                preparing: z.number().int().min(0),
                base: z.string().nullable(),
                lastError: z.string().nullable(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
  })
  .strict();
export type WarmPoolStatus = z.infer<typeof warmPoolStatusSchema>;

export const Worktrees = defineService("environment-git-worktree", {
  defaultBaseBranch: method({
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1).nullable(),
      })
      .strict(),
    output: z.object({ branch: z.string().min(1).nullable() }).strict(),
    access: { project: "editor" },
    alias: "defaultBaseBranch",
  }),
  listBranchableFolders: method({
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1),
      })
      .strict(),
    output: z.object({ folders: z.array(z.string().min(1)) }).strict(),
    access: { project: "editor" },
    alias: "listBranchableFolders",
  }),
  listExistingWorktrees: method({
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1),
      })
      .strict(),
    output: z.object({ worktrees: z.array(discoveredWorktreeSchema) }).strict(),
    access: { project: "editor" },
    alias: "listExistingWorktrees",
  }),
  warmPoolStatus: state({
    input: z.object({}).strict(),
    output: warmPoolStatusSchema,
    alias: "warmPoolStatus",
  }),
  setWarmPoolSize: method({
    input: z
      .object({
        projectId: z.string().min(1),
        size: poolSizeSchema,
      })
      .strict(),
    output: warmPoolStatusSchema,
    alias: "setWarmPoolSize",
  }),
  setWarmPoolHostSize: method({
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1),
        size: poolSizeSchema.nullable(),
      })
      .strict(),
    output: warmPoolStatusSchema,
    alias: "setWarmPoolHostSize",
  }),
  setWarmPoolFolders: method({
    input: z
      .object({
        projectId: z.string().min(1),
        hostId: z.string().min(1),
        folders: poolFoldersSchema,
      })
      .strict(),
    output: warmPoolStatusSchema,
    alias: "setWarmPoolFolders",
  }),
  warmPoolsChanged: event(z.object({}).strict(), {
    alias: "warm-pools-changed",
  }),
});

export const WorktreeHost = defineService(
  "environment-git-worktree/host",
  {
    defaultBaseBranch: method({
      input: z.object({ sourcePath: z.string().min(1) }).strict(),
      output: z.object({ branch: z.string().min(1).nullable() }).strict(),
    }),
    listWorktrees: method({
      input: z.object({ sourcePath: z.string().min(1) }).strict(),
      output: z
        .object({ worktrees: z.array(discoveredWorktreeSchema) })
        .strict(),
    }),
    resolveExistingWorktree: method({
      input: z
        .object({
          sourcePath: z.string().min(1),
          path: z.string().min(1),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("resolved"),
            path: z.string().min(1),
            branch: z.string().nullable(),
          })
          .strict(),
        z
          .object({ status: z.literal("failed"), message: z.string().min(1) })
          .strict(),
      ]),
    }),
    create: method({
      input: z
        .object({
          operationId: z.string().min(1),
          sourcePath: z.string().min(1),
          pathKey: z.string().min(1),
          branchName: z.string().min(1).nullable(),
          baseBranch: worktreeBaseBranchSchema,
          branchMode: z.enum(["reset", "reuse-existing"]),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("created"),
            path: z.string().min(1),
            baseBranch: z.string().min(1).nullable(),
            ownsBranch: z.boolean(),
          })
          .strict(),
        z
          .object({ status: z.literal("failed"), message: z.string().min(1) })
          .strict(),
      ]),
    }),
    listFolderRepositories: method({
      input: z.object({ paths: z.array(z.string().min(1)) }).strict(),
      output: z.object({ paths: z.array(z.string().min(1)) }).strict(),
    }),
    createFolders: method({
      input: z
        .object({
          operationId: z.string().min(1),
          sourcePath: z.string().min(1),
          path: z.string().min(1),
          folders: z.array(z.string().min(1)).min(1),
          branchName: z.string().min(1).nullable(),
          branchMode: z.enum(["reset", "reuse-existing"]),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("created"),
            folders: z.array(createdFolderWorktreeSchema),
          })
          .strict(),
        z
          .object({ status: z.literal("failed"), message: z.string().min(1) })
          .strict(),
      ]),
    }),
    nameBranch: method({
      input: z
        .object({
          operationId: z.string().min(1),
          sourcePath: z.string().min(1),
          path: z.string().min(1),
          branchName: z.string().min(1),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z.object({ status: z.literal("named") }).strict(),
        z
          .object({ status: z.literal("failed"), message: z.string().min(1) })
          .strict(),
      ]),
    }),
    refreshPoolBase: method({
      input: z
        .object({
          sourcePath: z.string().min(1),
          memberPaths: z.array(z.string().min(1)),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z
          .object({
            status: z.literal("refreshed"),
            ref: z.string().min(1).nullable(),
            commit: z.string().min(1).nullable(),
            members: z.array(
              z
                .object({
                  path: z.string().min(1),
                  head: z.string().min(1).nullable(),
                  branch: z.string().min(1).nullable(),
                  onBase: z.boolean(),
                })
                .strict(),
            ),
          })
          .strict(),
        z.object({ status: z.literal("no-repository") }).strict(),
      ]),
    }),
    claimPoolMember: method({
      input: z
        .object({
          sourcePath: z.string().min(1),
          path: z.string().min(1),
          placeholder: z.string().min(1),
          base: remoteBaseSchema.nullable(),
          checkTimeoutMs: z.number().int().positive(),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z.object({ status: z.literal("no-base") }).strict(),
        z.object({ status: z.literal("timed-out") }).strict(),
        z
          .object({
            status: z.literal("base-unavailable"),
            reason: z.string().min(1),
          })
          .strict(),
        z
          .object({
            status: z.literal("usable"),
            base: remoteBaseSchema,
            head: z.string().min(1),
          })
          .strict(),
        z
          .object({
            status: z.literal("refused"),
            base: remoteBaseSchema,
            reason: z.string().min(1),
          })
          .strict(),
        z
          .object({ status: z.literal("busy"), base: remoteBaseSchema })
          .strict(),
      ]),
    }),
    nameHandedOffBranch: method({
      input: z
        .object({
          path: z.string().min(1),
          fromBranch: z.string().min(1),
          toBranch: z.string().min(1),
        })
        .strict(),
      output: z.null(),
    }),
    restorePoolMember: method({
      input: z
        .object({
          sourcePath: z.string().min(1),
          path: z.string().min(1),
          placeholder: z.string().min(1),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z.object({ status: z.literal("intact") }).strict(),
        z.object({ status: z.literal("restored") }).strict(),
        z
          .object({
            status: z.literal("used"),
            branch: z.string().min(1).nullable(),
          })
          .strict(),
      ]),
    }),
    remove: method({
      input: z
        .object({
          operationId: z.string().min(1),
          pathKey: z.string().min(1),
          path: z.string().min(1).nullable(),
          ownedBranch: ownedBranchSchema.nullable(),
          folderBranches: z.array(ownedBranchSchema),
        })
        .strict(),
      output: z.discriminatedUnion("status", [
        z.object({ status: z.literal("removed") }).strict(),
        z
          .object({ status: z.literal("failed"), message: z.string().min(1) })
          .strict(),
      ]),
    }),
    progress: event(environmentHostProgressSchema),
  },
  { on: "host" },
);
