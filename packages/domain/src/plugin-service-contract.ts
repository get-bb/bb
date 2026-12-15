import { z } from "zod";
import { jsonObjectSchema } from "./json-value.js";

const member = z.strictObject({
  kind: z.enum(["method", "state", "event", "hook", "slot", "local"]),
  schema: jsonObjectSchema,
});

const contract = z.strictObject({
  id: z
    .string()
    .max(128)
    .regex(/^[a-z][a-z0-9]*(?:[-/][a-z][a-z0-9]*)*$/u),
  runtime: z.enum(["server", "app", "host"]),
  version: z.string().min(1).max(256),
  members: z
    .record(
      z
        .string()
        .regex(/^[a-z][a-zA-Z0-9]*$/u)
        .refine(
          (name) => name !== "then" && !Object.hasOwn(Object.prototype, name),
        ),
      member,
    )
    .refine(
      (members) => Object.keys(members).length > 0,
      "Expected service members",
    ),
});

const requirement = z.strictObject({
  contract,
  range: z.string().min(1).max(256),
});

export const pluginServiceManifestSchema = z.strictObject({
  format: z.literal(1),
  inject: z.array(requirement),
  optional: z.array(requirement),
  provides: z.array(contract),
});

export type PluginServiceManifest = z.infer<typeof pluginServiceManifestSchema>;
export type PluginServiceContract = z.infer<typeof contract>;
export type PluginServiceRequirement = z.infer<typeof requirement>;
