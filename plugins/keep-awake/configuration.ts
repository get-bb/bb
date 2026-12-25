import { defineService, method, state } from "@get-bb/plugin";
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

export const KeepAwake = defineService("keep-awake", {
  configuration: state({
    description:
      "Whether Keep Awake is on, for which machines, and every machine",
    output: hostConfigurationSchema,
    alias: "getConfiguration",
  }),
  update: method({
    description: "Turn Keep Awake on or off and choose its machines",
    input: keepAwakeConfigurationSchema,
    output: hostConfigurationSchema,
    alias: "setConfiguration",
  }),
});
