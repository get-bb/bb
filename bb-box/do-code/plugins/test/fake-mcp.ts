import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A remote MCP server, and the OAuth authorization server in front of it, listening on a local
 * port. Enough of both protocols for a client to connect, list tools, call them and sign in.
 * Both are at one address: the MCP server at `/mcp`, the authorization server beside it.
 */
export type FakeMcpOptions = {
  /** Require this fixed bearer token. */
  token?: string;
  /** Require an OAuth access token, issued by the fake authorization server. */
  oauth?: boolean;
  /**
   * The one app the authorization server knows. It then lets no app register itself, as Slack's
   * does not, and gives a token only to this id and secret.
   */
  client?: { id: string; secret: string };
  /** Offer a tool with an MCP App: a `ui://` page that shows its result. */
  app?: boolean;
};

const ACCESS_TOKEN = "access-token-1";
export const GOOD_CODE = "good-code";

const TOOLS = [
  {
    name: "add",
    description: "Add two numbers",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  },
  {
    name: "whoami",
    description: "Say who is calling",
    inputSchema: { type: "object" },
  },
  {
    name: "always.fails",
    description: "A tool that reports failure",
    inputSchema: { type: "object" },
  },
];

export const APP_URI = "ui://fake/chart.html";
/**
 * A small MCP App: it greets its host, shows the tool input and result it is told about, and
 * has a button that calls another tool of the same server.
 */
export const APP_HTML = `<!doctype html><title>Chart</title><p id=out>waiting</p><button id=add>Add</button><script>
let sent = 0
const out = document.getElementById("out")
const waiting = new Map()
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++sent
    waiting.set(id, { resolve, reject })
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*")
  })
addEventListener("message", (event) => {
  const message = event.data
  if (event.source !== parent || !message || message.jsonrpc !== "2.0") return
  if (message.id !== undefined && message.method === undefined) {
    const entry = waiting.get(message.id)
    waiting.delete(message.id)
    if (entry) message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result)
    return
  }
  if (message.method === "ui/notifications/tool-input") out.dataset.input = JSON.stringify(message.params.arguments)
  if (message.method === "ui/notifications/tool-result") out.textContent = "result: " + JSON.stringify(message.params.content)
})
ask("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "fake", version: "1" }, appCapabilities: {} }).then((result) => {
  out.dataset.host = JSON.stringify(result.hostInfo)
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*")
})
document.getElementById("add").onclick = () =>
  ask("tools/call", { name: "add", arguments: { a: 2, b: 3 } }).then((result) => {
    out.dataset.called = JSON.stringify(result)
  })
window.unknown = () => ask("ui/nope", {}).then(() => "answered", (error) => "error: " + error.message)
</script>`;
/** A resource that is too large to be shown as an app. */
export const BIG_APP_URI = "ui://fake/big.html";

const APP_TOOLS = [
  {
    name: "chart",
    description: "Draw a chart of some numbers",
    inputSchema: { type: "object", properties: { values: { type: "array" } } },
    _meta: { ui: { resourceUri: APP_URI } },
  },
  {
    name: "model_only",
    description: "A tool no app may call",
    inputSchema: { type: "object" },
    _meta: { ui: { visibility: ["model"] } },
  },
];

