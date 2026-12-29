import { z } from "zod";
import { ConnectionError } from "../connections.js";
import type { ConnectionStore, ResolvedConnection } from "../connections.js";
import type { Gateway } from "../engine/gateway.js";
import type { UpstreamTarget } from "../engine/upstream.js";
import {
  ChooseServerError,
  NeedsSignInError,
  OrganizationDeniedError,
  OrganizationNeededError,
  OrganizationTokenError,
  SignInError,
} from "./errors.js";
import type { OAuthConnection, OAuthManager, ServerChoice } from "./manager.js";
import type { Organization, OrganizationStatus } from "./org.js";
import type { Origins } from "./origins.js";
import { ORGANIZATION_ID } from "./sign-in-ids.js";
import type {
  SignInInput,
  serverOptionsSchema,
  SignInStart,
  ClientCredentialsInput,
  ClientCredentialsResult,
  OrganizationInput,
  OrganizationView,
  organizationSignInSchema,
  SignInEvent,
} from "./sign-in-schemas.js";

export { ORGANIZATION_ID } from "./sign-in-ids.js";

export * from "./sign-in-schemas.js";

export interface SignInService {
  begin(input: SignInInput): Promise<SignInStart>;

  finish(
    query: URLSearchParams,
  ): Promise<{ id: string; name: string; organization: boolean }>;
  signOut(
    reference: string,
  ): Promise<{ id: string; wasSignedIn: boolean; revoked: boolean }>;
  setClientCredentials(
    input: ClientCredentialsInput,
  ): Promise<ClientCredentialsResult>;
  serverOptions(
    reference: string,
  ): Promise<z.infer<typeof serverOptionsSchema>>;
  organizationStatus(origin?: string): Promise<OrganizationView>;
  setOrganization(
    input: OrganizationInput,
    origin?: string,
  ): Promise<OrganizationView>;
  signInToOrganization(
    origin?: string,
  ): Promise<z.infer<typeof organizationSignInSchema>>;
  signOutOfOrganization(origin?: string): Promise<OrganizationView>;
  forgetOrganization(origin?: string): Promise<OrganizationView>;
}

const ASKS_FOR_CLIENT = new Set([
  "needs_client",
  "registration_refused",
  "client_mismatch",
]);

export function createSignInService(deps: {
  connections: ConnectionStore;
  oauth: OAuthManager;
  organization: Organization;
  origins: Origins;
  gateway(): Pick<Gateway, "forget" | "probe">;
  target(connection: ResolvedConnection): UpstreamTarget;
  changed(event: SignInEvent): void;
}): SignInService {
  const { connections, oauth, origins, organization } = deps;
  const enterpriseIds = (): string[] =>
    connections
      .list()
      .filter(
        (connection) =>
          connection.command === null && oauth.organizationUse(connection.id),
      )
      .map((connection) => connection.id);
  const forgetEnterprise = async (): Promise<void> => {
    for (const id of enterpriseIds()) await deps.gateway().forget(id);
  };
  const view = async (
    status: OrganizationStatus,
    origin?: string,
  ): Promise<OrganizationView> => ({
    configured: status.configured,
    issuer: status.issuer,
    label: status.label,
    clientId: status.clientId,
    hasSecret: status.hasSecret,
    signedIn: status.signedIn,
    renews: status.renews,
    email: status.email,
    signedInAt: status.signedInAt,
    endedAt: status.endedAt,
    redirectUri: origins.callbackUrl(await origins.pick(origin)),
    connections: status.configured ? enterpriseIds().length : 0,
  });
  const organizationChanged = (
    outcome: SignInEvent["outcome"],
    message: string | null = null,
  ): void => {
    deps.changed({ connectionId: ORGANIZATION_ID, outcome, message });
  };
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
        if (input.organization === true) {
          if (!organization.configured())
            throw new SignInError(
              "bad_input",
              "Set up the organization sign-in first, in Settings → MCP connections",
            );
          oauth.useOrganization(connection, true);
        }
        if (
          input.organization !== false &&
          oauth.organizationUse(connection.id)
        ) {
          try {
            const result = await oauth.signInThroughOrganization(connection, {
              ...(input.authorizationServer === undefined
                ? {}
                : { authorizationServer: input.authorizationServer }),
              ...(input.chooseAgain === true ? { chooseAgain: true } : {}),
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
            if (result === "signed_in") {
              await deps.gateway().forget(connection.id);
              deps.changed({
                connectionId: connection.id,
                outcome: "signed_in",
                message: null,
              });
              return { status: "signed_in" };
            }
            if (input.organization === true) {
              oauth.useOrganization(connection, false);
              throw new SignInError(
                "not_offered",
                `${connection.name}'s authorization server does not take sign-ins through your organization. Sign in in a browser instead.`,
              );
            }
          } catch (error) {
            if (
              (error instanceof NeedsSignInError &&
                error.need === "organization") ||
              error instanceof OrganizationNeededError
            ) {
              const started = await organization.begin(redirectUri);
              return { status: "open", ...started, organization: true };
            }
            if (
              error instanceof OrganizationDeniedError ||
              error instanceof OrganizationTokenError
            )
              throw new SignInError("denied", error.message);
            throw error;
          }
        }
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
            options: await oauth.annotate(connection, error.options),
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
        const signedIn = await organization.finish(query);
        if (signedIn !== null) {
          await forgetEnterprise();
          organizationChanged("signed_in");
          return {
            id: ORGANIZATION_ID,
            name: `your organization (${signedIn.label ?? ""})`,
            organization: true,
          };
        }
      } catch (error) {
        if (error instanceof SignInError)
          organizationChanged("failed", error.message);
        throw error;
      }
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
        return {
          id: connection.id,
          name: connection.name,
          organization: false,
        };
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
    async organizationStatus(origin) {
      return view(organization.status(), origin);
    },
    async setOrganization(input, origin) {
      const status = await organization.configure({
        issuer: input.issuer,
        clientId: input.clientId,
        ...(input.clientSecret === undefined
          ? {}
          : { clientSecret: input.clientSecret }),
      });
      await forgetEnterprise();
      organizationChanged(status.signedIn ? "signed_in" : "signed_out");
      return view(status, origin);
    },
    async signInToOrganization(origin) {
      if (!organization.configured())
        throw new SignInError(
          "bad_input",
          "Set up the organization sign-in first: its issuer and bb's client ID there",
        );
      return organization.begin(
        origins.callbackUrl(await origins.pick(origin)),
      );
    },
    async signOutOfOrganization(origin) {
      organization.signOut();
      await forgetEnterprise();
      organizationChanged("signed_out");
      return view(organization.status(), origin);
    },
    async forgetOrganization(origin) {
      const before = enterpriseIds();
      organization.forget();
      for (const id of before) await deps.gateway().forget(id);
      organizationChanged("signed_out");
      return view(organization.status(), origin);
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
