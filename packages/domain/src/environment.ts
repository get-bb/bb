import { jsonValueSchema } from "./json-value.js";
import { pluginIdSchema } from "./plugin-id.js";
import { z } from "zod";

export const environmentHolderSchema = z.union([
  z.literal("user"),
  z.templateLiteral(["plugin:", pluginIdSchema]),
  z.templateLiteral(["thread:", z.string().min(1)]),
]);
export type EnvironmentHolder = z.infer<typeof environmentHolderSchema>;

export const threadEnvironmentLinkOriginSchema = z.enum(["made", "attached"]);
export type ThreadEnvironmentLinkOrigin = z.infer<
  typeof threadEnvironmentLinkOriginSchema
>;

export function threadEnvironmentHolder(threadId: string): EnvironmentHolder {
  return `thread:${threadId}`;
}

export function environmentHolderThreadId(
  holder: EnvironmentHolder | null,
): string | null {
  return holder !== null && holder.startsWith("thread:")
    ? holder.slice("thread:".length)
    : null;
}

export function environmentHolderPluginId(
  holder: EnvironmentHolder | null,
): string | null {
  return holder !== null && holder.startsWith("plugin:")
    ? holder.slice("plugin:".length)
    : null;
}

export const environmentMachineSelectionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("existing"), hostId: z.string().min(1) }),
  z.object({
    type: z.literal("new"),
    machineProviderId: z.string().min(1),
    inputs: jsonValueSchema.nullable(),
  }),
]);
export type EnvironmentMachineSelection = z.infer<
  typeof environmentMachineSelectionSchema
>;

export const environmentProviderSelectionSchema = z.object({
  machine: environmentMachineSelectionSchema,
  inputs: jsonValueSchema.nullable(),
});
export type EnvironmentProviderSelection = z.infer<
  typeof environmentProviderSelectionSchema
>;
export const environmentStatusValues = [
  "creating",
  "provisioning",
  "ready",
  "error",
  "destroyed",
] as const;
export const environmentStatusSchema = z.enum(environmentStatusValues);
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;

export const environmentHostLifecycleValues = [
  "active",
  "removing",
  "cleanup-failed",
  "removed",
] as const;
export const environmentHostLifecycleSchema = z.enum(
  environmentHostLifecycleValues,
);
export type EnvironmentHostLifecycle = z.infer<
  typeof environmentHostLifecycleSchema
>;

export function resolveEnvironmentHostLifecycle(
  host: {
    destroyedAt: number | null;
    phase: string;
    teardownStatus: string | null;
  } | null,
): EnvironmentHostLifecycle {
  if (
    host === null ||
    host.destroyedAt !== null ||
    host.phase === "destroyed"
  ) {
    return "removed";
  }
  if (host.phase !== "removing") return "active";
  return host.teardownStatus === "failed" ? "cleanup-failed" : "removing";
}

const WORKSPACE_PROVISION_TYPES = [
  "unmanaged",
  "managed-worktree",
  "personal",
] as const;
export const workspaceProvisionTypeSchema = z.enum(WORKSPACE_PROVISION_TYPES);
export type WorkspaceProvisionType = z.infer<
  typeof workspaceProvisionTypeSchema
>;

const environmentWorkspaceDisplayKindValues = [
  "managed-worktree",
  "unmanaged-worktree",
  "other",
] as const;
export const environmentWorkspaceDisplayKindSchema = z.enum(
  environmentWorkspaceDisplayKindValues,
);
export type EnvironmentWorkspaceDisplayKind = z.infer<
  typeof environmentWorkspaceDisplayKindSchema
>;

export const discoveredWorkspacePropertiesSchema = z.object({
  path: z.string().min(1),
  isGitRepo: z.boolean(),
  isWorktree: z.boolean(),
  branchName: z.string().nullable(),
  defaultBranch: z.string().nullable(),
});
export type DiscoveredWorkspaceProperties = z.infer<
  typeof discoveredWorkspacePropertiesSchema
>;

export const environmentLifecycleSchema = z.object({
  phase: z.enum(["active", "retiring", "teardown", "destroyed"]),
  retireAt: z.number().nullable(),
  teardown: z
    .object({
      status: z.enum(["running", "failed", "removed"]),
      attempt: z.number().int().nonnegative(),
      needsRecovery: z.boolean(),
      message: z.string().optional(),
    })
    .nullable(),
});

export const environmentSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  projectId: z.string(),
  hostId: z.string(),
  path: z.string().nullable(),
  additionalPaths: z.array(
    z.object({ path: z.string(), replaces: z.string().nullable() }),
  ),
  isGitRepo: z.boolean(),
  isWorktree: z.boolean(),
  branchName: z.string().nullable(),
  baseBranch: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  mergeBaseBranch: z.string().nullable(),
  status: environmentStatusSchema,
  statusMessage: z.string().nullable(),
  environmentProviderId: z.string().nullable(),
  lifecycle: environmentLifecycleSchema,
  hostLifecycle: environmentHostLifecycleSchema,
  environmentProviderSelection: environmentProviderSelectionSchema.nullable(),
  environmentProviderInstanceKey: z.string().nullable(),
  managed: z.boolean(),
  heldBy: environmentHolderSchema.nullable(),
  workspaceProvisionType: workspaceProvisionTypeSchema.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Environment = z.infer<typeof environmentSchema>;

type EnvironmentMergeBaseBranchSource = Pick<
  Environment,
  "baseBranch" | "defaultBranch" | "mergeBaseBranch"
>;

export function resolveEnvironmentMergeBaseBranch(
  environment: EnvironmentMergeBaseBranchSource | null | undefined,
): string | undefined {
  return (
    environment?.mergeBaseBranch ??
    environment?.baseBranch ??
    environment?.defaultBranch ??
    undefined
  );
}
