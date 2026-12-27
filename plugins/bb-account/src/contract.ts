import { defineService, event, method } from "@get-bb/plugin";
import { z } from "zod";
import {
  ACCOUNT_REALTIME_CHANNEL,
  accountStatusSchema,
  loginPollOutputSchema,
  loginViewSchema,
  signOutResultSchema,
} from "./schemas.js";

export {
  ACCOUNT_REALTIME_CHANNEL,
  type AccountStatus,
  type LoginState,
  type LoginView,
  type SignOutResult,
} from "./schemas.js";
export const CONNECT_PLUGIN_ID = "connect";

export const STATUS_METHOD = "bb-account.v1.status";
export const WAIT_FOR_STATUS_CHANGE_METHOD =
  "bb-account.v1.waitForStatusChange";
export const FETCH_METHOD = "bb-account.v1.fetch";
export const ADOPT_CONNECT_CREDENTIAL_METHOD =
  "bb-account.v1.adoptConnectCredential";
export const CONNECT_CREDENTIAL_METHOD = "bb-account.v1.connectCredential";
export const CONFIRM_REFUSED_CREDENTIAL_METHOD =
  "bb-account.v1.confirmRefusedCredential";

export const LONG_POLL_TIMEOUT_MS = 25_000;
export const FETCH_BODY_MAX_BYTES = 1024 * 1024;
export const FETCH_REQUEST_BODY_MAX_BYTES = 16 * 1024 * 1024;
export const FETCH_TIMEOUT_MIN_MS = 1_000;
export const FETCH_TIMEOUT_DEFAULT_MS = 15_000;
export const FETCH_TIMEOUT_MAX_MS = 65_000;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const emptyInputSchema = z.object({}).strict().nullish();

export const fetchInputSchema = z
  .object({
    target: z
      .enum(["api", "gate"])
      .describe('"api" is the getbb.app apex; "gate" is this server\'s gate'),
    method: z.enum(["GET", "POST"]),
    path: z
      .string()
      .min(1)
      .max(2048)
      .describe(
        'Starts with "/api/ai/" ("/api/connect/" is reserved for the connect plugin); no query, fragment, "..", or "//"',
      ),
    body: jsonValueSchema.nullable().default(null),
    timeoutMs: z
      .number()
      .int()
      .min(FETCH_TIMEOUT_MIN_MS)
      .max(FETCH_TIMEOUT_MAX_MS)
      .default(FETCH_TIMEOUT_DEFAULT_MS)
      .describe("Give up on getbb.app after this many milliseconds"),
  })
  .strict();

export type AccountFetchInput = z.infer<typeof fetchInputSchema>;

export const fetchOutputSchema = z
  .object({
    status: z.number().int(),
    body: jsonValueSchema.nullable(),
  })
  .strict();

export type AccountFetchResult = z.infer<typeof fetchOutputSchema>;

export const adoptInputSchema = z
  .object({
    credential: z.string().min(1).max(4096),
    baseUrl: z.string().url(),
    replaces: z
      .string()
      .min(1)
      .max(4096)
      .nullable()
      .describe(
        "The credential connect saw in bb account, or null when it saw bb account signed out. Adoption only proceeds while this still matches.",
      ),
  })
  .strict();

export const adoptOutputSchema = z
  .object({ result: z.enum(["adopted", "rejected", "changed"]) })
  .strict();

export type AdoptResult = z.infer<typeof adoptOutputSchema>["result"];

export const connectCredentialOutputSchema = z
  .object({
    credential: z
      .object({
        baseUrl: z.string().url(),
        serverUrl: z.string().url(),
        serverId: z.string().min(1),
        credential: z.string().min(1),
      })
      .strict()
      .nullable(),
  })
  .strict();

const discoverable = (name: string) =>
  ({ method: name, discoverable: true }) as const;

export const Account = defineService(
  "bb-account",
  {
    status: method({
      description:
        "This bb's getbb.app account. revision increases on every change.",
      input: emptyInputSchema,
      output: accountStatusSchema,
      alias: discoverable(STATUS_METHOD),
    }),
    waitForStatusChange: method({
      description:
        "Long-poll: resolves once revision exceeds afterRevision, or after 25 seconds with the current status.",
      input: z.object({ afterRevision: z.number().int() }).strict(),
      output: accountStatusSchema,
      alias: discoverable(WAIT_FOR_STATUS_CHANGE_METHOD),
    }),
    fetch: method({
      description:
        'Authenticated JSON request to getbb.app as this server, for paths under "/api/ai/". The credential is attached but never returned. A 401 signs the account out once getbb.app confirms it no longer accepts the credential.',
      input: fetchInputSchema,
      output: fetchOutputSchema,
      alias: discoverable(FETCH_METHOD),
    }),
  },
  {
    description:
      "Sign-in state for this bb's getbb.app account, and authenticated requests to getbb.app made as this server.",
  },
);

const baseUrlOverrideSchema = z.string().url().nullable().default(null);

export const AccountSetup = defineService("bb-account/setup", {
  changed: event(loginPollOutputSchema, { alias: ACCOUNT_REALTIME_CHANNEL }),
  adoptConnectCredential: method({
    input: adoptInputSchema,
    output: adoptOutputSchema,
    alias: ADOPT_CONNECT_CREDENTIAL_METHOD,
  }),
  connectCredential: method({
    input: emptyInputSchema,
    output: connectCredentialOutputSchema,
    alias: CONNECT_CREDENTIAL_METHOD,
  }),
  confirmRefusedCredential: method({
    input: z.object({ credential: z.string().min(1) }).strict(),
    output: accountStatusSchema,
    alias: CONFIRM_REFUSED_CREDENTIAL_METHOD,
  }),
  startLogin: method({
    input: z.object({ baseUrl: baseUrlOverrideSchema }).strict(),
    output: loginViewSchema,
    alias: "login.start",
  }),
  pollLogin: method({
    input: z
      .object({ loginId: z.string().min(1).nullable().default(null) })
      .strict(),
    output: loginPollOutputSchema,
    alias: "login.poll",
  }),
  cancelLogin: method({
    input: z.object({ loginId: z.string().min(1) }).strict(),
    output: z.object({ login: loginViewSchema.nullable() }).strict(),
    alias: "login.cancel",
  }),
  redeemCode: method({
    input: z
      .object({
        code: z.string().trim().min(1).max(64),
        baseUrl: baseUrlOverrideSchema,
      })
      .strict(),
    output: accountStatusSchema,
    alias: "redeemCode",
  }),
  signOut: method({
    input: emptyInputSchema,
    output: signOutResultSchema,
    alias: "signOut",
  }),
});

export type RedeemErrorCode =
  | "invalid_code"
  | "expired_code"
  | "already_used"
  | "network";
