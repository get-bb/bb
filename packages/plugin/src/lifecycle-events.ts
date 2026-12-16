import * as v from "valibot";
import { defineService, event } from "./contract.js";
import type { ThreadDetail } from "./thread-directory.js";
import type { TerminalSession } from "./terminals.js";
import type { MachineInfo } from "./locations.js";

const id = v.pipe(v.string(), v.nonEmpty());
const text = v.nullable(v.string());
const time = v.nullable(v.number());
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const statuses = [
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
] as const;
export const thread = v.object({
  id,
  projectId: id,
  environmentId: text,
  providerId: id,
  title: text,
  titleFallback: text,
  sectionId: text,
  status: v.picklist(statuses),
  parentThreadId: text,
  lifecycleOwnerThreadId: text,
  sourceThreadId: text,
  originKind: v.nullable(v.literal("fork")),
  originPluginId: text,
  visibility: v.picklist(["visible", "hidden"]),
  parentNotifications: v.picklist(["auto", "stuck", "off"]),
  archivedAt: time,
  pinnedAt: time,
  deletedAt: time,
  lastReadAt: time,
  latestAttentionAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  runtime: v.object({
    displayStatus: v.picklist([
      ...statuses,
      "provisioning",
      "waiting-for-host",
    ]),
    failure: v.nullable(v.literal("provisioning")),
  }),
  workEnvironmentIds: v.array(id),
  activeBackgroundAgentCount: count,
  canRestoreEnvironment: v.boolean(),
  canEditMessages: v.boolean(),
  canSpawnChild: v.boolean(),
  failedTurn: v.nullable(
    v.object({
      turnRequestId: id,
      inputAccepted: v.boolean(),
      retryQueued: v.boolean(),
    }),
  ),
  queuedMessageCount: count,
}) satisfies v.GenericSchema<ThreadDetail, ThreadDetail>;
const snapshot = event(v.object({ thread }));
export const ThreadLifecycle = defineService("threads/lifecycle", {
  created: snapshot,
  active: snapshot,
  idle: event(v.object({ thread, lastAssistantText: text })),
  failed: event(v.object({ thread, error: text })),
  archived: snapshot,
  unarchived: snapshot,
  deleted: snapshot,
  parentChanged: event(v.object({ thread, previousParentThreadId: text })),
  read: snapshot,
  events: event(v.object({ thread, sequence: count })),
});
export const EnvironmentLifecycle = defineService("environments/lifecycle", {
  removed: event(
    v.object({
      removal: v.object({
        environmentId: id,
        hostId: text,
        removedAt: v.number(),
        path: text,
        providerOwnedPath: v.boolean(),
      }),
    }),
  ),
});
const terminal = v.object({
  id,
  threadId: text,
  environmentId: text,
  hostId: id,
  title: v.string(),
  initialCwd: v.string(),
  cols: count,
  rows: count,
  status: v.picklist(["starting", "running", "disconnected", "exited"]),
  exitCode: time,
  closeReason: v.nullable(
    v.picklist([
      "user",
      "process-exit",
      "daemon-disconnect",
      "environment-destroyed",
      "thread-archived",
      "thread-deleted",
      "open-timeout",
    ]),
  ),
  createdAt: v.number(),
  updatedAt: v.number(),
  lastUserInputAt: time,
}) satisfies v.GenericSchema<TerminalSession, TerminalSession>;
export const TerminalLifecycle = defineService("terminals/lifecycle", {
  input: event(v.object({ terminal })),
});
const kind = v.nullable(v.picklist(["desktop", "laptop", "server", "cloud"]));
export const host = v.object({
  id,
  name: v.string(),
  type: v.picklist(["persistent", "ephemeral"]),
  status: v.picklist(["connected", "disconnected"]),
  machineProviderId: text,
  ownerThreadId: text,
  kind,
  detectedKind: kind,
  kindOverride: kind,
  os: v.nullable(
    v.object({
      family: v.picklist(["macos", "windows", "linux", "other"]),
      id: text,
      idLike: v.array(v.string()),
      name: text,
      version: text,
    }),
  ),
  model: text,
  notifyWhenOffline: v.nullable(v.boolean()),
  warnWhenOffline: v.boolean(),
  lifecycle: v.object({
    phase: v.picklist([
      "creating",
      "active",
      "suspending",
      "suspended",
      "resuming",
      "removing",
      "destroyed",
    ]),
    suspendedAt: time,
    message: text,
    pendingLog: v.string(),
    teardown: v.nullable(
      v.object({
        status: v.picklist(["running", "failed", "removed"]),
        attempt: count,
        needsRecovery: v.boolean(),
        blockedByEnvironmentId: text,
      }),
    ),
  }),
  maxPermissionMode: v.picklist(["accept-edits", "auto", "full"]),
  lastSeenAt: time,
  route: v.nullable(
    v.object({
      providerId: id,
      kind: v.picklist(["local-network", "private-overlay", "relay", "custom"]),
      displayName: id,
    }),
  ),
  lastRejectedProtocolVersion: time,
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<MachineInfo, MachineInfo>;
export const HostLifecycle = defineService("hosts/lifecycle", {
  deleted: event(v.object({ host })),
});
