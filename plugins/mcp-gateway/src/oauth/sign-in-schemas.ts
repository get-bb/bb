import { z } from "zod";

export const signInInputSchema = z.strictObject({
  connection: z.string(),
  origin: z.string().max(2048).optional(),
  clientId: z.string().trim().min(1).max(2048).optional(),
  clientSecret: z.string().min(1).max(8192).optional(),
  authorizationServer: z.string().max(2048).optional(),
  chooseAgain: z.boolean().optional(),
  organization: z.boolean().optional(),
});
export type SignInInput = z.infer<typeof signInInputSchema>;

export const serverOptionSchema = z.strictObject({
  url: z.string(),
  label: z.string(),
  organization: z.boolean().optional(),
});

export const serverOptionsSchema = z.strictObject({
  options: z.array(serverOptionSchema),
  current: z.string().nullable(),
  previous: serverOptionSchema.nullable(),
  resourceName: z.string().nullable(),
});

export const signInStartSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("open"),
    authorizationUrl: z.string(),
    expiresAt: z.number(),
    organization: z.boolean().optional(),
  }),
  z.strictObject({
    status: z.literal("signed_in"),
  }),
  z.strictObject({
    status: z.literal("needs_client"),
    message: z.string(),
    redirectUri: z.string(),
  }),
  z.strictObject({
    status: z.literal("choose_server"),
    message: z.string(),
    options: z.array(serverOptionSchema),
    current: z.string().nullable(),
    previous: serverOptionSchema.nullable(),
    resourceName: z.string().nullable(),
  }),
]);
export type SignInStart = z.infer<typeof signInStartSchema>;

export const clientCredentialsInputSchema = z
  .strictObject({
    connection: z.string(),
    clientId: z.string().trim().min(1).max(2048),
    secret: z.string().min(1).max(8192).optional(),
    privateKey: z.string().min(1).max(16384).optional(),
    authorizationServer: z.string().max(2048).optional(),
  })
  .refine(
    (input) =>
      (input.secret === undefined) !== (input.privateKey === undefined),
    "give either a client secret or a private key",
  );
export type ClientCredentialsInput = z.infer<
  typeof clientCredentialsInputSchema
>;

export const clientCredentialsResultSchema = z.strictObject({
  connection: z.string(),
  ok: z.boolean(),
  state: z.enum(["signed_in", "refused", "no_token", "failed"]),
  error: z.string().nullable(),
});
export type ClientCredentialsResult = z.infer<
  typeof clientCredentialsResultSchema
>;

export const organizationInputSchema = z.strictObject({
  issuer: z.string().trim().min(1).max(2048),
  clientId: z.string().trim().min(1).max(2048),
  clientSecret: z.string().min(1).max(8192).optional(),
});
export type OrganizationInput = z.infer<typeof organizationInputSchema>;

export const organizationStatusSchema = z.strictObject({
  configured: z.boolean(),
  issuer: z.string().nullable(),
  label: z.string().nullable(),
  clientId: z.string().nullable(),
  hasSecret: z.boolean(),
  signedIn: z.boolean(),
  renews: z.boolean(),
  email: z.string().nullable(),
  signedInAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  redirectUri: z.string(),
  connections: z.number(),
});
export type OrganizationView = z.infer<typeof organizationStatusSchema>;

export const organizationSignInSchema = z.strictObject({
  authorizationUrl: z.string(),
  expiresAt: z.number(),
});

export const finishSignInInputSchema = z.strictObject({
  callbackUrl: z.url().max(8192),
});

export const signInEventSchema = z.strictObject({
  connectionId: z.string(),
  outcome: z.enum(["signed_in", "signed_out", "failed", "ended"]),
  message: z.string().nullable(),
});
export type SignInEvent = z.infer<typeof signInEventSchema>;
