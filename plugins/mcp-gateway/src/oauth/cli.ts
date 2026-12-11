import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ConnectionError } from "../connections.js";
import { machineSetupProblem } from "../settings-text.js";
import { SignInError } from "./errors.js";
import {
  clientCredentialsInputSchema,
  finishSignInInputSchema,
  organizationInputSchema,
} from "./sign-in.js";
import type { OrganizationView, SignInService } from "./sign-in.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;
const AUTHORIZATION_SERVER_OPTION = {
  type: "string",
  description:
    "Which of the server's authorization servers to sign in at, when it lists more than one. Only the person chooses: refused inside a thread",
} as const;
const CONNECTION_POSITIONAL = {
  name: "connection",
  description: "A connection's short name or id, from `bb mcp-gateway list`",
  required: true,
} as const;

function refuse(error: unknown): never {
  if (error instanceof ConnectionError) {
    throw new PluginCliError(error.message, {
      code: `connection_${error.code}`,
      hint: "Run `bb mcp-gateway list` to see the connections.",
    });
  }
  if (error instanceof SignInError) {
    throw new PluginCliError(error.message, {
      code: `sign_in_${error.code}`,
      hint:
        error.code === "bad_origin"
          ? "Pass --origin with an https address of this bb or a loopback address, or leave --origin out to use this machine."
          : "Run `bb mcp-gateway sign-in <connection>` to start again.",
    });
  }
  throw error;
}

function personOnly(threadId: string | null | undefined, what: string): void {
  if (threadId !== undefined && threadId !== null) {
    throw new PluginCliError(
      `${what} is set up by the person, not in a thread`,
      {
        code: "person_only",
        hint: "Ask the person: they use Settings → MCP connections → Organization sign-in.",
      },
    );
  }
}

const ORIGIN_OPTION = {
  type: "string",
  description:
    "The address you open bb at, where the sign-in comes back to, such as https://you.getbb.app. Defaults to bb's public address, or this machine",
} as const;

export function organizationText(view: OrganizationView): string {
  if (!view.configured)
    return [
      "No organization sign-in is set up.",
      "Set one up with `bb mcp-gateway org set --issuer <address> --client-id <id>`.",
      `The redirect address to register at your identity provider: ${view.redirectUri}`,
    ].join("\n");
  const who = view.email === null ? "" : ` as ${view.email}`;
  const state = view.signedIn
    ? `Signed in${who} at ${view.label ?? ""}${view.renews ? " · renews by itself" : " · sign in again when it ends"}`
    : view.endedAt !== null
      ? `The sign-in to ${view.label ?? ""} ended. Sign in again with \`bb mcp-gateway org sign-in\`.`
      : `Not signed in. Sign in with \`bb mcp-gateway org sign-in\`.`;
  return [
    `Organization: ${view.issuer ?? ""}`,
    `Client ID: ${view.clientId ?? ""}${view.hasSecret ? " (with a secret)" : ""}`,
    state,
    `Connections that sign in through it: ${view.connections}`,
    `Redirect address: ${view.redirectUri}`,
  ].join("\n");
}

