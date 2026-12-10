import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import type { PluginCliContext, PluginCliResult } from "@get-bb/plugin-sdk";
import { isPerson, needsPersonMessage } from "../person.js";
import { z } from "zod";
import { ConnectionError } from "../connections.js";
import { SignInError } from "./errors.js";
import { finishSignInInputSchema } from "./sign-in.js";
import type { SignInService } from "./sign-in.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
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
          ? "Pass --origin with the address you open bb at."
          : "Run `bb mcp-gateway sign-in <connection>` to start again.",
    });
  }
  throw error;
}

export type SignInFromThread = (
  context: PluginCliContext,
  request: { connection: string; json: boolean },
) => Promise<PluginCliResult | null>;

export function signInCommands(
  signIn: SignInService,
  fromThread?: SignInFromThread,
) {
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
        json: JSON_OPTION,
      },
      async run(input, context) {
        try {
          const ownApp =
            input.options["client-id"] !== undefined ||
            input.options["client-secret"] !== undefined;
          const actor = context.experimental_actor;
          if (ownApp && actor !== undefined && !isPerson(actor)) {
            throw new PluginCliError(
              needsPersonMessage(actor, "sign in with an OAuth app's client"),
              {
                code: "needs_person",
                hint: "Leave out --client-id and --client-secret: from a thread the sign-in card asks the person.",
              },
            );
          }
          const routed =
            fromThread === undefined || ownApp
              ? null
              : await fromThread(context, {
                  connection: input.positionals.connection,
                  json: input.options.json === true,
                });
          if (routed !== null) return routed;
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
          });
          if (input.options.json) {
            return {
              exitCode: started.status === "open" ? 0 : 1,
              stdout: JSON.stringify(started, null, 2),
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
      async run(input, context) {
        const actor = context.experimental_actor;
        if (actor !== undefined && !isPerson(actor)) {
          throw new PluginCliError(
            needsPersonMessage(actor, "finish a sign-in"),
            {
              code: "needs_person",
              hint: "The person finishes a sign-in in the browser, or runs this command outside a thread.",
            },
          );
        }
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
