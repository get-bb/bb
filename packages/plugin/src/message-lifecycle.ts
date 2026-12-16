import * as v from "valibot";
import type { QueuedMessage } from "./queue.js";
import { defineService, event } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
const text = v.nullable(v.string());
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const label = v.string();
const resource = v.variant("kind", [
  v.object({
    kind: v.literal("thread"),
    threadId: id,
    projectId: v.optional(id),
    label,
  }),
  v.object({ kind: v.literal("project"), projectId: id, label }),
  v.object({ kind: v.literal("section"), sectionId: id, label }),
  v.object({
    kind: v.literal("path"),
    source: v.picklist(["workspace", "thread-storage"]),
    entryKind: v.picklist(["file", "directory"]),
    path: v.string(),
    label,
  }),
  v.object({
    kind: v.literal("command"),
    trigger: v.picklist(["/", "$"]),
    name: id,
    source: v.picklist(["skill", "command"]),
    origin: v.picklist(["builtin", "project", "user"]),
    argumentHint: text,
    label,
  }),
  v.object({
    kind: v.literal("plugin"),
    pluginId: id,
    itemId: id,
    icon: v.optional(text),
    label,
  }),
  v.object({ kind: v.literal("attachment"), path: v.string(), label }),
]);
const visibility = v.optional(v.literal("agent-only"));
const attachment = {
  path: id,
  sourceProjectId: v.optional(id),
  hostId: v.optional(id),
};
export const prompt = v.variant("type", [
  v.object({
    type: v.literal("text"),
    text: v.string(),
    mentions: v.array(v.object({ start: count, end: count, resource })),
    visibility,
  }),
  v.object({ type: v.literal("image"), url: v.string(), visibility }),
  v.object({ type: v.literal("localImage"), ...attachment, visibility }),
  v.object({
    type: v.literal("localFile"),
    ...attachment,
    name: v.optional(v.string()),
    sizeBytes: v.optional(count),
    mimeType: v.optional(v.string()),
    visibility,
  }),
]);
const outcomes = v.optional(
  v.array(
    v.object({
      threadId: id,
      status: v.picklist(["completed", "failed", "interrupted"]),
      interruption: v.optional(
        v.object({
          reason: v.picklist([
            "manual-stop",
            "host-daemon-restarted",
            "host-removed",
            "provider-turn-idle",
            "server-restarted",
          ]),
          cause: v.optional(v.literal("host-connection-lost")),
        }),
      ),
    }),
  ),
);
const subject = v.variant("kind", [
  v.object({
    kind: v.literal("thread"),
    threadId: id,
    threadName: v.string(),
    outcomes,
  }),
  v.object({ kind: v.literal("thread-batch"), count, outcomes }),
  v.object({
    kind: v.literal("tool-call"),
    toolName: id,
    suppress: v.boolean(),
  }),
  v.object({ kind: v.literal("directory"), path: v.string() }),
]);
export const queued = v.object({
  id,
  threadId: id,
  content: v.array(prompt),
  model: id,
  reasoningLevel: v.string(),
  permissionMode: v.picklist(["accept-edits", "auto", "full"]),
  serviceTier: v.string(),
  initiator: v.picklist(["user", "agent", "system"]),
  origin: v.nullable(v.picklist(["app", "cli", "sdk", "plugin"])),
  originPluginId: text,
  senderThreadId: text,
  groupWithNext: v.boolean(),
  sendAt: v.nullable(count),
  state: v.picklist([
    "queued",
    "scheduled",
    "waiting",
    "failed_retrying",
    "failed_exhausted",
    "claimed",
  ]),
  waitingOn: v.nullable(
    v.union([
      v.object({
        kind: v.picklist([
          "time",
          "thread-busy",
          "stopping",
          "turn-starting",
          "provisioning",
          "interaction",
          "app-update",
          "superseded",
        ]),
      }),
      v.object({ kind: v.literal("host-offline"), hostName: id }),
      v.object({ kind: v.literal("plugin"), pluginId: id, reason: id }),
    ]),
  ),
  failureReason: text,
  payload: v.variant("kind", [
    v.object({ kind: v.literal("inline") }),
    v.object({
      kind: v.literal("retry"),
      retryOfTurnRequestId: id,
      attempt: count,
      reason: id,
    }),
  ]),
  systemNotice: v.nullable(
    v.object({
      kind: v.picklist([
        "ownership-assigned",
        "ownership-removed",
        "ownership-batch",
        "child-needs-attention",
        "child-completed",
        "child-failed",
        "child-interrupted",
        "child-outcome-batch",
        "tool-result-delivered",
        "environment-directory-updated",
        "unlabeled",
      ]),
      subject: v.nullable(subject),
    }),
  ),
  editable: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
}) satisfies v.GenericSchema<QueuedMessage, QueuedMessage>;
const occurrence = event(v.object({ entry: queued }));
export const MessageLifecycle = defineService("threads/queue/lifecycle", {
  queued: occurrence,
  dispatched: occurrence,
  cancelled: occurrence,
});