export function signInCommands(signIn: SignInService) {
  return {
    "sign-in": cliCommand({
      summary:
        "Print the address to open in a browser to sign in to a connection's server",
      positionals: [CONNECTION_POSITIONAL],
      options: {
        origin: {
          type: "string",
          description:
            "The address you open bb at, where the sign-in comes back to, such as https://you.getbb.app. Defaults to bb's public address, or this machine",
        },
        "client-id": {
          type: "string",
          description:
            "The client ID of an OAuth app you registered with the server's sign-in service, for services that do not let bb register itself",
        },
        "client-secret": {
          type: "string",
          stdin: true,
          description:
            "That OAuth app's client secret, if it has one. Pipe it with --client-secret-stdin to keep it out of the process list",
        },
        "authorization-server": AUTHORIZATION_SERVER_OPTION,
        browser: {
          type: "boolean",
          description:
            "Sign in in a browser even though the connection signs in through your organization",
        },
        organization: {
          type: "boolean",
          description:
            "Sign in through your organization instead of in a browser. Only the person chooses: refused inside a thread",
        },
        "choose-again": {
          type: "boolean",
          description:
            "List the server's authorization servers again even though one was chosen before",
        },
        json: JSON_OPTION,
      },
      async run(input, context) {
        if (
          input.options.browser === true &&
          input.options.organization === true
        ) {
          throw new PluginCliError(
            "choose --browser or --organization, not both",
            { code: "invalid_input" },
          );
        }
        if (
          input.options.organization === true &&
          context.threadId !== undefined &&
          context.threadId !== null
        ) {
          throw new PluginCliError(
            "signing in through the organization instead is chosen by the person, not in a thread",
            {
              code: "person_only",
              hint: "Ask the person: they choose it in Settings → MCP connections, or run this command outside a thread.",
            },
          );
        }
        if (
          input.options["authorization-server"] !== undefined &&
          context.threadId !== undefined &&
          context.threadId !== null
        ) {
          throw new PluginCliError(
            "the authorization server is chosen by the person, not in a thread",
            {
              code: "person_only",
              hint: "Ask the person: bb_mcp_sign_in shows them a card where they choose, or they use Settings → MCP connections.",
            },
          );
        }
        try {
          const started = await signIn.begin({
            connection: input.positionals.connection,
            ...(input.options.origin === undefined
              ? {}
              : { origin: input.options.origin }),
            ...(input.options["client-id"] === undefined
              ? {}
              : { clientId: input.options["client-id"] }),
            ...(input.options["client-secret"] === undefined
              ? {}
              : { clientSecret: input.options["client-secret"] }),
            ...(input.options["authorization-server"] === undefined
              ? {}
              : { authorizationServer: input.options["authorization-server"] }),
            ...(input.options["choose-again"] === true
              ? { chooseAgain: true }
              : {}),
            ...(input.options.browser === true ? { organization: false } : {}),
            ...(input.options.organization === true
              ? { organization: true }
              : {}),
          });
          if (input.options.json) {
            return {
              exitCode: started.status === "open" ? 0 : 1,
              stdout: JSON.stringify(started, null, 2),
            };
          }
          if (started.status === "choose_server") {
            return {
              exitCode: 1,
              stdout: [
                started.message,
                ...started.options.map(
                  (option) =>
                    `  ${option.url}${option.url === started.current ? "  (now)" : ""}`,
                ),
                "Run this command again with --authorization-server <one of these> to sign in there.",
              ].join("\n"),
            };
          }
          if (started.status === "needs_client") {
            return {
              exitCode: 1,
              stdout: [
                started.message,
                `Redirect address for that app: ${started.redirectUri}`,
                "Then run this command again with --client-id <id>, and --client-secret-stdin if the app has a secret.",
              ].join("\n"),
            };
          }
          if (started.status === "signed_in") {
            return {
              exitCode: 0,
              stdout:
                "Signed in through your organization. bb keeps the token; it is never printed.",
            };
          }
          const minutes = Math.max(
            1,
            Math.round((started.expiresAt - Date.now()) / 60_000),
          );
          return {
            exitCode: 0,
            stdout: [
              started.organization === true
                ? "This connection signs in through your organization, and that sign-in is needed first. Open this address in a browser to sign in to your organization:"
                : "Open this address in a browser to sign in:",
              started.authorizationUrl,
              `It works for ${minutes} minutes. bb keeps the token; it is never printed.`,
              "If the browser cannot reach bb afterwards, copy the address it ends on and run `bb mcp-gateway finish-sign-in <address>`.",
            ].join("\n"),
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "client-credentials": cliCommand({
      summary:
        "Sign bb in to a connection's server as a machine, with a client ID and a client secret or private key (OAuth client credentials)",
      positionals: [CONNECTION_POSITIONAL],
      options: {
        "client-id": {
          type: "string",
          description:
            "The client ID the server's authorization service gave you for bb",
        },
        "client-secret": {
          type: "string",
          stdin: true,
          description:
            "The client's secret. Pipe it with --client-secret-stdin to keep it out of the process list",
        },
        "private-key": {
          type: "string",
          stdin: true,
          description:
            "The client's private key, an unencrypted PKCS#8 PEM, for signed assertions (private_key_jwt). Pipe it with --private-key-stdin",
        },
        "authorization-server": AUTHORIZATION_SERVER_OPTION,
        json: JSON_OPTION,
      },
      async run(input, context) {
        if (context.threadId !== undefined && context.threadId !== null) {
          throw new PluginCliError(
            "client credentials are entered by the person, not in a thread",
            {
              code: "person_only",
              hint: "Ask the person: bb_mcp_update_connection with clientCredentials shows them a card to type them into, or they use Settings → MCP connections.",
            },
          );
        }
        const parsed = clientCredentialsInputSchema.safeParse({
          connection: input.positionals.connection,
          clientId: input.options["client-id"],
          secret: input.options["client-secret"],
          privateKey: input.options["private-key"],
          authorizationServer: input.options["authorization-server"],
        });
        if (!parsed.success) {
          throw new PluginCliError(
            "give --client-id and either --client-secret-stdin or --private-key-stdin",
            {
              code: "invalid_input",
              hint: 'For example: printf %s "$SECRET" | bb mcp-gateway client-credentials <connection> --client-id <id> --client-secret-stdin',
            },
          );
        }
        try {
          const result = await signIn.setClientCredentials(parsed.data);
          if (input.options.json) {
            return {
              exitCode: result.ok ? 0 : 1,
              stdout: JSON.stringify(result, null, 2),
            };
          }
          return {
            exitCode: result.ok ? 0 : 1,
            stdout:
              machineSetupProblem(parsed.data.connection, result) ??
              "Stored. bb got a token with them; the secret is never printed.",
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "finish-sign-in": cliCommand({
      summary:
        "Finish a sign-in from the address the browser ended on, when the browser could not reach bb",
      positionals: [
        {
          name: "callback-url",
          description:
            "The full address the browser ended on after you signed in",
          required: true,
        },
      ],
      options: { json: JSON_OPTION },
      async run(input) {
        const parsed = finishSignInInputSchema.safeParse({
          callbackUrl: input.positionals["callback-url"],
        });
        if (!parsed.success) {
          throw new PluginCliError("that is not an address", {
            code: "invalid_input",
            hint: "Copy the whole address from the browser's address bar, starting with http.",
          });
        }
        try {
          const connection = await signIn.finish(
            new URL(parsed.data.callbackUrl).searchParams,
          );
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify({ connection: connection.id }, null, 2)
              : `Signed in to ${connection.name}.`,
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "org set": cliCommand({
      summary:
        "Set up the organization sign-in: your identity provider's issuer and bb's client there (enterprise-managed authorization)",
      options: {
        issuer: {
          type: "string",
          required: true,
          description:
            "The identity provider's issuer address, such as https://acme.okta.com",
        },
        "client-id": {
          type: "string",
          required: true,
          description: "The client ID your organization registered for bb",
        },
        "client-secret": {
          type: "string",
          stdin: true,
          description:
            "That client's secret, if it has one. Pipe it with --client-secret-stdin to keep it out of the process list",
        },
        origin: ORIGIN_OPTION,
        json: JSON_OPTION,
      },
      async run(input, context) {
        personOnly(context.threadId, "the organization sign-in");
        const parsed = organizationInputSchema.safeParse({
          issuer: input.options.issuer,
          clientId: input.options["client-id"],
          clientSecret: input.options["client-secret"],
        });
        if (!parsed.success)
          throw new PluginCliError("give --issuer and --client-id", {
            code: "invalid_input",
            hint: "For example: bb mcp-gateway org set --issuer https://acme.okta.com --client-id 0oa123",
          });
        try {
          const view = await signIn.setOrganization(
            parsed.data,
            input.options.origin,
          );
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(view, null, 2)
              : organizationText(view),
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "org sign-in": cliCommand({
      summary:
        "Print the address to open in a browser to sign in to your organization",
      options: { origin: ORIGIN_OPTION, json: JSON_OPTION },
      async run(input, context) {
        personOnly(context.threadId, "the organization sign-in");
        try {
          const started = await signIn.signInToOrganization(
            input.options.origin,
          );
          if (input.options.json)
            return { exitCode: 0, stdout: JSON.stringify(started, null, 2) };
          return {
            exitCode: 0,
            stdout: [
              "Open this address in a browser to sign in to your organization:",
              started.authorizationUrl,
              "bb keeps what it gets; it is never printed.",
              "If the browser cannot reach bb afterwards, copy the address it ends on and run `bb mcp-gateway finish-sign-in <address>`.",
            ].join("\n"),
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "org status": cliCommand({
      summary: "Show the organization sign-in",
      options: { origin: ORIGIN_OPTION, json: JSON_OPTION },
      async run(input, context) {
        personOnly(context.threadId, "the organization sign-in");
        try {
          const view = await signIn.organizationStatus(input.options.origin);
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(view, null, 2)
              : organizationText(view),
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "org sign-out": cliCommand({
      summary:
        "Sign out of your organization; connections that sign in through it stop getting new tokens",
      options: { json: JSON_OPTION },
      async run(input, context) {
        personOnly(context.threadId, "the organization sign-in");
        try {
          const view = await signIn.signOutOfOrganization();
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(view, null, 2)
              : "Signed out of your organization. bb deleted what it kept.",
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "org forget": cliCommand({
      summary: "Forget the organization sign-in and its settings",
      options: { json: JSON_OPTION },
      async run(input, context) {
        personOnly(context.threadId, "the organization sign-in");
        try {
          const view = await signIn.forgetOrganization();
          return {
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(view, null, 2)
              : "bb forgot the organization sign-in.",
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
    "sign-out": cliCommand({
      summary: "Sign out of a connection's server and delete the stored token",
      positionals: [CONNECTION_POSITIONAL],
      options: { json: JSON_OPTION },
      async run(input) {
        try {
          const result = await signIn.signOut(input.positionals.connection);
          if (input.options.json) {
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                z
                  .object({
                    id: z.string(),
                    wasSignedIn: z.boolean(),
                    revoked: z.boolean(),
                  })
                  .parse(result),
                null,
                2,
              ),
            };
          }
          return {
            exitCode: 0,
            stdout: !result.wasSignedIn
              ? "bb was not signed in to this connection."
              : result.revoked
                ? "Signed out. The server's sign-in service withdrew the token."
                : "Signed out. bb deleted the token.",
          };
        } catch (error) {
          return refuse(error);
        }
      },
    }),
  };
}
