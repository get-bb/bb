import { defineService, remote, stream } from "@get-bb/plugin-sdk/next";
import * as v from "valibot";

export const MAX_SELECTED_HOSTS = 256;
const hostId = v.pipe(v.string(), v.minLength(1));
export const hostSelectionSchema = v.variant("mode", [
  v.strictObject({ mode: v.literal("all") }),
  v.strictObject({
    mode: v.literal("selected"),
    hostIds: v.pipe(
      v.array(hostId),
      v.minLength(1),
      v.maxLength(MAX_SELECTED_HOSTS),
    ),
  }),
]);
const hostSummarySchema = v.strictObject({
  id: hostId,
  name: v.string(),
  status: v.picklist(["connected", "disconnected"]),
});
export const keepAwakeConfigurationSchema = v.strictObject({
  enabled: v.boolean(),
  selection: hostSelectionSchema,
});
const hostConfigurationSchema = v.strictObject({
  ...keepAwakeConfigurationSchema.entries,
  hosts: v.array(hostSummarySchema),
});

export const keepAwake = defineService("keep-awake:configuration", {
  getConfiguration: stream({
    method: "getConfiguration",
    input: v.null(),
    output: hostConfigurationSchema,
  }),
  setConfiguration: remote({
    method: "setConfiguration",
    input: keepAwakeConfigurationSchema,
    output: hostConfigurationSchema,
  }),
});
