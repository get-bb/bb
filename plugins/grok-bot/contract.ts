import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const id = z.string().min(1).max(200);
export const shape = z.enum([
  "blob",
  "pebble",
  "bean",
  "egg",
  "squircle",
  "tablet",
  "capsule",
  "cylinder",
  "hex",
  "gem",
  "crystal",
  "wedge",
  "shield",
  "dome",
  "arch",
  "cloud",
  "teardrop",
  "leaf",
  "square",
  "sparkle",
  "clover",
  "flower",
  "heart",
  "house",
  "star",
  "pumpkin",
  "turkey",
  "snowflake",
]);
export type Shape = z.infer<typeof shape>;
export const bot = z.object({
  id,
  name: z.string(),
  detail: z.string().nullable(),
  shape,
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable(),
});
export type Bot = z.infer<typeof bot>;
const status = z.object({
  connected: z.boolean(),
  waiting: z.boolean(),
  error: z.string().nullable(),
});
export type Status = z.infer<typeof status>;
export const link = z.object({
  threadId: id,
  archived: z.boolean(),
  syncing: z.boolean(),
  error: z.string().nullable(),
});
export type Link = z.infer<typeof link>;
export const bootstrap = "Sync the linked Grok Bot conversation";
export const emoji = z
  .string()
  .min(1)
  .max(48)
  .regex(
    /^(?=[\s\S]*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))[\p{Emoji}\u200d\ufe0f\u20e3\u{e0020}-\u{e007f}]+$/u,
  );
export const reactions = z.array(emoji).max(8);
export const fileId = z.string().regex(/^\d{1,3}$/);
export const picker = z.object({
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(500),
        detail: z.string().max(1000).nullable(),
      }),
    )
    .min(1)
    .max(50),
  answer: z.string().nullable(),
  open: z.boolean(),
});
export const choice = z.object({
  messageId: id,
  selection: z.number().int().nonnegative(),
});
export type Choice = z.infer<typeof choice>;
export const approval = z.object({
  source: z.string(),
  summary: z.string(),
  reason: z.string().nullable(),
  caution: z.string().nullable(),
  request: z.string().min(1),
  status: z
    .enum(["pending", "approved", "always", "denied", "expired"])
    .nullable(),
});
export type Approval = z.infer<typeof approval>;
export const approvalAnswer = z.object({ messageId: id, allow: z.boolean() });
export const attachments = z.object({
  messageId: id,
  caption: z.string(),
  files: z.array(
    z.object({
      id: fileId,
      name: z.string().min(1).max(255),
      preview: z.boolean(),
    }),
  ),
  picker: picker.optional(),
  approval: approval.optional(),
});
export type Attachments = z.infer<typeof attachments>;
const history = z.array(
  z.object({
    id,
    text: z.string(),
    mine: z.boolean(),
    at: z.number(),
    reactions,
  }),
);
const activity = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("working"),
    label: z.string(),
    until: z.number(),
  }),
  z.object({ kind: z.literal("failed"), message: z.string() }),
]);
export type Activity = z.infer<typeof activity>;

const bbAccess = z.enum(["off", "waiting", "on"]);
export type BbAccess = z.infer<typeof bbAccess>;

export const GrokBot = defineService(
  "bb--grok-bot",
  {
    status: state({ output: status }),
    connect: method({
      output: z.object({ code: z.string(), url: z.url() }),
    }),
    disconnect: method({ output: z.boolean() }),
    bbAccess: state({ output: bbAccess }),
    setupBb: method({ output: z.object({ approvalUrl: z.url().nullable() }) }),
    removeBb: method({ output: z.boolean() }),
    links: state({ output: z.record(z.string(), link) }),
    add: method({ id, output: z.object({ threadId: id }) }),
    list: state({ output: z.array(bot) }),
    attachments: state({
      access: { thread: "viewer" },
      id,
      output: z.record(z.string(), attachments),
    }),
    choose: method({
      id,
      input: choice,
      access: { thread: "editor" },
      output: z.boolean(),
    }),
    answerApproval: method({
      id,
      input: approvalAnswer,
      output: z.boolean(),
    }),
    reactions: state({
      access: { thread: "viewer" },
      id,
      output: z.record(z.string(), reactions),
    }),
    activity: state({
      access: { thread: "viewer" },
      id,
      output: activity.nullable(),
    }),
    profile: state({
      access: { thread: "viewer" },
      id,
      output: bot.nullable(),
    }),
    recent: state({ access: { thread: "viewer" }, id, output: history }),
  },
  { version: "1.0" },
);
