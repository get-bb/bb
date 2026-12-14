import { defineService, remote, state } from "@get-bb/plugin-sdk/next";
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

export const limits = defineService(
  "concurrency-limit:limits",
  {
    configuration: state({
      method: "getConfiguration",
      input: z.null(),
      output: hostConfigurationSchema,
    }),
    update: remote({
      method: "setConfiguration",
      input: configurationSchema,
      output: hostConfigurationSchema,
    }),
  },
  {
    events: { changed: z.object({}).strict() },
    channels: { changed: "configuration-changed" },
  },
);
