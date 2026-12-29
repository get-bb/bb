import { defineService, event, method } from "@get-bb/plugin";
import { z } from "zod";
import { appUiSchema } from "./apps/store.js";
import {
  importApplyInputSchema,
  importAppliedSchema,
  importMachinesSchema,
  importScanInputSchema,
  importScanSchema,
} from "./import/contract.js";
import {
  clientCredentialsInputSchema,
  clientCredentialsResultSchema,
  finishSignInInputSchema,
  organizationInputSchema,
  organizationSignInSchema,
  organizationStatusSchema,
  serverOptionsSchema,
  signInEventSchema,
  signInInputSchema,
  signInStartSchema,
} from "./oauth/sign-in-schemas.js";
import {
  previewInputSchema,
  previewOutputSchema,
} from "./server-card-schemas.js";
import {
  accessEntrySchema,
  addCommandInputSchema,
  addConnectionInputSchema,
  approveLaunchInputSchema,
  commandReviewSchema,
  connectionReferenceSchema,
  connectionSchema,
  probeResultSchema,
  projectAccessInputSchema,
  projectSchema,
  reviewCommandInputSchema,
  setEnvValuesInputSchema,
  setHeaderValuesInputSchema,
  setProjectAccessInputSchema,
  setThreadAccessInputSchema,
  setToolInputSchema,
  threadAccessInputSchema,
  toolListSchema,
  updateConnectionInputSchema,
} from "./service-schemas.js";
import { connectionSkillsSchema } from "./skill-schemas.js";

const APP_MESSAGE_MAX = 16_384;

const appViewSchema = z.strictObject({
  appId: z.string(),
  connection: z.strictObject({ slug: z.string(), name: z.string() }),
  tool: z.strictObject({ name: z.string(), title: z.string().nullable() }),
  html: z.string(),
  digest: z.string(),
  ui: appUiSchema,
  input: z.record(z.string(), z.unknown()),
  result: z.unknown(),
});

