import { z } from "zod";
import { overrideSchema } from "./access.js";
import { secretValueSchema } from "./cards.js";
import {
  connectionSchema as storedConnectionSchema,
  connectionUpdateSchema,
  envValuesSchema,
  newCommandConnectionSchema,
  newConnectionSchema,
} from "./connection-schemas.js";
import {
  absolutePathSchema,
  argumentSchema,
  commandNameSchema,
  envNameSchema,
  MAX_ARGS,
  MAX_ENV,
} from "./stdio/spec.js";

export const signInSummarySchema = z.strictObject({
  issuer: z.string(),
  scope: z.string().nullable(),
  expiresAt: z.number().nullable(),
  renews: z.boolean(),
  signedInAt: z.number(),
  needsMoreAccess: z.boolean(),
  organization: z.boolean(),
});
export const launchStateSchema = z.strictObject({
  digest: z.string(),
  approved: z.boolean(),
  approvedBy: z.string().nullable(),
  approvedAt: z.number().nullable(),
  missingValues: z.array(z.string()),
  running: z.number(),
  startedAt: z.number().nullable(),
  lastExit: z
    .strictObject({
      code: z.number().nullable(),
      signal: z.string().nullable(),
      error: z.string().nullable(),
      at: z.number(),
    })
    .nullable(),
  retryAt: z.number().nullable(),
});
export type LaunchStateView = z.infer<typeof launchStateSchema>;

export const connectionSchema = storedConnectionSchema.extend({
  launch: launchStateSchema.nullable(),
  signIn: signInSummarySchema.nullable(),
  needsSignIn: z.boolean(),
  signInEndedAt: z.number().nullable(),
  machine: z
    .strictObject({
      clientId: z.string(),
      kind: z.enum(["secret", "key"]),
      issuer: z.string().nullable(),
      setAt: z.number(),
      refusedAt: z.number().nullable(),
      hasToken: z.boolean(),
    })
    .nullable(),
  authorizationServer: z
    .strictObject({
      authorizationServer: z.string(),
      label: z.string(),
      listed: z.number(),
    })
    .nullable(),
  organization: z
    .strictObject({ use: z.boolean(), label: z.string() })
    .nullable(),
  projects: z.array(
    z.strictObject({ projectId: z.string(), enabled: z.boolean() }),
  ),
});
export type Connection = z.infer<typeof connectionSchema>;

export const probeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    era: z.enum(["modern", "legacy"]),
    protocolVersion: z.string(),
    serverName: z.string(),
    serverVersion: z.string(),
    toolCount: z.number(),
  }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["needs_sign_in", "needs_approval", "unreachable"]),
    error: z.string(),
  }),
]);
export type ConnectionProbe = z.infer<typeof probeResultSchema>;

export const toolSummarySchema = z.strictObject({
  name: z.string(),
  tool: z.string(),
  connection: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
});
export type ToolSummary = z.infer<typeof toolSummarySchema>;

export const toolListSchema = z.strictObject({
  tools: z.array(toolSummarySchema),
  failed: z.array(
    z.strictObject({ connection: z.string(), error: z.string() }),
  ),
});

export const addConnectionInputSchema = newConnectionSchema;
export const reviewCommandInputSchema = z.strictObject({
  hostId: z.string().min(1),
  command: commandNameSchema,
  args: z.array(argumentSchema).max(MAX_ARGS).default([]),
  cwd: absolutePathSchema.nullable().default(null),
  env: z.array(envNameSchema).max(MAX_ENV).default([]),
});
export const commandReviewSchema = z.strictObject({
  spec: storedConnectionSchema.shape.command.unwrap(),
  digest: z.string(),
  machine: z.string(),
  commandLine: z.string(),
  warnings: z.array(z.string()),
});
export const addCommandInputSchema = z.strictObject({
  connection: newCommandConnectionSchema,
  approveDigest: z.string().nullable().default(null),
});
export const approveLaunchInputSchema = z.strictObject({
  connection: z.string(),
  digest: z.string(),
});
export const setEnvValuesInputSchema = z.strictObject({
  connection: z.string(),
  values: envValuesSchema,
});
export const updateConnectionInputSchema = z.strictObject({
  connection: z.string(),
  update: connectionUpdateSchema,
});
export const connectionReferenceSchema = z.strictObject({
  connection: z.string(),
});

export const projectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});
export type ProjectSummary = z.infer<typeof projectSchema>;

export const accessEntrySchema = z.strictObject({
  connection: z.string(),
  id: z.string(),
  name: z.string(),
  url: z.string(),
  command: z.string().nullable(),
  homeProjectId: z.string().nullable(),
  enabled: z.boolean(),
  override: overrideSchema,
  on: z.boolean(),
  signedIn: z.boolean(),
  needsSignIn: z.boolean(),
  credentialsRefused: z.boolean(),
  machineNoToken: z.boolean(),
});
export type AccessEntry = z.infer<typeof accessEntrySchema>;

export const projectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
});
export const threadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
});
export const setProjectAccessInputSchema = z.strictObject({
  projectId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setThreadAccessInputSchema = z.strictObject({
  threadId: z.string().min(1),
  connection: z.string(),
  override: overrideSchema,
});
export const setToolInputSchema = z.strictObject({
  connection: z.string(),
  tool: z.string().min(1),
  enabled: z.boolean(),
});

export const setHeaderValuesInputSchema = z.strictObject({
  connection: z.string(),
  values: z.record(z.string(), secretValueSchema),
});
