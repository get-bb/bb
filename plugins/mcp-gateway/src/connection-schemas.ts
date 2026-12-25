import { z } from "zod";
import {
  envNameSchema,
  envValueSchema,
  launchSpecSchema,
} from "./stdio/spec.js";

export const SLUG_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;
export const SLUG_MAX_LENGTH = 32;
export const slugSchema = z
  .string()
  .max(SLUG_MAX_LENGTH)
  .regex(SLUG_PATTERN, "use lowercase letters, digits and single underscores");

export const eraPreferenceSchema = z.enum(["auto", "modern", "legacy"]);
export type EraPreference = z.infer<typeof eraPreferenceSchema>;

const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u;

const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "host",
  "last-event-id",
  "mcp-method",
  "mcp-name",
  "mcp-protocol-version",
  "mcp-session-id",
  "transfer-encoding",
]);
export const headersSchema = z
  .record(z.string(), z.string().max(8192))
  .superRefine((headers, context) => {
    for (const name of Object.keys(headers)) {
      const lower = name.toLowerCase();
      if (!HEADER_NAME_PATTERN.test(name)) {
        context.addIssue({
          code: "custom",
          message: `"${name}" is not a header name`,
        });
      } else if (
        RESERVED_HEADERS.has(lower) ||
        lower.startsWith("mcp-param-")
      ) {
        context.addIssue({
          code: "custom",
          message: `the gateway sets "${name}" itself`,
        });
      }
    }
  });

export const serverUrlSchema = z.url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    context.addIssue({
      code: "custom",
      message: "use an http or https address",
    });
  }
  if (url.username !== "" || url.password !== "") {
    context.addIssue({
      code: "custom",
      message: "put credentials in a header, not in the address",
    });
  }
});

export const importedFromSchema = z.strictObject({
  hostId: z.string(),
  agent: z.string(),
  path: z.string(),
  name: z.string(),
});
export type ImportedFrom = z.infer<typeof importedFromSchema>;

export const createdBySchema = z.union([
  z.literal("user"),
  z.string().regex(/^thread:.+$/u),
]);

export const transportSchema = z.enum(["http", "stdio"]);
export type TransportKind = z.infer<typeof transportSchema>;

export const envValuesSchema = z.record(envNameSchema, envValueSchema);

export const connectionSchema = z.strictObject({
  id: z.string(),
  slug: slugSchema,
  name: z.string(),
  transport: transportSchema,
  url: z.string(),
  command: launchSpecSchema.nullable(),
  era: eraPreferenceSchema,
  enabled: z.boolean(),
  homeProjectId: z.string().nullable(),
  headerNames: z.array(z.string()),
  createdBy: createdBySchema,
  importedFrom: importedFromSchema.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Connection = z.infer<typeof connectionSchema>;

export const newConnectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema.optional(),
  url: serverUrlSchema,
  era: eraPreferenceSchema.default("auto"),
  headers: headersSchema.default({}),
  enabled: z.boolean().default(true),
  homeProjectId: z.string().min(1).nullable().default(null),
});
export type NewConnection = z.input<typeof newConnectionSchema>;

export const newCommandConnectionSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  slug: slugSchema.optional(),
  command: launchSpecSchema,
  env: envValuesSchema.default({}),
  era: eraPreferenceSchema.default("auto"),
  enabled: z.boolean().default(true),
  homeProjectId: z.string().min(1).nullable().default(null),
});
export type NewCommandConnection = z.input<typeof newCommandConnectionSchema>;

export interface ConnectionOrigin {
  createdBy: z.infer<typeof createdBySchema>;
  importedFrom: ImportedFrom | null;
}

export const connectionUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  url: serverUrlSchema.optional(),
  era: eraPreferenceSchema.optional(),
  enabled: z.boolean().optional(),
  homeProjectId: z.string().min(1).nullable().optional(),
  headers: headersSchema.optional(),
  command: launchSpecSchema.optional(),
  env: envValuesSchema.optional(),
});
export type ConnectionUpdate = z.infer<typeof connectionUpdateSchema>;
