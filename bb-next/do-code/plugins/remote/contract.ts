import { contract, op, type Static, Type } from "@do-code/plugin";

/**
 * The remote tier: how a program on somebody's own server works with a workspace. It calls in
 * with an API token (`tokens`) and is called back with signed webhooks (`webhooks`).
 */

const InWorkspace = { workspaceId: Type.Optional(Type.String()) };
const Ok = Type.Object({ ok: Type.Boolean() });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

export const TokenScope = Type.Union([Type.Literal("read"), Type.Literal("write")]);
export type TokenScope = Static<typeof TokenScope>;

export const ApiToken = Type.Object({
  id: Type.String(),
  name: Type.String(),
  scope: TokenScope,
  workspaceId: Type.String(),
  createdBy: Type.String(),
  createdAt: Type.Number(),
  expiresAt: Nullable(Type.Number()),
  lastUsedAt: Nullable(Type.Number()),
});
export type ApiToken = Static<typeof ApiToken>;

/** What every token's secret starts with, which is how the gateway knows one. */
export const TOKEN_PREFIX = "docode_";
/** How many tokens one person may have in one workspace. */
export const MAX_TOKENS = 20;

export const tokens = contract("tokens", {
  create: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({
      ...InWorkspace,
      name: Type.String({ minLength: 1, maxLength: 80 }),
      scope: TokenScope,
      expiresInDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
    }),
    output: Type.Object({ token: ApiToken, secret: Type.String() }),
    description:
      "Make an API token for this workspace. A program sends it as `Authorization: Bearer <secret>` to /api/v1 and acts as you, in this workspace only; a `read` token can only call operations that read. The secret is shown once.",
    doors: {
      http: { method: "POST", path: "/tokens", status: 201 },
      cli: { path: "token create", summary: "Make an API token", positionals: ["name", "scope"] },
    },
  }),
  list: op({
    scope: "app",
    input: Type.Object(InWorkspace),
    output: Type.Object({ tokens: Type.Array(ApiToken) }),
    description: "Your API tokens in this workspace. An admin sees everyone's.",
    doors: {
      http: { method: "GET", path: "/tokens" },
      cli: { path: "token list", summary: "List API tokens" },
    },
  }),
  revoke: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({ ...InWorkspace, tokenId: Type.String() }),
    output: Ok,
    description: "Revoke an API token: your own, or anyone's as an admin.",
    doors: { http: { method: "DELETE", path: "/tokens/:tokenId" } },
  }),
  /** The gateway's question: whose token is this? Null for one unknown, revoked or expired. */
  resolve: op({
    scope: "app",
    internal: true,
    audit: false,
    secret: ["secret"],
    input: Type.Object({ secret: Type.String() }),
    output: Nullable(
      Type.Object({
        tokenId: Type.String(),
        userId: Type.String(),
        workspaceId: Type.String(),
        scope: TokenScope,
      }),
    ),
  }),
});

/** Every event a webhook can ask for. `*` in a webhook's list means all of them. */
export const WEBHOOK_EVENTS = ["thread.created", "thread.status", "ping"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** How many webhooks a workspace may have. */
export const MAX_WEBHOOKS = 10;

export const Webhook = Type.Object({
  id: Type.String(),
  name: Type.String(),
  url: Type.String(),
  events: Type.Array(Type.String()),
  createdBy: Nullable(Type.String()),
  createdAt: Type.Number(),
  /** Switched off after too many deliveries failed in a row. */
  disabled: Type.Boolean(),
  /** The last delivery that was sent or given up on. */
  last: Nullable(Type.Object({ at: Type.Number(), status: Type.String() })),
});
export type Webhook = Static<typeof Webhook>;

export const Delivery = Type.Object({
  id: Type.String(),
  event: Type.String(),
  at: Type.Number(),
  /** `pending` is waiting to be sent or sent again; `failed` was given up on. */
  status: Type.Union([Type.Literal("pending"), Type.Literal("delivered"), Type.Literal("failed")]),
  attempts: Type.Number(),
  error: Type.Optional(Type.String()),
});
export type Delivery = Static<typeof Delivery>;

const WebhookId = Type.Object({ ...InWorkspace, webhookId: Type.String() });

export const webhooks = contract("webhooks", {
  create: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    person: true,
    input: Type.Object({
      ...InWorkspace,
      name: Type.String({ minLength: 1, maxLength: 80 }),
      url: Type.String({ minLength: 1, maxLength: 2000 }),
      events: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }),
    }),
    output: Type.Object({ webhook: Webhook, secret: Type.String() }),
    description:
      "Have this workspace POST its events to a URL, signed. Events: `thread.created` (a thread was started; data: id, title, kind, createdBy), `thread.status` (a thread came to rest; data: id, title, status which is `done`, `waiting` or `failed`), `ping` (sent by webhooks.test), or `*` for all of them. Private threads are never sent. The body is JSON `{ id, event, workspaceId, at, data }` and the header `x-docode-signature: t=<unix seconds>,v1=<hex>` is the HMAC-SHA256 of `<t>.<raw body>` with the signing secret, which is shown once.",
    doors: { http: { method: "POST", path: "/webhooks", status: 201 } },
  }),
  list: op({
    scope: "workspace",
    allow: "admin",
    input: Type.Object(InWorkspace),
    output: Type.Object({ webhooks: Type.Array(Webhook) }),
    description: "The workspace's webhooks, each with how its last delivery went.",
    doors: { http: { method: "GET", path: "/webhooks" } },
  }),
  remove: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    person: true,
    input: WebhookId,
    output: Ok,
    description: "Remove a webhook. Nothing more is sent to it, not even what was waiting.",
    doors: { http: { method: "DELETE", path: "/webhooks/:webhookId" } },
  }),
  deliveries: op({
    scope: "workspace",
    allow: "admin",
    input: WebhookId,
    output: Type.Object({ deliveries: Type.Array(Delivery) }),
    description: "A webhook's last deliveries, newest first.",
    doors: { http: { method: "GET", path: "/webhooks/:webhookId/deliveries" } },
  }),
  test: op({
    scope: "workspace",
    kind: "write",
    allow: "admin",
    person: true,
    input: WebhookId,
    output: Type.Object({ delivery: Delivery }),
    description: "Send a `ping` event to a webhook now, and say how it went.",
    doors: { http: { method: "POST", path: "/webhooks/:webhookId/test" } },
  }),
});
