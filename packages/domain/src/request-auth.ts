import { z } from "zod";
import { accessCredentialKindSchema } from "./access.js";
import { pluginIdSchema } from "./plugin-id.js";

/**
 * How the request that supplied a message's text was authenticated.
 *
 * The server sets it from the request's verified access, never from the
 * request body or a self-declared header, so a client cannot choose it. It
 * says nothing the server did not check: `initiator`, `senderThreadId`, and
 * `originPluginId` stay what the sender claimed.
 *
 * - `connect-session`: the bb Connect gate admitted the owner's browser
 *   session, and the request carried this start's tunnel marker. The gate
 *   admits only the server owner, so `accountId` is the owner's bb account;
 *   it is null when the gate predates forwarding it.
 * - `credential`: a paired sign-in. `credentialKind` says which:
 *   `browser` and `device` were paired with a code, `device-browser` was
 *   minted by the `device` named in `parentCredentialId`, and
 *   `local-browser` was minted with the local token (the desktop app).
 * - `plugin`: a running plugin's verified caller token.
 * - `local`: the server machine's local access token, which the CLI, agents,
 *   and any process of the same OS user can read.
 * - `machine`: a host daemon key or a Connect machine verdict.
 * - `oauth`: an OAuth client admitted by the bb Connect gate.
 * - `unauthenticated`: no credential; sign-in is not required on this server.
 * - `server`: bb's own work with no request behind it, such as a system notice.
 */
export const requestAuthSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("connect-session"),
    accountId: z.string().min(1).nullable(),
  }),
  z.object({
    kind: z.literal("credential"),
    credentialId: z.string().min(1),
    credentialKind: accessCredentialKindSchema,
    parentCredentialId: z.string().min(1).nullable(),
  }),
  z.object({ kind: z.literal("plugin"), pluginId: pluginIdSchema }),
  z.object({ kind: z.literal("local") }),
  z.object({ kind: z.literal("machine") }),
  z.object({ kind: z.literal("oauth") }),
  z.object({ kind: z.literal("unauthenticated") }),
  z.object({ kind: z.literal("server") }),
]);
export type RequestAuth = z.infer<typeof requestAuthSchema>;

export const SERVER_REQUEST_AUTH: RequestAuth = { kind: "server" };
