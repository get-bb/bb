import { z } from "zod";
import { operationResponseSchema } from "./operation.js";
import {
  hostTypeSchema,
  jsonValueSchema,
  machineKindSchema,
  permissionModeSchema,
} from "@bb/domain";
import {
  pathsExistRequestSchema,
  providerCliInstallActionKindSchema,
  providerCliInstallEventSchema,
  providerCliInstallRequestSchema,
  type PathsExistRequest,
  type PathsExistResponse,
  type PickFolderResponse,
  type ProviderCliInstallEvent,
  type ProviderCliInstallRequest,
  type ProviderCliStatusResponse,
} from "@bb/host-daemon-contract/local";

export const hostDirectoryQuerySchema = z.object({
  path: z.string().min(1).optional(),
});
export type HostDirectoryQuery = z.infer<typeof hostDirectoryQuerySchema>;

export const hostDirectoryEntrySchema = z.object({
  kind: z.enum(["file", "directory"]),
  name: z.string(),
  path: z.string(),
});

export const hostDirectoryListingSchema = z.object({
  directory: z.string(),
  parent: z.string().nullable(),
  entries: z.array(hostDirectoryEntrySchema),
  roots: z.array(z.string()),
});
export type HostDirectoryListing = z.infer<typeof hostDirectoryListingSchema>;

export const hostDiscoveredRepoSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1),
  lastActivityAt: z.string().datetime(),
  originUrl: z.string().min(1).nullable(),
  projectId: z.string().min(1).nullable(),
});
export type HostDiscoveredRepo = z.infer<typeof hostDiscoveredRepoSchema>;

export const hostDiscoveredReposResponseSchema = z.object({
  repos: z.array(hostDiscoveredRepoSchema),
  truncated: z.boolean(),
  unreadableCount: z.number().int().nonnegative(),
});
export type HostDiscoveredReposResponse = z.infer<
  typeof hostDiscoveredReposResponseSchema
>;

export const hostCloneDefaultPathQuerySchema = z.object({
  projectId: z.string().min(1),
});
export type HostCloneDefaultPathQuery = z.infer<
  typeof hostCloneDefaultPathQuerySchema
>;

export const hostCloneDefaultPathResponseSchema = z
  .object({ path: z.string().min(1) })
  .strict();
export type HostCloneDefaultPathResponse = z.infer<
  typeof hostCloneDefaultPathResponseSchema
>;

export const createHostJoinCodeRequestSchema = z.object({}).strict();
export type CreateHostJoinCodeRequest = z.infer<
  typeof createHostJoinCodeRequestSchema
>;

export const createMachineRequestSchema = z
  .object({
    machineProviderId: z.string().min(1),
    inputs: jsonValueSchema.nullable(),
    key: z.string().min(1).optional(),
    ownerThreadId: z.string().min(1).optional(),
  })
  .strict();
export type CreateMachineRequest = z.infer<typeof createMachineRequestSchema>;

export const hostEnrollmentCommandResponseSchema = z
  .object({
    command: z.string().min(1),
    windowsCommand: z.string().min(1),
    expiresAt: z.number().int().positive(),
  })
  .nullable();
export type HostEnrollmentCommandResponse = z.infer<
  typeof hostEnrollmentCommandResponseSchema
>;

export const hostReconnectResponseSchema = z
  .object({
    command: z.string().min(1),
    windowsCommand: z.string().min(1),
    expiresAt: z.number().int().positive(),
    hostId: z.string().min(1),
  })
  .strict();
export type HostReconnectResponse = z.infer<typeof hostReconnectResponseSchema>;

export const createHostJoinCodeResponseSchema = z.object({
  joinCode: z.string().min(1),
  hostId: z.string().min(1),
  expiresAt: z.number().int().positive(),
});
export type CreateHostJoinCodeResponse = z.infer<
  typeof createHostJoinCodeResponseSchema
>;

export const updateHostRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    kindOverride: machineKindSchema.nullable().optional(),
    notifyWhenOffline: z.boolean().nullable().optional(),
  })
  .strict()
  .refine(
    (request) =>
      request.name !== undefined ||
      request.kindOverride !== undefined ||
      request.notifyWhenOffline !== undefined,
    { message: "Give name, kindOverride or notifyWhenOffline" },
  );
