import { contract, event, op, type Static, Type } from "@do-code/plugin";

export const MAX_CONNECTORS = 20;
/** Tools past this many per connector are not offered: every tool costs prompt space each turn. */
export const MAX_TOOLS_PER_CONNECTOR = 60;
/** How much text one tool call may hand back to a thread; the rest is cut and said to be. */
export const MAX_RESULT_CHARS = 100_000;
/** The most of an MCP App's page that is handed to a browser. */
export const MAX_APP_HTML_BYTES = 512 * 1024;
/** A result larger than this is not kept a second time for a tool's app: the app gets its text. */
export const MAX_APP_RESULT_CHARS = 64_000;

/**
 * What a tool's result carries, as `details.app`, when the tool has an MCP App: a page of the
 * service's own that shows the result. It is everything the app needs to be shown and told what
 * happened; the page itself is read with `connectors.appResource` when someone asks to see it.
 */
export type ConnectorAppDetail = {
  workspaceId: string;
  connectorId: string;
  /** The `ui://` address of the page, as the tool declared it. */
  uri: string;
  /** The name the service knows the tool by. */
  tool: string;
  /** What the tool was called with. */
  input: Record<string, unknown>;
  /** What it answered, as MCP has it. Absent when it was too long to keep twice. */
  result?: { content: unknown[]; isError: boolean; structuredContent?: unknown };
};

/** A connector as it is listed: what it is and how it is doing. Holds nothing secret. */
export const ConnectorShape = Type.Object({
  id: Type.String(),
  name: Type.String(),
  url: Type.String(),
  enabled: Type.Boolean(),
  /** `needs_auth` means someone has to sign in to the service before it can be used. */
  status: Type.Union([
    Type.Literal("connected"),
    Type.Literal("needs_auth"),
    Type.Literal("error"),
  ]),
  /** Why it is not connected, when `status` is `error`. */
  error: Type.Union([Type.String(), Type.Null()]),
  /** The tools it offers, as the agent sees them. */
  tools: Type.Array(Type.Object({ name: Type.String(), description: Type.String() })),
  addedAt: Type.Number(),
});
export type Connector = Static<typeof ConnectorShape>;

/** A connector, and where to send the person if they must sign in to the service. */
export const ConnectorResultShape = Type.Object({
  connector: ConnectorShape,
  authorizationUrl: Type.Optional(Type.String()),
});
export type ConnectorOutcome = Static<typeof ConnectorResultShape>;

/** A connector's tool as a thread offers it to its agent. */
export const ConnectorToolShape = Type.Object({
  connectorId: Type.String(),
  connector: Type.String(),
  /** The name the agent calls it by: the connector's name, then the tool's. */
  name: Type.String(),
  /** The name the service knows it by. */
  tool: Type.String(),
  description: Type.String(),
  /** JSON Schema of its arguments. */
  parameters: Type.Record(Type.String(), Type.Unknown()),
  /** The MCP App the tool declares for its results: a `ui://` resource of the connector. */
  app: Type.Optional(Type.Object({ uri: Type.String() })),
});
export type ConnectorTool = Static<typeof ConnectorToolShape>;

// Absent, it is the workspace the call is made in: a thread's own, or the caller's personal one.
const workspaceId = Type.Optional(Type.String());
const connectorId = Type.String();

