import * as v from "valibot";
import { defineService, event } from "./contract.js";

const changed = v.literal("changed");
const id = v.optional(v.string());
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const statuses = [
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
] as const;
const metadata = v.object({
  backgroundActivityChanged: v.optional(v.boolean()),
  eventTypes: v.optional(v.array(v.string())),
  timelineSequence: v.optional(count),
  hasPendingInteraction: v.optional(v.boolean()),
  projectId: v.optional(v.string()),
  statusChange: v.optional(
    v.object({
      status: v.picklist(statuses),
      runtime: v.object({
        displayStatus: v.picklist([
          ...statuses,
          "provisioning",
          "waiting-for-host",
        ]),
        failure: v.nullable(v.literal("provisioning")),
      }),
      activity: v.object({
        activeWorkflowCount: count,
        activeBackgroundAgentCount: count,
        activeBackgroundCommandCount: count,
        activePlanModeCount: count,
      }),
      latestAttentionAt: v.number(),
      statusChangedAt: v.number(),
      updatedAt: v.number(),
    }),
  ),
});
const scoped = <T extends v.GenericSchema>(schema: T) =>
  Object.freeze({ ...event(schema), resource: true as const });
export const ThreadChanges = defineService("threads/changes", {
  changed: scoped(
    v.object({
      type: changed,
      entity: v.literal("thread"),
      id,
      changes: v.array(
        v.picklist([
          "thread-created",
          "thread-deleted",
          "events-appended",
          "history-rewritten",
          "history-compacted",
          "interactions-changed",
          "status-changed",
          "title-changed",
          "queue-changed",
          "archived-changed",
          "pin-state-changed",
          "parent-changed",
          "environment-changed",
          "read-state-changed",
          "tabs-changed",
          "terminals-changed",
          "storage-changed",
        ]),
      ),
      metadata: v.optional(metadata),
    }),
  ),
});
export const ProjectChanges = defineService("projects/changes", {
  changed: scoped(
    v.object({
      type: changed,
      entity: v.literal("project"),
      id,
      changes: v.array(
        v.picklist([
          "project-created",
          "project-updated",
          "project-deleted",
          "project-sources-changed",
          "threads-changed",
          "project-order-changed",
        ]),
      ),
    }),
  ),
});
export const EnvironmentChanges = defineService("environments/changes", {
  changed: scoped(
    v.object({
      type: changed,
      entity: v.literal("environment"),
      id,
      changes: v.array(
        v.picklist([
          "environment-created",
          "environment-deleted",
          "metadata-changed",
          "status-changed",
          "work-status-changed",
          "git-refs-changed",
          "git-branches-changed",
        ]),
      ),
    }),
  ),
});
export const HostChanges = defineService("hosts/changes", {
  changed: scoped(
    v.object({
      type: changed,
      entity: v.literal("host"),
      id,
      changes: v.array(
        v.picklist([
          "host-connected",
          "host-disconnected",
          "provider-model-catalog-changed",
          "provider-commands-changed",
          "provider-cli-status-changed",
          "provider-cli-install-jobs-changed",
        ]),
      ),
    }),
  ),
});
const system = event(
  v.object({
    type: changed,
    entity: v.literal("system"),
    changes: v.array(
      v.picklist([
        "config-changed",
        "plugins-changed",
        "plugin-install-jobs-changed",
        "plugin-update-jobs-changed",
        "provider-registrations-changed",
        "ui-preferences-changed",
        "environment-availability-changed",
        "server-move-changed",
        "app-update-changed",
      ]),
    ),
  }),
);
export const SystemChanges = defineService("system/changes", {
  changed: system,
  configChanged: system,
});
export const ServerConnection = defineService("system/connection", {
  changed: event(
    v.object({
      state: v.picklist(["connecting", "connected", "disconnected"]),
      reconnectDelayMs: v.nullable(v.number()),
      reconnected: v.boolean(),
    }),
  ),
});