export type UpdateHostRequest = z.infer<typeof updateHostRequestSchema>;

export const updateHostPermissionCeilingRequestSchema = z
  .object({
    maxPermissionMode: permissionModeSchema,
  })
  .strict();
export type UpdateHostPermissionCeilingRequest = z.infer<
  typeof updateHostPermissionCeilingRequestSchema
>;

export const hostActionResponseSchema = operationResponseSchema;
export type HostActionResponse = z.infer<typeof hostActionResponseSchema>;

export const hostRemovalResponseSchema = operationResponseSchema
  .extend({ warnings: z.array(z.string().min(1)) })
  .strict();
export type HostRemovalResponse = z.infer<typeof hostRemovalResponseSchema>;

export const hostRetryUpdateResponseSchema = hostActionResponseSchema;
export type HostRetryUpdateResponse = z.infer<
  typeof hostRetryUpdateResponseSchema
>;

export const hostPathsExistRequestSchema = pathsExistRequestSchema;
export type HostPathsExistRequest = PathsExistRequest;

export type HostPathsExistResponse = PathsExistResponse;

export const hostPickFolderRequestSchema = z
  .object({
    clientHostId: z.string().min(1),
  })
  .strict();
export type HostPickFolderRequest = z.infer<typeof hostPickFolderRequestSchema>;

export type HostPickFolderResponse = PickFolderResponse;

export const hostProviderCliStatusQuerySchema = z.object({
  refresh: z.enum(["true", "false"]).optional(),
});
export type HostProviderCliStatusQuery = z.input<
  typeof hostProviderCliStatusQuerySchema
>;

export type HostProviderCliStatusResponse = ProviderCliStatusResponse;

export const hostProviderCliInstallRequestSchema =
  providerCliInstallRequestSchema;
export type HostProviderCliInstallRequest = ProviderCliInstallRequest;

export const hostProviderCliInstallEventSchema = providerCliInstallEventSchema;
export type HostProviderCliInstallEvent = ProviderCliInstallEvent;

const hostProviderCliInstallJobFields = {
  id: z.string().min(1),
  hostId: z.string().min(1),
  provider: z.string().min(1),
  actionKind: providerCliInstallActionKindSchema,
  startedAt: z.number(),
};
export const hostProviderCliInstallJobSchema = z.discriminatedUnion("state", [
  z.object({ ...hostProviderCliInstallJobFields, state: z.literal("running") }),
  z.object({
    ...hostProviderCliInstallJobFields,
    state: z.literal("completed"),
    finishedAt: z.number(),
    events: z.array(providerCliInstallEventSchema),
  }),
  z.object({
    ...hostProviderCliInstallJobFields,
    state: z.literal("failed"),
    finishedAt: z.number(),
    error: z.string(),
  }),
]);
export type HostProviderCliInstallJob = z.infer<
  typeof hostProviderCliInstallJobSchema
>;
export const hostProviderCliInstallJobResponseSchema = z.object({
  job: hostProviderCliInstallJobSchema,
});
export type HostProviderCliInstallJobResponse = z.infer<
  typeof hostProviderCliInstallJobResponseSchema
>;
export const hostProviderCliInstallJobListResponseSchema = z.object({
  jobs: z.array(hostProviderCliInstallJobSchema),
});
export type HostProviderCliInstallJobListResponse = z.infer<
  typeof hostProviderCliInstallJobListResponseSchema
>;

export const hostListQuerySchema = z.object({
  includeCreating: z.enum(["true", "false"]).optional(),
  ownerThreadId: z.string().min(1).optional(),
  type: hostTypeSchema.optional(),
});
export type HostListQuery = z.input<typeof hostListQuerySchema>;

export const hostGetQuerySchema = z.object({
  includeRemoved: z.enum(["true", "false"]).optional(),
});
export type HostGetQuery = z.input<typeof hostGetQuerySchema>;

export const hostDeleteQuerySchema = z.object({
  force: z.enum(["true", "false"]).optional(),
});
export type HostDeleteQuery = z.input<typeof hostDeleteQuerySchema>;
