import { defineService, remote } from "@get-bb/plugin-sdk/next";
import { z } from "zod";

export const MAX_SELECTED_HOSTS = 256;

export const hostSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("all") }).strict(),
  z
    .object({
      mode: z.literal("selected"),
      hostIds: z.array(z.string().min(1)).min(1).max(MAX_SELECTED_HOSTS),
    })
    .strict(),
]);
const hostSummarySchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    status: z.enum(["connected", "disconnected"]),
  })
  .strict();
export const keepAwakeConfigurationSchema = z
  .object({
    enabled: z.boolean(),
    selection: hostSelectionSchema,
  })
  .strict();
const hostConfigurationSchema = z
  .object({
    enabled: z.boolean(),
    selection: hostSelectionSchema,
    hosts: z.array(hostSummarySchema),
  })
  .strict();

export const keepAwake = defineService("keep-awake:configuration", {
  getConfiguration: remote({
    method: "getConfiguration",
    input: z.null(),
    output: hostConfigurationSchema,
  }),
  setConfiguration: remote({
    method: "setConfiguration",
    input: keepAwakeConfigurationSchema,
    output: hostConfigurationSchema,
  }),
});