export const McpGateway = defineService("bb--mcp-gateway", {
  connectionsList: method({
    output: z.strictObject({
      connections: z.array(connectionSchema),
      projects: z.array(projectSchema),
    }),
    alias: "connections.list",
  }),
  connectionsAdd: method({
    input: addConnectionInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema,
    }),
    alias: "connections.add",
  }),
  connectionsPreview: method({
    input: previewInputSchema,
    output: previewOutputSchema,
    alias: "connections.preview",
  }),
  connectionsReviewCommand: method({
    input: reviewCommandInputSchema,
    output: commandReviewSchema,
    alias: "connections.reviewCommand",
  }),
  connectionsAddCommand: method({
    input: addCommandInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema.nullable(),
    }),
    alias: "connections.addCommand",
  }),
  connectionsApproveLaunch: method({
    input: approveLaunchInputSchema,
    output: z.strictObject({
      connection: connectionSchema,
      probe: probeResultSchema,
    }),
    alias: "connections.approveLaunch",
  }),
  connectionsRevokeLaunch: method({
    input: connectionReferenceSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "connections.revokeLaunch",
  }),
  connectionsSetEnvValues: method({
    input: setEnvValuesInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "connections.setEnvValues",
  }),
  connectionsLogs: method({
    input: connectionReferenceSchema,
    output: z.strictObject({ lines: z.array(z.string()) }),
    alias: "connections.logs",
  }),
  connectionsUpdate: method({
    input: updateConnectionInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "connections.update",
  }),
  connectionsSetHeaderValues: method({
    input: setHeaderValuesInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "connections.setHeaderValues",
  }),
  connectionsRemove: method({
    input: connectionReferenceSchema,
    output: z.strictObject({ removed: z.string() }),
    alias: "connections.remove",
  }),
  connectionsTest: method({
    input: connectionReferenceSchema,
    output: probeResultSchema,
    alias: "connections.test",
  }),
  toolsList: method({
    input: z.strictObject({ connection: z.string().optional() }),
    output: toolListSchema,
    alias: "tools.list",
  }),
  toolsSetEnabled: method({
    input: setToolInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "tools.setEnabled",
  }),
  accessProject: method({
    input: projectAccessInputSchema,
    output: z.strictObject({
      project: projectSchema,
      connections: z.array(accessEntrySchema),
    }),
    alias: "access.project",
  }),
  accessSetProject: method({
    input: setProjectAccessInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "access.setProject",
  }),
  accessThread: method({
    input: threadAccessInputSchema,
    output: z.strictObject({
      threadId: z.string(),
      projectId: z.string(),
      connections: z.array(accessEntrySchema),
    }),
    alias: "access.thread",
  }),
  accessSetThread: method({
    input: setThreadAccessInputSchema,
    output: z.strictObject({ connection: connectionSchema }),
    alias: "access.setThread",
  }),
  skillsList: method({
    input: connectionReferenceSchema,
    output: connectionSkillsSchema,
    alias: "skills.list",
  }),
  appsGet: method({
    input: z.strictObject({ threadId: z.string(), callId: z.string() }),
    output: z.strictObject({ app: appViewSchema.nullable() }),
    alias: "apps.get",
  }),
  appsCallTool: method({
    input: z.strictObject({
      appId: z.string(),
      name: z.string().min(1).max(256),
      arguments: z.record(z.string(), z.unknown()),
    }),
    output: z.strictObject({ result: z.unknown() }),
    alias: "apps.callTool",
  }),
  appsReadResource: method({
    input: z.strictObject({
      appId: z.string(),
      uri: z.string().min(1).max(4096),
    }),
    output: z.strictObject({ result: z.unknown() }),
    alias: "apps.readResource",
  }),
  appsSendMessage: method({
    input: z.strictObject({
      appId: z.string(),
      text: z.string().min(1).max(APP_MESSAGE_MAX),
    }),
    output: z.strictObject({ sent: z.literal(true) }),
    alias: "apps.sendMessage",
  }),
  importsMachines: method({
    output: importMachinesSchema,
    alias: "imports.machines",
  }),
  importsScan: method({
    input: importScanInputSchema,
    output: importScanSchema,
    alias: "imports.scan",
  }),
  importsApply: method({
    input: importApplyInputSchema,
    output: importAppliedSchema,
    alias: "imports.apply",
  }),
  importsNeedsValues: method({
    input: z.strictObject({ connection: z.string() }),
    output: z.array(z.string()),
    alias: "imports.needsValues",
  }),
  connectionsSignIn: method({
    input: signInInputSchema,
    output: signInStartSchema,
    alias: "connections.signIn",
  }),
  connectionsFinishSignIn: method({
    input: finishSignInInputSchema,
    output: z.strictObject({ connection: z.string() }),
    alias: "connections.finishSignIn",
  }),
  connectionsSetClientCredentials: method({
    input: clientCredentialsInputSchema,
    output: clientCredentialsResultSchema,
    alias: "connections.setClientCredentials",
  }),
  connectionsAuthorizationServers: method({
    input: z.strictObject({ connection: z.string() }),
    output: serverOptionsSchema,
    alias: "connections.authorizationServers",
  }),
  organizationStatus: method({
    input: z.strictObject({ origin: z.string().max(2048).optional() }),
    output: organizationStatusSchema,
    alias: "organization.status",
  }),
  organizationSet: method({
    input: organizationInputSchema.extend({
      origin: z.string().max(2048).optional(),
    }),
    output: organizationStatusSchema,
    alias: "organization.set",
  }),
  organizationSignIn: method({
    input: z.strictObject({ origin: z.string().max(2048).optional() }),
    output: organizationSignInSchema,
    alias: "organization.signIn",
  }),
  organizationSignOut: method({
    input: z.strictObject({ origin: z.string().max(2048).optional() }),
    output: organizationStatusSchema,
    alias: "organization.signOut",
  }),
  organizationForget: method({
    input: z.strictObject({ origin: z.string().max(2048).optional() }),
    output: organizationStatusSchema,
    alias: "organization.forget",
  }),
  connectionsSignOut: method({
    input: z.strictObject({ connection: z.string() }),
    output: z.strictObject({
      connection: z.string(),
      wasSignedIn: z.boolean(),
      revoked: z.boolean(),
    }),
    alias: "connections.signOut",
  }),
  accessChanged: event(z.strictObject({ at: z.number() }), { alias: "access" }),
  signInChanged: event(signInEventSchema, { alias: "sign-in" }),
});
