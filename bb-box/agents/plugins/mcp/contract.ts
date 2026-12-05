import { contract, op, type Static, Type } from "@bb-box/agents-plugin";

/**
 * The MCP server's sign-ins: agents outside Agents (Claude Code, Codex, ChatGPT, any MCP
 * client) that a person let in through OAuth. The gateway speaks the protocols
 * (`/mcp`, `/oauth/mcp/*`, the `.well-known` metadata, in `@bb-box/agents-server`'s `mcp/`) and asks
 * these operations, by name, for everything that is kept.
 */

const Ok = Type.Object({ ok: Type.Boolean() });
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(
  schema: T,
) => Type.Union([schema, Type.Null()]);

/** What a person let an agent do: only read, or act as they do. */
export const McpAccess = Type.Union([
  Type.Literal("read-only"),
  Type.Literal("full-access"),
]);
export type McpAccess = Static<typeof McpAccess>;
export const MCP_ACCESS: readonly McpAccess[] = ["read-only", "full-access"];

export const McpClient = Type.Object({
  id: Type.String(),
  /** What the agent calls itself. Its own word, so shown as such. */
  name: Type.String(),
  /** Where its sign-in went back to: a port on someone's computer, or a hosted agent's server. */
  redirectHost: Type.String(),
  access: McpAccess,
  createdBy: Type.String(),
  createdAt: Type.Number(),
  lastUsedAt: Nullable(Type.Number()),
});
export type McpClient = Static<typeof McpClient>;

/** What every access token's secret starts with: an API token's prefix, so the gateway reads it. */
export const MCP_TOKEN_PREFIX = "agents_mcp_";
/** What every refresh token starts with. Never accepted as a bearer. */
export const MCP_REFRESH_PREFIX = "agentsrefresh_";
/** How many agents one person may have signed in. The oldest goes first. */
export const MAX_MCP_CLIENTS = 50;

const Issued = Type.Object({
  ok: Type.Literal(true),
  accessToken: Type.String(),
  refreshToken: Type.String(),
  expiresIn: Type.Number(),
  access: McpAccess,
});
/** RFC 6749 §5.2: the error a token request is answered with. */
const Refused = Type.Object({
  ok: Type.Literal(false),
  error: Type.Union([
    Type.Literal("invalid_grant"),
    Type.Literal("invalid_request"),
  ]),
  description: Type.String(),
});
export type McpIssued = Static<typeof Issued>;
export type McpRefused = Static<typeof Refused>;

export const mcp = contract("mcp", {
  clients: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Object({ clients: Type.Array(McpClient) }),
    description:
      "The agents you signed in through the MCP server. The owner sees everyone's.",
    doors: {
      http: { method: "GET", path: "/mcp/clients" },
      cli: { path: "mcp clients", summary: "List agents signed in over MCP" },
    },
  }),
  revoke: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({ clientId: Type.String() }),
    output: Ok,
    description:
      "Sign an agent out of the MCP server: your own, or anyone's as the owner.",
    doors: { http: { method: "DELETE", path: "/mcp/clients/:clientId" } },
  }),
  /** The gateway's, once a person approved a sign-in: a code the agent trades for tokens. */
  approve: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      userId: Type.String(),
      clientId: Type.String(),
      clientName: Type.String(),
      redirectUri: Type.String(),
      codeChallenge: Type.String(),
      resource: Type.String(),
      access: McpAccess,
    }),
    output: Type.Object({ code: Type.String() }),
  }),
  /** The gateway's: a code and its PKCE verifier, traded once for tokens. */
  exchange: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    secret: ["code", "codeVerifier"],
    input: Type.Object({
      code: Type.String(),
      clientId: Type.String(),
      redirectUri: Type.String(),
      codeVerifier: Type.String(),
      resource: Type.String(),
    }),
    output: Type.Union([Issued, Refused]),
  }),
  /** The gateway's: a refresh token traded for new tokens. The old pair stops working. */
  refresh: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    secret: ["refreshToken"],
    input: Type.Object({
      refreshToken: Type.String(),
      clientId: Type.String(),
    }),
    output: Type.Union([Issued, Refused]),
  }),
  /** The gateway's question: whose access token is this? Null for one unknown or expired. */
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
        scope: Type.Union([Type.Literal("read"), Type.Literal("write")]),
        access: McpAccess,
        clientName: Type.String(),
      }),
    ),
  }),
});
