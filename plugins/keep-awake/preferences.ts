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
export const hostConfigurationSchema = v.strictObject({
  ...keepAwakeConfigurationSchema.entries,
  hosts: v.array(hostSummarySchema),
});

type HostSelection = v.InferOutput<typeof hostSelectionSchema>;
export type KeepAwakeConfiguration = v.InferOutput<
  typeof keepAwakeConfigurationSchema
>;

function normalizeSelection(selection: HostSelection): HostSelection {
  if (selection.mode === "all") return selection;
  return { mode: "selected", hostIds: [...new Set(selection.hostIds)] };
}

export function normalizeConfiguration(
  configuration: KeepAwakeConfiguration,
): KeepAwakeConfiguration {
  return {
    enabled: configuration.enabled,
    selection: normalizeSelection(configuration.selection),
  };
}

export const CONFIGURATION_KEY = "configuration";
export function readConfiguration(value: unknown): KeepAwakeConfiguration {
  const stored = v.safeParse(keepAwakeConfigurationSchema, value);
  return stored.success
    ? normalizeConfiguration(stored.output)
    : { enabled: false, selection: { mode: "all" } };
}
