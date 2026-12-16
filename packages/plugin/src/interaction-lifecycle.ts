import * as v from "valibot";
import { defineService, event } from "./contract.js";
import { thread } from "./lifecycle-events.js";
import type { InteractionPresentation, Question } from "./interactions.js";
const id = v.pipe(v.string(), v.nonEmpty());
const text = v.nullable(v.string());
const presentation = v.object({
  label: v.object({ pending: v.string(), completed: v.string() }),
  icon: v.object({ glyph: id }),
  title: v.optional(v.string()),
  detail: v.optional(v.string()),
  suppress: v.optional(v.boolean()),
  tint: v.optional(v.object({ light: id, dark: id })),
  badge: v.optional(
    v.object({
      glyph: id,
      label: id,
      hint: id,
      tone: v.picklist(["neutral", "destructive"]),
    }),
  ),
}) satisfies v.GenericSchema<InteractionPresentation, InteractionPresentation>;
const permissions = v.object({
  network: v.nullable(v.object({ enabled: v.nullable(v.boolean()) })),
  fileSystem: v.nullable(
    v.object({ read: v.array(v.string()), write: v.array(v.string()) }),
  ),
});
const sessionGrant = v.nullable(permissions);
const command = v.string();
const actions = v.array(
  v.variant("type", [
    v.object({
      type: v.literal("read"),
      command,
      name: v.string(),
      path: v.string(),
    }),
    v.object({ type: v.literal("listFiles"), command, path: text }),
    v.object({ type: v.literal("search"), command, query: text, path: text }),
    v.object({ type: v.literal("unknown"), command }),
  ]),
);
const subject = v.variant("kind", [
  v.object({
    kind: v.literal("command"),
    itemId: id,
    command,
    cwd: text,
    actions,
    sessionGrant,
  }),
  v.object({
    kind: v.literal("file_change"),
    itemId: id,
    writeScope: text,
    sessionGrant,
  }),
  v.object({
    kind: v.literal("permission_grant"),
    itemId: id,
    toolName: text,
    permissions,
  }),
  v.object({
    kind: v.literal("plan"),
    itemId: id,
    plan: id,
    planFilePath: text,
  }),
  v.object({ kind: v.literal("tool_use"), itemId: id, tool: id, presentation }),
]);
const question = v.object({
  id,
  prompt: v.string(),
  shortLabel: v.optional(v.string()),
  multiSelect: v.boolean(),
  options: v.optional(
    v.array(
      v.object({
        value: v.string(),
        label: v.string(),
        description: v.optional(v.string()),
      }),
    ),
  ),
  allowFreeText: v.boolean(),
  required: v.boolean(),
}) satisfies v.GenericSchema<Question, Question>;
const base = {
  id,
  threadId: id,
  status: v.literal("pending"),
  statusReason: text,
  createdAt: v.number(),
  expiresAt: v.optional(v.nullable(v.number())),
  resolvedAt: v.null(),
  resolution: v.null(),
};
const provider = {
  providerId: id,
  providerThreadId: id,
  providerRequestId: id,
};
const interaction = v.union([
  v.object({
    ...base,
    ...provider,
    turnId: id,
    origin: v.optional(v.object({ kind: v.literal("provider"), ...provider })),
    payload: v.union([
      v.object({
        kind: v.literal("approval"),
        subject,
        reason: text,
        availableDecisions: v.array(
          v.picklist(["allow_once", "allow_for_session", "deny"]),
        ),
      }),
      v.object({
        kind: v.literal("user_question"),
        questions: v.array(question),
      }),
      v.object({
        kind: v.pipe(v.string(), v.regex(/^[a-z0-9-]+\/[a-z0-9-]+$/)),
        title: id,
        data: v.unknown(),
      }),
    ]),
  }),
  v.object({
    ...base,
    turnId: text,
    origin: v.object({
      kind: v.literal("plugin"),
      pluginId: id,
      rendererId: id,
    }),
    payload: v.object({
      kind: v.literal("plugin"),
      title: id,
      data: v.unknown(),
      presentation: v.optional(presentation),
    }),
  }),
]);
export const InteractionLifecycle = defineService("interactions/lifecycle", {
  pending: event(v.object({ thread, interaction })),
});
