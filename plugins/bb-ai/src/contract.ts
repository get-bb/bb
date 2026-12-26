import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";

export const usageSchema = z.object({
  day: z.string(),
  spentMicros: z.number().nonnegative(),
  limitMicros: z.number().nonnegative(),
  resetsAt: z.number(),
});
export type BbAiUsage = z.infer<typeof usageSchema>;

const statusViewSchema = z.discriminatedUnion("ready", [
  z.object({ ready: z.literal(true) }),
  z.object({ ready: z.literal(false), message: z.string() }),
]);

const overviewSchema = z.object({
  enabled: z.boolean(),
  account: z.discriminatedUnion("state", [
    z.object({ state: z.literal("unavailable") }),
    z.object({ state: z.literal("signed-out") }),
    z.object({
      state: z.literal("signed-in"),
      githubLogin: z.string().nullable(),
      name: z.string(),
    }),
  ]),
  status: statusViewSchema,
  usage: usageSchema.nullable(),
  usageError: z.string().nullable(),
});
export type BbAiOverview = z.infer<typeof overviewSchema>;

export const BbAi = defineService("bb-ai", {
  overview: method({ output: overviewSchema, alias: "overview" }),
  setEnabled: method({
    description:
      "Turn bb cloud on or off. While off, bb cloud reports not ready and sends nothing to getbb.app.",
    input: z.object({ enabled: z.boolean() }).strict(),
    output: overviewSchema,
    alias: "setEnabled",
  }),
});
