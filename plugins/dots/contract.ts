import { defineService, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const id = z.string().min(1).max(200);
export const dot = z.object({
  id,
  name: z.string(),
  shared: z.boolean(),
  primary: z.boolean(),
  paused: z.boolean(),
  portrait: z.string().max(87384).base64().optional(),
});
export type Dot = z.infer<typeof dot>;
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
export const bootstrap = "Sync the linked Dot conversation";
export const emoji = z
  .string()
  .min(1)
  .max(48)
  .regex(
    /^(?=[\s\S]*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))[\p{Emoji}\u200d\ufe0f\u20e3\u{e0020}-\u{e007f}]+$/u,
  );
export const reactions = z.array(emoji).max(2);
export const callSummary = z.object({
  calls: z
    .array(
      z.object({
        label: z.enum([
          "Call ended",
          "Call interrupted",
          "Call failed",
          "Call didn’t connect",
        ]),
        duration: z
          .string()
          .regex(/^\d+:[0-5]\d$/)
          .nullable(),
      }),
    )
    .min(1),
  summary: z.string(),
  pending: z.boolean(),
});
export type CallSummary = z.infer<typeof callSummary>;
export const fileId = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
export const attachments = z.object({
  messageId: id,
  caption: z.string(),
  files: z
    .array(
      z.object({
        id: fileId,
        name: z.string().min(1).max(255),
        preview: z.boolean(),
      }),
    )
    .min(1),
});
export type Attachments = z.infer<typeof attachments>;
const history = z.array(
  z.object({
    id,
    text: z.string(),
    mine: z.boolean(),
    at: z.number(),
    attachments: attachments.nullable(),
    reactions,
  }),
);
const callKey = z.object({ thread: id, handle: z.uuid() });
export const audioSdp = z
  .string()
  .max(65536)
  .startsWith("v=0")
  .refine((value) => {
    const lines = value.split(/\r?\n/).filter((line) => line.startsWith("m="));
    return (
      lines.length === 2 &&
      lines.some((line) => line.startsWith("m=audio ")) &&
      lines.some((line) => line.startsWith("m=application "))
    );
  }, "Expected audio and data only");
const voiceRequest = z.discriminatedUnion("action", [
  callKey.extend({ action: z.literal("start"), offer: audioSdp }),
  callKey.extend({ action: z.enum(["attach", "keep", "stop"]) }),
]);
export type VoiceRequest = z.infer<typeof voiceRequest>;
const bbConnection = z.discriminatedUnion("status", [
  z.object({ status: z.literal("disconnected") }),
  z.object({
    status: z.literal("pending"),
    url: z.url(),
    step: z.enum(["approve", "manual", "review"]),
  }),
  z.object({ status: z.literal("connected") }),
]);
const bbSetup = z.union([
  bbConnection,
  z.object({ status: z.literal("authorize"), authorizationUrl: z.url() }),
]);
export type BbSetup = z.infer<typeof bbSetup>;
export type BbConnection = z.infer<typeof bbConnection>;

export const Dots = defineService(
  "bb--dots",
  {
    status: state({ output: status }),
    connect: method({
      output: z.object({ code: z.string(), url: z.string() }),
    }),
    disconnect: method({ output: z.boolean() }),
    bbConnection: state({ id, output: bbConnection.nullable() }),
    setupBb: method({ id, output: bbSetup }),
    links: state({ output: z.record(z.string(), link) }),
    add: method({ id, output: z.object({ threadId: id }) }),
    list: state({ output: z.array(dot) }),
    attachments: state({
      access: { thread: "viewer" },
      id,
      output: z.record(z.string(), attachments),
    }),
    callHistory: state({
      access: { thread: "viewer" },
      id,
      output: z.record(z.string(), callSummary),
    }),
    reactions: state({
      access: { thread: "viewer" },
      id,
      output: z.record(z.string(), reactions),
    }),
    typing: state({
      access: { thread: "viewer" },
      id,
      output: z.object({ emoji, until: z.number() }).nullable(),
    }),
    voice: method({
      input: voiceRequest,
      output: z.object({
        answer: audioSdp.optional(),
        error: z.string().optional(),
      }),
    }),
    watch: method({ access: { thread: "viewer" }, id, output: z.boolean() }),
    profile: state({
      access: { thread: "viewer" },
      id,
      output: dot.nullable(),
    }),
    activity: state({
      id,
      output: z
        .array(
          z.object({
            id,
            title: z.string(),
            status: z.string(),
            paused: z.boolean(),
          }),
        )
        .nullable(),
    }),
    recent: state({ access: { thread: "viewer" }, id, output: history }),
  },
  { version: "1.2" },
);
