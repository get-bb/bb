import { z } from "zod";
import { jsonValueSchema } from "./json-value.js";
import {
  appServiceDeclarationSchema,
  pluginServiceManifestSchema,
} from "./plugin-service-contract.js";

const binding = z.uuid();
const member = z.string().min(1).max(256);
const target = { binding, member };
const call = { ...target, args: z.array(jsonValueSchema).max(2) };
const key = z.string().min(1).max(128);
export const appRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("describe") }),
  z.strictObject({ kind: z.literal("method"), ...call }),
  z.strictObject({
    kind: z.literal("state"),
    reads: z
      .array(z.strictObject({ key, ...call }))
      .min(1)
      .max(128),
  }),
  z.strictObject({
    kind: z.literal("watch"),
    targets: z.array(z.strictObject(target)).min(1).max(256),
  }),
]);
export type AppRequest = z.infer<typeof appRequestSchema>;
export const appCatalogSchema = z.array(
  z.strictObject({
    pluginId: z.string(),
    hash: z.string(),
    declaration: appServiceDeclarationSchema,
    servers: z.array(
      z.strictObject({
        binding,
        providerId: z.string(),
        contract: pluginServiceManifestSchema.shape.provides.element,
      }),
    ),
  }),
);
export type AppCatalog = z.infer<typeof appCatalogSchema>;
export const appUpdateSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ready") }),
  z.strictObject({
    kind: z.literal("update"),
    ...target,
    value: jsonValueSchema.optional(),
  }),
]);
export type AppUpdate = z.infer<typeof appUpdateSchema>;
export const appReadRepliesSchema = z.array(
  z.union([
    z.strictObject({ key, data: jsonValueSchema }),
    z.strictObject({ key, error: z.string() }),
  ]),
);
