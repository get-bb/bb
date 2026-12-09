import { z } from "zod";

export const WORKSPACE_CONNECTION_SCOPES = [
  "threads:read",
  "threads:tell",
] as const;
export const WORKSPACE_CONNECTIONS_DISABLED_CODE =
  "workspace_connections_disabled";
export const WORKSPACE_CONNECTIONS_DISABLED_MESSAGE =
  "Workspace connections are behind the workspaceConnections experiment, which is off on this bb. Turn it on in Settings → Experiments or with `bb settings experiment workspaceConnections true`.";

export const workspaceConnectionScopeSchema = z.enum(
  WORKSPACE_CONNECTION_SCOPES,
);
export type WorkspaceConnectionScope = z.infer<
  typeof workspaceConnectionScopeSchema
>;

export const workspaceConnectionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    scopes: z.array(z.string()),
    status: z.enum(["connecting", "connected", "offline", "revoked", "held"]),
    lastError: z.string().nullable(),
    remoteServerId: z.string(),
    remoteLabel: z.string().nullable(),
    remoteVersion: z.string().nullable(),
    createdAt: z.number().int(),
    revokedAt: z.number().int().nullable(),
    revokedReason: z.string().nullable(),
  })
  .strict();
export type WorkspaceConnection = z.infer<typeof workspaceConnectionSchema>;

export const workspaceConnectionListResponseSchema = z
  .object({ connections: z.array(workspaceConnectionSchema) })
  .strict();
export type WorkspaceConnectionListResponse = z.infer<
  typeof workspaceConnectionListResponseSchema
>;

export const startWorkspaceSignInRequestSchema = z
  .object({
    url: z.string().min(1),
    name: z.string().min(1).nullable(),
    scopes: z.array(workspaceConnectionScopeSchema).min(1),
    method: z.enum(["browser", "device"]),
  })
  .strict();
export type StartWorkspaceSignInRequest = z.infer<
  typeof startWorkspaceSignInRequestSchema
>;

export const startWorkspaceSignInResponseSchema = z.discriminatedUnion(
  "method",
  [
    z
      .object({
        method: z.literal("browser"),
        flowId: z.string(),
        authorizationUrl: z.string(),
      })
      .strict(),
    z
      .object({
        method: z.literal("device"),
        flowId: z.string(),
        userCode: z.string(),
        verificationUri: z.string(),
        verificationUriComplete: z.string(),
        expiresAt: z.number().int(),
      })
      .strict(),
  ],
);
export type StartWorkspaceSignInResponse = z.infer<
  typeof startWorkspaceSignInResponseSchema
>;

export const workspaceSignInStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z
    .object({
      status: z.literal("connected"),
      connection: workspaceConnectionSchema,
    })
    .strict(),
  z.object({ status: z.literal("failed"), message: z.string() }).strict(),
]);
export type WorkspaceSignInState = z.infer<typeof workspaceSignInStateSchema>;

export const removeWorkspaceConnectionResponseSchema = z
  .object({ removed: z.literal(true), remoteRevoked: z.boolean() })
  .strict();
export type RemoveWorkspaceConnectionResponse = z.infer<
  typeof removeWorkspaceConnectionResponseSchema
>;

export const locateThreadQuerySchema = z
  .object({ threadId: z.string().min(1) })
  .strict();
export type LocateThreadQuery = z.infer<typeof locateThreadQuerySchema>;

export const locateThreadResponseSchema = z
  .object({ connection: workspaceConnectionSchema.nullable() })
  .strict();
export type LocateThreadResponse = z.infer<typeof locateThreadResponseSchema>;

export const incomingWorkspaceConnectionSchema = z
  .object({
    id: z.string(),
    clientId: z.string(),
    label: z.string(),
    userId: z.string(),
    scopes: z.array(z.string()),
    remoteServerId: z.string().nullable(),
    remoteLabel: z.string().nullable(),
    remoteVersion: z.string().nullable(),
    connected: z.boolean(),
    createdAt: z.number().int(),
    lastUsedAt: z.number().int(),
  })
  .strict();
export type IncomingWorkspaceConnection = z.infer<
  typeof incomingWorkspaceConnectionSchema
>;

export const incomingWorkspaceConnectionListResponseSchema = z
  .object({ connections: z.array(incomingWorkspaceConnectionSchema) })
  .strict();
export type IncomingWorkspaceConnectionListResponse = z.infer<
  typeof incomingWorkspaceConnectionListResponseSchema
>;

export const revokeIncomingConnectionResponseSchema = z
  .object({ revoked: z.literal(true) })
  .strict();
export type RevokeIncomingConnectionResponse = z.infer<
  typeof revokeIncomingConnectionResponseSchema
>;

export const approveDeviceSignInRequestSchema = z
  .object({ userCode: z.string().min(1), approve: z.boolean() })
  .strict();
export type ApproveDeviceSignInRequest = z.infer<
  typeof approveDeviceSignInRequestSchema
>;

export const approveDeviceSignInResponseSchema = z
  .object({
    approved: z.boolean(),
    clientName: z.string(),
    scopes: z.array(z.string()),
  })
  .strict();
export type ApproveDeviceSignInResponse = z.infer<
  typeof approveDeviceSignInResponseSchema
>;

export const incomingConnectionRequestSchema = z
  .object({
    clientName: z.string(),
    scopes: z.array(z.string()),
    redirectHost: z.string().nullable(),
  })
  .strict();
export type IncomingConnectionRequest = z.infer<
  typeof incomingConnectionRequestSchema
>;

export const incomingConsentQuerySchema = z
  .object({ oauthQuery: z.string().min(1) })
  .strict();
export type IncomingConsentQuery = z.infer<typeof incomingConsentQuerySchema>;

export const decideIncomingConsentRequestSchema = z
  .object({ oauthQuery: z.string().min(1), approve: z.boolean() })
  .strict();
export type DecideIncomingConsentRequest = z.infer<
  typeof decideIncomingConsentRequestSchema
>;

export const decideIncomingConsentResponseSchema = z
  .object({ redirectUrl: z.string() })
  .strict();
export type DecideIncomingConsentResponse = z.infer<
  typeof decideIncomingConsentResponseSchema
>;

export const deviceSignInQuerySchema = z
  .object({ userCode: z.string().min(1) })
  .strict();
export type DeviceSignInQuery = z.infer<typeof deviceSignInQuerySchema>;

export const WORKSPACE_CONNECTION_PAGE_PATHS = {
  signIn: "/oauth/sign-in",
  consent: "/oauth/consent",
  device: "/oauth/device",
  resume: "/oauth/resume",
  signInResult: "/oauth/result",
} as const;

export function workspaceConnectionProxyPath(connectionId: string): string {
  return `/api/v1/connections/${encodeURIComponent(connectionId)}/proxy`;
}
