import { z } from "zod";
import { ConnectionError } from "../connections.js";
import type { ConnectionStore, ResolvedConnection } from "../connections.js";
import type { Gateway } from "../engine/gateway.js";
import type { UpstreamTarget } from "../engine/upstream.js";
import { ChooseServerError, SignInError } from "./errors.js";
import type { OAuthConnection, OAuthManager, ServerChoice } from "./manager.js";
import type { Origins } from "./origins.js";

export const SIGN_IN_CHANNEL = "sign-in";

export const signInInputSchema = z.strictObject({
  connection: z.string(),
  origin: z.string().max(2048).optional(),
  clientId: z.string().trim().min(1).max(2048).optional(),
  clientSecret: z.string().min(1).max(8192).optional(),
  authorizationServer: z.string().max(2048).optional(),
  chooseAgain: z.boolean().optional(),
});
export type SignInInput = z.infer<typeof signInInputSchema>;

export const serverOptionSchema = z.strictObject({
  url: z.string(),
  label: z.string(),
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

export const finishSignInInputSchema = z.strictObject({
  callbackUrl: z.url().max(8192),
});

export const signInEventSchema = z.strictObject({
  connectionId: z.string(),
  outcome: z.enum(["signed_in", "signed_out", "failed", "ended"]),
  message: z.string().nullable(),
});
export type SignInEvent = z.infer<typeof signInEventSchema>;

export interface SignInService {
  begin(input: SignInInput): Promise<SignInStart>;

  finish(query: URLSearchParams): Promise<OAuthConnection>;
  signOut(
    reference: string,
  ): Promise<{ id: string; wasSignedIn: boolean; revoked: boolean }>;
  setClientCredentials(
    input: ClientCredentialsInput,
  ): Promise<ClientCredentialsResult>;
  serverOptions(
    reference: string,
  ): Promise<z.infer<typeof serverOptionsSchema>>;
}

const ASKS_FOR_CLIENT = new Set([
  "needs_client",
  "registration_refused",
  "client_mismatch",
]);

export function createSignInService(deps: {
  connections: ConnectionStore;
  oauth: OAuthManager;
  origins: Origins;
  gateway(): Pick<Gateway, "forget" | "probe">;
  target(connection: ResolvedConnection): UpstreamTarget;
  changed(event: SignInEvent): void;
}): SignInService {
  const { connections, oauth, origins } = deps;
  const resolve = (reference: string): ResolvedConnection => {
    const found = connections.find(reference);
    const resolved = found === null ? null : connections.resolve(found.id);
    if (resolved === null)
      throw new ConnectionError("not_found", `no connection "${reference}"`);
    return resolved;
  };
  return {
    async begin(input) {
      if (input.clientSecret !== undefined && input.clientId === undefined) {
        throw new SignInError(
          "bad_input",
          "a client secret needs the client ID it belongs to",
        );
      }
      const connection = resolve(input.connection);
      const origin = await origins.pick(input.origin);
      const redirectUri = origins.callbackUrl(origin);
      if (!oauth.wasChallenged(connection.id))
        await deps.gateway().probe(deps.target(connection));
      try {
        const started = await oauth.begin(connection, {
          redirectUri,
          ...(input.authorizationServer === undefined
            ? {}
            : { authorizationServer: input.authorizationServer }),
          ...(input.chooseAgain === true ? { chooseAgain: true } : {}),
          clientDocumentUrl: await origins.reachableClientDocument(origin),
          ...(input.clientId === undefined
            ? {}
            : {
                client: {
                  id: input.clientId,
                  ...(input.clientSecret === undefined
                    ? {}
                    : { secret: input.clientSecret }),
                },
              }),
        });
        return { status: "open", ...started };
      } catch (error) {
        if (error instanceof ChooseServerError)
          return {
            status: "choose_server",
            message: error.message,
            options: error.options,
            current: error.current,
            previous: error.previous,
            resourceName: error.resourceName,
          };
        if (error instanceof SignInError && ASKS_FOR_CLIENT.has(error.code))
          return {
            status: "needs_client",
            message: error.message,
            redirectUri,
          };
        throw error;
      }
    },
    async finish(query) {
      try {
        const connection = await oauth.finish(query, (id) =>
          connections.resolve(id),
        );
        await deps.gateway().forget(connection.id);
        deps.changed({
          connectionId: connection.id,
          outcome: "signed_in",
          message: null,
        });
        return connection;
      } catch (error) {
        if (error instanceof SignInError && error.connectionId !== null) {
          deps.changed({
            connectionId: error.connectionId,
            outcome: "failed",
            message: error.message,
          });
        }
        throw error;
      }
    },
    async setClientCredentials(input) {
      const connection = resolve(input.connection);
      if (connection.command !== null) {
        throw new SignInError(
          "bad_input",
          `${connection.name} is a local command; client credentials are for remote servers`,
        );
      }
      let choice: ServerChoice | null;
      try {
        choice = await oauth.chooseServer(
          connection,
          input.authorizationServer === undefined
            ? {}
            : { authorizationServer: input.authorizationServer },
        );
      } catch (error) {
        if (!(error instanceof ChooseServerError)) throw error;
        throw new SignInError(
          "bad_input",
          `${error.message} bb stored nothing. The choices: ${error.options.map((option) => option.url).join(", ")}`,
        );
      }
      oauth.setMachine(
        connection,
        input.privateKey === undefined
          ? { clientId: input.clientId, secret: input.secret ?? "" }
          : { clientId: input.clientId, privateKey: input.privateKey },
        choice,
      );
      await deps.gateway().forget(connection.id);
      const probe = await deps.gateway().probe(deps.target(connection));
      const error = probe.ok ? null : probe.error;
      const machine = oauth.machines().get(connection.id);
      const state = probe.ok
        ? "signed_in"
        : (machine?.refusedAt ?? null) !== null
          ? "refused"
          : machine?.hasToken === true
            ? "failed"
            : "no_token";
      deps.changed({
        connectionId: connection.id,
        outcome: probe.ok ? "signed_in" : "failed",
        message: error,
      });
      return { connection: connection.id, ok: probe.ok, state, error };
    },
    async serverOptions(reference) {
      const connection = resolve(reference);
      if (!oauth.wasChallenged(connection.id))
        await deps.gateway().probe(deps.target(connection));
      return oauth.serverOptions(connection);
    },
    async signOut(reference) {
      const connection = resolve(reference);
      const result = await oauth.signOut(connection);
      await deps.gateway().forget(connection.id);
      deps.changed({
        connectionId: connection.id,
        outcome: "signed_out",
        message: null,
      });
      return { id: connection.id, ...result };
    },
  };
}
