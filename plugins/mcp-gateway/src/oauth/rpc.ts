import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ConnectionError } from "../connections.js";
import { SignInError } from "./errors.js";
import {
  clientCredentialsInputSchema,
  clientCredentialsResultSchema,
  serverOptionsSchema,
  finishSignInInputSchema,
  signInInputSchema,
  signInStartSchema,
} from "./sign-in.js";
import type { SignInService } from "./sign-in.js";

export const signInRpcMethods = {
  "connections.signIn": {
    input: signInInputSchema,
    output: signInStartSchema,
  },
  "connections.finishSignIn": {
    input: finishSignInInputSchema,
    output: z.strictObject({ connection: z.string() }),
  },
  "connections.setClientCredentials": {
    input: clientCredentialsInputSchema,
    output: clientCredentialsResultSchema,
  },
  "connections.authorizationServers": {
    input: z.strictObject({ connection: z.string() }),
    output: serverOptionsSchema,
  },
  "connections.signOut": {
    input: z.strictObject({ connection: z.string() }),
    output: z.strictObject({
      connection: z.string(),
      wasSignedIn: z.boolean(),
      revoked: z.boolean(),
    }),
  },
} as const;

async function refusing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new experimental_PluginRpcRefusal({
        code: error.code,
        message: error.message,
      });
    }
    if (error instanceof SignInError) {
      throw new experimental_PluginRpcRefusal({
        code:
          error.code === "bad_origin" ||
          error.code === "bad_callback" ||
          error.code === "bad_input"
            ? "invalid"
            : "conflict",
        message: error.message,
      });
    }
    throw error;
  }
}

export function signInRpcHandlers(signIn: SignInService) {
  return {
    "connections.signIn": (input: z.infer<typeof signInInputSchema>) =>
      refusing(() => signIn.begin(input)),
    "connections.finishSignIn": ({
      callbackUrl,
    }: z.infer<typeof finishSignInInputSchema>) =>
      refusing(async () => ({
        connection: (await signIn.finish(new URL(callbackUrl).searchParams)).id,
      })),
    "connections.setClientCredentials": (
      input: z.infer<typeof clientCredentialsInputSchema>,
    ) => refusing(() => signIn.setClientCredentials(input)),
    "connections.authorizationServers": ({
      connection,
    }: {
      connection: string;
    }) => refusing(() => signIn.serverOptions(connection)),
    "connections.signOut": ({ connection }: { connection: string }) =>
      refusing(async () => {
        const result = await signIn.signOut(connection);
        return {
          connection: result.id,
          wasSignedIn: result.wasSignedIn,
          revoked: result.revoked,
        };
      }),
  };
}
