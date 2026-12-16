import { defineService, local } from "./contract.js";
import type { Json } from "./schema.js";
import type { ThreadDetail } from "./thread-directory.js";
import type { TurnExecution } from "./queue.js";

type Teardown = {
  status: "running" | "failed" | "removed";
  attempt: number;
  needsRecovery: boolean;
};
type Kind = "desktop" | "laptop" | "server" | "cloud";
export interface MachineInfo {
  id: string;
  name: string;
  type: "persistent" | "ephemeral";
  status: "connected" | "disconnected";
  machineProviderId: string | null;
  ownerThreadId: string | null;
  kind: Kind | null;
  detectedKind: Kind | null;
  kindOverride: Kind | null;
  os: {
    family: "macos" | "windows" | "linux" | "other";
    id: string | null;
    idLike: string[];
    name: string | null;
    version: string | null;
  } | null;
  model: string | null;
  notifyWhenOffline: boolean | null;
  warnWhenOffline: boolean;
  lifecycle: {
    phase:
      | "creating"
      | "active"
      | "suspending"
      | "suspended"
      | "resuming"
      | "removing"
      | "destroyed";
    suspendedAt: number | null;
    message: string | null;
    pendingLog: string;
    teardown: (Teardown & { blockedByEnvironmentId: string | null }) | null;
  };
  maxPermissionMode: TurnExecution["permissionMode"];
  lastSeenAt: number | null;
  route: {
    providerId: string;
    kind: "local-network" | "private-overlay" | "relay" | "custom";
    displayName: string;
  } | null;
  lastRejectedProtocolVersion: number | null;
  createdAt: number;
  updatedAt: number;
}
export interface MachineDetail extends MachineInfo {
  connectMachineId: string | null;
  threadStorageRootPath: string | null;
}
export type EnvironmentHolder =
  | "user"
  | `plugin:${string}`
  | `thread:${string}`;
export interface EnvironmentInfo {
  id: string;
  name: string | null;
  projectId: string;
  hostId: string;
  path: string | null;
  additionalPaths: { path: string; replaces: string | null }[];
  isGitRepo: boolean;
  isWorktree: boolean;
  branchName: string | null;
  baseBranch: string | null;
  defaultBranch: string | null;
  mergeBaseBranch: string | null;
  status: "creating" | "provisioning" | "ready" | "error" | "destroyed";
  statusMessage: string | null;
  environmentProviderId: string | null;
  lifecycle: {
    phase: "active" | "retiring" | "teardown" | "destroyed";
    retireAt: number | null;
    teardown: (Teardown & { message?: string }) | null;
  };
  hostLifecycle: "active" | "removing" | "cleanup-failed" | "removed";
  environmentProviderSelection: {
    machine:
      | { type: "existing"; hostId: string }
      | { type: "new"; machineProviderId: string; inputs: Json };
    inputs: Json;
  } | null;
  environmentProviderInstanceKey: string | null;
  managed: boolean;
  heldBy: EnvironmentHolder | null;
  workspaceProvisionType: "unmanaged" | "managed-worktree" | "personal" | null;
  createdAt: number;
  updatedAt: number;
}
export interface LocatedThread extends ThreadDetail {
  host?: MachineInfo | null;
  environment?: EnvironmentInfo | null;
  environmentHostName?: string | null;
}
type Machines = {
  includeCreating?: boolean;
  ownerThreadId?: string;
  type?: MachineInfo["type"];
};
type Environments = {
  limit: number;
  offset?: number;
  projectId?: string;
  hostId?: string;
  path?: string;
  environmentProviderId?: string;
  instanceKey?: string;
  heldBy?: EnvironmentHolder;
  status?: EnvironmentInfo["status"];
};
type Include = "host" | "environment";
export const HostDirectory = defineService("hosts/directory", {
  get: local<
    (
      hostId: string,
      input?: { includeRemoved?: boolean },
      signal?: AbortSignal,
    ) => Promise<MachineDetail>
  >(),
  list: local<
    (input?: Machines, signal?: AbortSignal) => Promise<MachineInfo[]>
  >(),
});
export const EnvironmentDirectory = defineService("environments/directory", {
  get: local<
    (environmentId: string, signal?: AbortSignal) => Promise<EnvironmentInfo>
  >(),
  list: local<
    (input: Environments, signal?: AbortSignal) => Promise<EnvironmentInfo[]>
  >(),
});
export const ThreadLocation = defineService("threads/location", {
  get: local<
    (
      threadId: string,
      include: readonly [Include, ...Include[]],
      signal?: AbortSignal,
    ) => Promise<LocatedThread>
  >(),
});