export async function fakeMcp(options: FakeMcpOptions = {}) {
  const calls: { tool: string; args: unknown; authorization: string | null }[] =
    [];
  const requests: string[] = [];
  /** Where the sign-in page sent each person back to. */
  const authorized: string[] = [];
  let down = false;

  const json = (
    value: unknown,
    status = 200,
    headers: Record<string, string> = {},
  ) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  let ISSUER = "";
  let MCP_URL = "";

  const answer = async (
    url: URL,
    init: { method: string; headers: Headers; body: string },
  ): Promise<Response> => {
    const { method, headers } = init;
    requests.push(`${method} ${url.pathname}`);
    if (down) return json({ error: "down" }, 503);

    if (
      !url.pathname.startsWith("/mcp") &&
      !url.pathname.includes("oauth-protected-resource")
    ) {
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          ...(options.client === undefined
            ? { registration_endpoint: `${ISSUER}/register` }
            : {}),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: [
            options.client === undefined ? "none" : "client_secret_post",
          ],
        });
      }
      if (
        url.pathname === "/register" &&
        method === "POST" &&
        options.client === undefined
      ) {
        const metadata = JSON.parse(init.body);
        return json(
          { ...metadata, client_id: "client-1", client_id_issued_at: 1 },
          201,
        );
      }
      // The service's sign-in page, where the person has signed in at once: their browser is sent
      // back to the address the app registered, with the code and the state it was sent with.
      if (url.pathname === "/authorize" && method === "GET" && options.oauth) {
        const back = url.searchParams.get("redirect_uri");
        if (back === null) return json({ error: "invalid_request" }, 400);
        const to = new URL(back);
        to.searchParams.set("code", GOOD_CODE);
        to.searchParams.set("state", url.searchParams.get("state") ?? "");
        authorized.push(to.toString());
        return new Response(null, {
          status: 302,
          headers: { location: to.toString() },
        });
      }
      if (url.pathname === "/token" && method === "POST") {
        const form = new URLSearchParams(init.body);
        if (form.get("code") !== GOOD_CODE || !form.get("code_verifier")) {
          return json({ error: "invalid_grant" }, 400);
        }
        if (
          options.client !== undefined &&
          (form.get("client_id") !== options.client.id ||
            form.get("client_secret") !== options.client.secret)
        ) {
          return json({ error: "invalid_client" }, 401);
        }
        return json({
          access_token: ACCESS_TOKEN,
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "refresh-1",
        });
      }
      return json({ error: "not_found" }, 404);
    }

    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return options.oauth
        ? json({ resource: MCP_URL, authorization_servers: [ISSUER] })
        : json({ error: "not_found" }, 404);
    }
    if (url.pathname !== "/mcp") return json({ error: "not_found" }, 404);

    const authorization = headers.get("authorization");
    if (
      options.token !== undefined &&
      authorization !== `Bearer ${options.token}`
    ) {
      return json({ error: "unauthorized" }, 401);
    }
    if (options.oauth && authorization !== `Bearer ${ACCESS_TOKEN}`) {
      return json({ error: "unauthorized" }, 401, {
        "www-authenticate": `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"`,
      });
    }
    if (method === "DELETE") return new Response(null, { status: 200 });
    if (method !== "POST") return new Response(null, { status: 405 });

    const message = JSON.parse(init.body) as {
      id?: number | string;
      method: string;
      params?: {
        name?: string;
        arguments?: Record<string, number>;
        protocolVersion?: string;
        uri?: string;
      };
    };
    const result = (value: unknown) =>
      json({ jsonrpc: "2.0", id: message.id, result: value });
    switch (message.method) {
      case "initialize":
        return result({
          protocolVersion: message.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-mcp", version: "1.0.0" },
        });
      case "notifications/initialized":
        return new Response(null, { status: 202 });
      case "ping":
        return result({});
      case "tools/list":
        return result({
          tools: options.app ? [...TOOLS, ...APP_TOOLS] : TOOLS,
        });
      case "resources/read": {
        const uri = message.params?.uri ?? "";
        const text =
          uri === APP_URI
            ? APP_HTML
            : uri === BIG_APP_URI
              ? "x".repeat(600 * 1024)
              : undefined;
        if (!options.app || text === undefined)
          return json({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32002, message: "Resource not found" },
          });
        return result({
          contents: [{ uri, mimeType: "text/html;profile=mcp-app", text }],
        });
      }
      case "tools/call": {
        const { name, arguments: args = {} } = message.params ?? {};
        calls.push({ tool: name ?? "", args, authorization });
        if (name === "add")
          return result({
            content: [{ type: "text", text: String(args.a! + args.b!) }],
          });
        if (name === "whoami")
          return result({
            content: [
              {
                type: "text",
                text: `caller with ${authorization ?? "no credentials"}`,
              },
            ],
          });
        if (name === "chart" && options.app)
          return result({
            content: [{ type: "text", text: "A chart of 3 values" }],
            structuredContent: { points: 3 },
          });
        if (name === "always.fails")
          return result({
            isError: true,
            content: [{ type: "text", text: "It broke." }],
          });
        return json({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32602, message: "Unknown tool" },
        });
      }
      default:
        return json({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        });
    }
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      void answer(new URL(request.url ?? "/", ISSUER), {
        method: request.method ?? "GET",
        headers,
        body: Buffer.concat(chunks).toString("utf8"),
      })
        .catch((error: unknown) => json({ error: String(error) }, 500))
        .then(async (made) => {
          response.writeHead(made.status, Object.fromEntries(made.headers));
          response.end(Buffer.from(await made.arrayBuffer()));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ISSUER = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  MCP_URL = `${ISSUER}/mcp`;

  return {
    url: MCP_URL,
    /** What a person is sent back with once they have signed in at the service. */
    code: GOOD_CODE,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
    calls,
    requests,
    authorized,
    /** Make every request fail as if the service were down, or restore it. */
    setDown: (value: boolean) => void (down = value),
  };
}
