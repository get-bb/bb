import { Refusal } from "@get-bb/plugin/server";
import type { z } from "zod";
import { ConnectionError } from "../connections.js";
import { SignInError } from "./errors.js";
import type {
  clientCredentialsInputSchema,
  finishSignInInputSchema,
  organizationInputSchema,
  signInInputSchema,
} from "./sign-in.js";
import type { SignInService } from "./sign-in.js";

async function refusing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new Refusal({
        code: error.code,
        message: error.message,
      });
    }
    if (error instanceof SignInError) {
      throw new Refusal({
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
    connectionsSignIn: (input: z.infer<typeof signInInputSchema>) =>
      refusing(() => signIn.begin(input)),
    connectionsFinishSignIn: ({
      callbackUrl,
    }: z.infer<typeof finishSignInInputSchema>) =>
      refusing(async () => ({
        connection: (await signIn.finish(new URL(callbackUrl).searchParams)).id,
      })),
    connectionsSetClientCredentials: (
      input: z.infer<typeof clientCredentialsInputSchema>,
    ) => refusing(() => signIn.setClientCredentials(input)),
    connectionsAuthorizationServers: ({ connection }: { connection: string }) =>
      refusing(() => signIn.serverOptions(connection)),
    organizationStatus: ({ origin }: { origin?: string }) =>
      refusing(() => signIn.organizationStatus(origin)),
    organizationSet: ({
      origin,
      ...input
    }: z.infer<typeof organizationInputSchema> & { origin?: string }) =>
      refusing(() => signIn.setOrganization(input, origin)),
    organizationSignIn: ({ origin }: { origin?: string }) =>
      refusing(() => signIn.signInToOrganization(origin)),
    organizationSignOut: ({ origin }: { origin?: string }) =>
      refusing(() => signIn.signOutOfOrganization(origin)),
    organizationForget: ({ origin }: { origin?: string }) =>
      refusing(() => signIn.forgetOrganization(origin)),
    connectionsSignOut: ({ connection }: { connection: string }) =>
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
