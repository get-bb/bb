import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";
import { MAX_LIMIT_VALUE } from "./limits.js";

const limitSchema = z.number().int().min(0).max(MAX_LIMIT_VALUE);
const hostOverrideSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    limit: limitSchema,
  })
  .strict();
const configurationShape = {
  globalLimit: limitSchema.nullable(),
  hostOverrides: z.array(hostOverrideSchema).max(256),
};
export const configurationSchema = z
  .object(configurationShape)
  .strict()
  .superRefine((configuration, context) => {
    const seen = new Set<string>();
    for (const override of configuration.hostOverrides) {
      if (seen.has(override.hostId)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate host override for ${override.hostId}`,
          path: ["hostOverrides"],
        });
      }
      seen.add(override.hostId);
    }
  });
const hostConfigurationSchema = z
  .object({
    ...configurationShape,
    hosts: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string(),
          status: z.enum(["connected", "disconnected"]),
          availableParallelism: z.number().int().positive().nullable(),
          automaticLimit: limitSchema,
          effectiveLimit: limitSchema,
          override: limitSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export type ConfigurationView = z.output<typeof hostConfigurationSchema>;

/** The limits on how many threads run at once. */
export const ConcurrencyLimit = defineService("concurrency-limit", {
  configuration: state({
    description: "The limits, and what each machine resolves to",
    output: hostConfigurationSchema,
    alias: "getConfiguration",
  }),
  update: method({
    description: "Replace the overall limit and the machine overrides",
    input: configurationSchema,
    output: hostConfigurationSchema,
    alias: "setConfiguration",
  }),
  changed: event(z.object({}).strict(), { alias: "configuration-changed" }),
});
