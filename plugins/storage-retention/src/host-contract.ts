import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const diskUsageInputSchema = z
  .object({
    targets: z
      .array(
        z.object({ path: z.string().min(1), perChild: z.boolean() }).strict(),
      )
      .min(1)
      .max(500),
    timeoutMs: z
      .number()
      .int()
      .min(1)
      .max(30 * 60_000),
    largeFileMinBytes: z.number().int().min(1).nullable(),
  })
  .strict();
export type DiskUsageInput = z.infer<typeof diskUsageInputSchema>;
export const measuredTargetSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("measured"),
    path: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    children: z
      .array(
        z.object({
          name: z.string(),
          sizeBytes: z.number().int().nonnegative(),
          empty: z.boolean(),
        }),
      )
      .nullable(),
  }),
  z.object({ outcome: z.literal("missing"), path: z.string() }),
]);
export type MeasuredTarget = z.infer<typeof measuredTargetSchema>;
export const diskUsageOutputSchema = z.object({
  targets: z.array(measuredTargetSchema),
  largeFiles: z.array(
    z.object({
      path: z.string(),
      sizeBytes: z.number().int().nonnegative(),
    }),
  ),
});
export type DiskUsageOutput = z.infer<typeof diskUsageOutputSchema>;
const storageEntriesSchema = z
  .object({
    rootPath: z.string().min(1),
    names: z.array(z.string().min(1)).min(1).max(500),
    recreate: z.boolean(),
  })
  .strict();
export const diskCapacitySchema = z.object({
  totalBytes: z.number().int().nonnegative(),
  freeBytes: z.number().int().nonnegative(),
});
const largeFileTotalsSchema = z.object({
  name: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
});
export type LargeFileTotals = z.infer<typeof largeFileTotalsSchema>;
const minBytesSchema = z.number().int().min(1);
export const developerEntryInspectionSchema = z.object({
  name: z.string(),
  sourcePath: z.string().nullable(),
  sourcePathState: z.enum(["exists", "missing", "unknown"]),
  running: z.boolean(),
});

const absolutePathSchema = z.string().min(1);
const gitWorktreeSkipReasonSchema = z.enum([
  "notWorktree",
  "locked",
  "uncommittedChanges",
  "unsavedCommits",
]);

export const Machine = defineService(
  "bb--storage-retention/machine",
  {
    listGitWorktrees: method({
      input: z
        .object({
          repositoryPaths: z.array(absolutePathSchema).min(1).max(100),
          ownedPaths: z.array(absolutePathSchema),
        })
        .strict(),
      output: z.object({
        repositories: z.array(
          z.object({
            repositoryPath: z.string(),
            mainPath: z.string(),
            worktrees: z.array(
              z.object({
                path: z.string(),
                head: z.string().nullable(),
                branch: z.string().nullable(),
                locked: z.boolean(),
                changedFileCount: z.number().int().nonnegative().nullable(),
                unsavedCommitCount: z.number().int().nonnegative().nullable(),
                lastActivityAt: z.number().nullable(),
              }),
            ),
          }),
        ),
        failures: z.array(
          z.object({ repositoryPath: z.string(), message: z.string() }),
        ),
      }),
    }),
    inspectCheckouts: method({
      input: z
        .object({ paths: z.array(absolutePathSchema).min(1).max(100) })
        .strict(),
      output: z.object({
        checkouts: z.array(
          z.discriminatedUnion("state", [
            z.object({
              path: z.string(),
              state: z.enum(["missing", "notGit", "clean"]),
            }),
            z.object({
              path: z.string(),
              state: z.literal("changed"),
              changedFileCount: z.number().int().positive(),
            }),
          ]),
        ),
      }),
    }),
    inspectGitWorktree: method({
      input: z
        .object({
          repositoryPath: absolutePathSchema,
          path: absolutePathSchema,
        })
        .strict(),
      output: z.object({ reasons: z.array(gitWorktreeSkipReasonSchema) }),
    }),
    removeGitWorktrees: method({
      input: z
        .object({
          repositoryPath: absolutePathSchema,
          paths: z.array(absolutePathSchema).min(1).max(100),
          force: z.boolean(),
        })
        .strict(),
      output: z.object({
        results: z.array(
          z.discriminatedUnion("outcome", [
            z.object({ path: z.string(), outcome: z.literal("removed") }),
            z.object({
              path: z.string(),
              outcome: z.literal("skipped"),
              reasons: z.array(gitWorktreeSkipReasonSchema).min(1),
            }),
            z.object({
              path: z.string(),
              outcome: z.literal("failed"),
              message: z.string(),
            }),
          ]),
        ),
      }),
    }),
    inspectDeveloperEntries: method({
      input: z
        .object({
          rootPath: z.string().min(1),
          names: z.array(z.string().min(1)).max(500),
          candidatePaths: z.array(z.string().min(1)),
        })
        .strict(),
      output: z.object({ entries: z.array(developerEntryInspectionSchema) }),
    }),
    removeDeveloperEntries: method({
      input: z
        .object({
          rootPath: z.string().min(1),
          names: z.array(z.string().min(1)).max(500),
          candidatePaths: z.array(z.string().min(1)),
          mode: z.discriminatedUnion("condition", [
            z.object({ condition: z.literal("checkoutMissing") }).strict(),
            z
              .object({ condition: z.literal("any"), stopRunning: z.boolean() })
              .strict(),
          ]),
        })
        .strict(),
      output: z.object({
        removed: z.array(z.string()),
        running: z.array(z.string()),
        stoppedProcessCount: z.number().int().nonnegative(),
      }),
    }),
    homeDirectory: method({ output: z.string().min(1) }),
    discardLargeFiles: method({
      input: z
        .object({
          rootPath: z.string().min(1),
          names: z.array(z.string().min(1)).min(1).max(500),
          minBytes: minBytesSchema,
        })
        .strict(),
      output: z.object({ removed: z.array(largeFileTotalsSchema) }),
    }),
    measure: method({
      input: diskUsageInputSchema,
      output: diskUsageOutputSchema,
    }),
    capacity: method({
      input: z.object({ path: z.string().min(1) }).strict(),
      output: diskCapacitySchema,
    }),
    discard: method({
      input: storageEntriesSchema,
      output: z.object({ removed: z.array(z.string()) }),
    }),
  },
  { on: "host" },
);