export const connectors = contract("connectors", {
  list: op({
    scope: "workspace",
    input: Type.Object({ workspaceId }),
    output: Type.Object({ connectors: Type.Array(ConnectorShape) }),
    description: "The workspace's connectors and how each is doing",
    doors: {
      http: { method: "GET", path: "/connectors" },
      cli: { path: "connector list", summary: "List the workspace's connectors" },
    },
  }),
  add: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({
      workspaceId,
      name: Type.String(),
      url: Type.String({ description: "The address of the service's MCP server" }),
      token: Type.Optional(
        Type.String({ description: "A fixed access token, for a service that issues one" }),
      ),
      clientId: Type.Optional(
        Type.String({ description: "An app registered with the service by hand" }),
      ),
      clientSecret: Type.Optional(Type.String()),
    }),
    output: ConnectorResultShape,
    secret: ["token", "clientSecret"],
    description: "Add a connector by the address of its MCP server, and try to connect",
    doors: { http: { method: "POST", path: "/connectors", status: 201 } },
  }),
  connect: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, connectorId }),
    output: ConnectorResultShape,
    description:
      "Connect again and refresh the tools. Starts a sign-in where the service wants one: " +
      "`authorizationUrl` is where to send the person",
    doors: { http: { method: "POST", path: "/connectors/:connectorId/connect" } },
  }),
  authorize: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, code: Type.String(), state: Type.String() }),
    output: ConnectorResultShape,
    secret: ["code", "state"],
    description: "Finish a sign-in with the code and state the service sent the person back with",
    doors: { http: { method: "POST", path: "/connectors/authorize" } },
  }),
  /** Where a service sends the person's browser back to. It finds the workspace in `state`. */
  callback: op({
    scope: "app",
    kind: "write",
    // `workspaceId` is in the address the service was given, for a workspace that is not the
    // person's own: the gateway admits them to it, or refuses, before this runs.
    input: Type.Object({ workspaceId, code: Type.String(), state: Type.String() }),
    output: ConnectorResultShape,
    secret: ["code", "state"],
    description: "The return from a service's sign-in page",
    doors: { http: { method: "GET", path: "/connectors/callback" } },
  }),
  setEnabled: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, connectorId, enabled: Type.Boolean() }),
    output: ConnectorShape,
    description: "Turn a connector on or off. Off, its tools are no thread's",
    doors: { http: { method: "PATCH", path: "/connectors/:connectorId" } },
  }),
  remove: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({ workspaceId, connectorId }),
    output: Type.Object({ removed: Type.Boolean() }),
    description: "Remove a connector, and its credentials with it",
    doors: { http: { method: "DELETE", path: "/connectors/:connectorId" } },
  }),
  /** The tools of every enabled, connected connector: what a thread offers its agent. */
  tools: op({
    scope: "workspace",
    internal: true,
    input: Type.Object({ workspaceId }),
    output: Type.Object({
      tools: Type.Array(ConnectorToolShape),
      // Every connector, working or not, for what the agent is told of them.
      connectors: Type.Array(ConnectorShape),
    }),
  }),
  /**
   * Call a connector's tool. It runs in the workspace because the credentials are there: a
   * thread gets the result and never the token.
   */
  callTool: op({
    scope: "workspace",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      workspaceId,
      connectorId,
      tool: Type.String(),
      arguments: Type.Record(Type.String(), Type.Unknown()),
    }),
    output: Type.Object({
      content: Type.Array(Type.Unknown()),
      isError: Type.Boolean(),
      structuredContent: Type.Optional(Type.Unknown()),
    }),
  }),
  /**
   * The page of an MCP App: a `ui://` resource of a connector, which a tool named as the way to
   * show its results. It is only ever shown in a frame with no network and no way to this app.
   */
  appResource: op({
    scope: "workspace",
    input: Type.Object({ workspaceId, connectorId, uri: Type.String() }),
    output: Type.Object({ html: Type.String() }),
    description: "The HTML of an MCP App a connector's tool declares, by its ui:// address",
    doors: { http: { method: "GET", path: "/connectors/:connectorId/app" } },
  }),
  /**
   * A call of a connector's tool made by its MCP App, for the person looking at it. It is held
   * to the workspace's permissions as the agent is, except that it cannot ask: a call that would
   * need approval is refused.
   */
  appCallTool: op({
    scope: "workspace",
    kind: "write",
    input: Type.Object({
      workspaceId,
      connectorId,
      /** The name the service knows the tool by. */
      tool: Type.String(),
      arguments: Type.Record(Type.String(), Type.Unknown()),
    }),
    output: Type.Object({
      content: Type.Array(Type.Unknown()),
      isError: Type.Boolean(),
      structuredContent: Type.Optional(Type.Unknown()),
    }),
    description: "Call a connector's tool from its MCP App, where the workspace allows the tool",
    doors: { http: { method: "POST", path: "/connectors/:connectorId/app/call" } },
  }),
  /**
   * Answer what the agent asked a person for about a connector: a sign-in to the service, which
   * is only ever declined here (it is finished on the service's own page), or the access token
   * of one reached with a token, which adds the connector with it.
   */
  answer: op({
    scope: "thread",
    kind: "write",
    person: true,
    // What is typed goes to the workspace's credentials and nowhere else.
    secret: ["values"],
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      /** `decline`: the person chose not to sign in, or not to give the token. */
      action: Type.Optional(Type.Literal("decline")),
      /** For a token: `{ ACCESS_TOKEN: "..." }`. */
      values: Type.Optional(Type.Record(Type.String(), Type.String())),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Give the access token the agent asked for, or decline a sign-in or a token",
    doors: { http: { method: "POST", path: "/connectors/threads/:threadId/requests/:requestId" } },
  }),
  /**
   * A sign-in the agent asked for from a thread was finished, on the service's page: the thread
   * is told how its connector got on, and stops showing the Sign in button.
   */
  signedIn: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({ threadId: Type.String(), connector: ConnectorShape }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  changed: event(Type.Object({ workspaceId: Type.String() })),
});
