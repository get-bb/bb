import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ConnectionError } from "../connections.js";
import { machineSetupProblem } from "../settings-text.js";
import { SignInError } from "./errors.js";
import {
  clientCredentialsInputSchema,
  finishSignInInputSchema,
} from "./sign-in.js";
import type { SignInService } from "./sign-in.js";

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
        "choose-again": {
          type: "boolean",
          description:
            "List the server's authorization servers again even though one was chosen before",
        },
        json: JSON_OPTION,
      },
      async run(input, context) {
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
                ...(started.resourceName === null
                  ? []
                  : [`${started.resourceName} lists:`]),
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
          const minutes = Math.max(
            1,
            Math.round((started.expiresAt - Date.now()) / 60_000),
          );
          return {
            exitCode: 0,
            stdout: [
              "Open this address in a browser to sign in:",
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
