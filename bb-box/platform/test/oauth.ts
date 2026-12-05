/**
 * Helpers for the tests of sign-in for MCP clients (src/oauth.ts): what a client does over HTTP
 * (register, send the browser to authorize, turn the code in, refresh), what the person's page
 * does (read the question, answer it, with the shell's cookie and origin), and a stand-in that
 * publishes clients' documents (fixtures/oauth.ts fetches them from it).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Person, Running } from "./platform.ts";

export const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
};

/** A request as a client sends it: no cookie, no origin unless given. */
export const send = async (
  url: string,
  init: {
    method?: string;
    json?: unknown;
    form?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
) => {
  const response = await fetch(url, {
    method: init.method ?? ((init.json ?? init.form) ? "POST" : "GET"),
    redirect: "manual",
    headers: {
      ...(init.json === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...(init.form === undefined
        ? {}
        : { "content-type": "application/x-www-form-urlencoded" }),
      ...init.headers,
    },
    ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    ...(init.form === undefined
      ? {}
      : { body: new URLSearchParams(init.form).toString() }),
  });
  const text = await response.text();
  let body: any = {};
  try {
    body = text === "" ? {} : JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: response.status, body, response };
};

/** Registers a client (RFC 7591) and answers its id. */
export const register = async (
  platform: Running,
  redirectUris: string[] = ["http://127.0.0.1/callback"],
  name = "Test client",
  headers: Record<string, string> = {},
) => {
  const made = await send(`${platform.url}/oauth/register`, {
    json: {
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    headers,
  });
  if (made.status !== 201) throw new Error(JSON.stringify(made.body));
  return made.body.client_id as string;
};

export interface Asked {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly verifier: string;
  readonly state: string;
}

/** The authorization request's address, as a client sends the browser to it. */
export const authorizeUrl = (
  platform: Running,
  clientId: string,
  redirectUri: string,
  more: Record<string, string | undefined> = {},
) => {
  const { verifier, challenge } = pkce();
  const state = randomBytes(8).toString("hex");
  const query = new URLSearchParams();
  const params: Record<string, string | undefined> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    resource: `${platform.url}/mcp`,
    ...more,
  };
  for (const [name, value] of Object.entries(params))
    if (value !== undefined) query.set(name, value);
  return {
    url: `${platform.url}/oauth/authorize?${query}`,
    asked: { clientId, redirectUri, verifier, state },
  };
};

/** Where the authorization endpoint sends the browser. */
export const authorize = async (url: string) => {
  const answer = await send(url);
  if (answer.status !== 302) throw new Error(`${answer.status} ${answer.body}`);
  return answer.response.headers.get("location")!;
};

/** The question's id, from the page's address. */
export const askId = (location: string) => {
  const match = /\/approve\/([A-Za-z0-9_-]{43})$/.exec(location);
  if (match === null) throw new Error(`Not the page that asks: ${location}`);
  return match[1]!;
};

/** The person answers on the page: where the page sends the browser back to the client. */
export const answer = async (
  person: Person,
  location: string,
  approve = true,
) => {
  const answered = await person.call(
    "POST",
    `/shell/approvals/${askId(location)}`,
    { approve },
  );
  if (answered.status !== 200) throw new Error(JSON.stringify(answered.body));
  return answered.body.url as string;
};

/** Turns a code in. */
export const exchange = (
  platform: Running,
  asked: Asked,
  code: string,
  more: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  send(`${platform.url}/oauth/token`, {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: asked.redirectUri,
      client_id: asked.clientId,
      code_verifier: asked.verifier,
      resource: `${platform.url}/mcp`,
      ...more,
    },
    headers,
  });

export const refresh = (
  platform: Running,
  clientId: string,
  refreshToken: string,
  headers: Record<string, string> = {},
) =>
  send(`${platform.url}/oauth/token`, {
    form: {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      resource: `${platform.url}/mcp`,
    },
    headers,
  });

export interface Tokens {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly token_type: string;
  readonly expires_in: number;
}

/** A client connected the whole way, as `person` approved it: its id and tokens. */
export const connect = async (
  platform: Running,
  person: Person,
  options: { clientId?: string; redirectUri?: string } = {},
) => {
  const redirectUri = options.redirectUri ?? "http://127.0.0.1:43123/callback";
  const clientId =
    options.clientId ??
    (await register(platform, ["http://127.0.0.1/callback"]));
  const { url, asked } = authorizeUrl(platform, clientId, redirectUri);
  const back = new URL(await answer(person, await authorize(url)));
  const code = back.searchParams.get("code");
  if (code === null) throw new Error(back.href);
  const made = await exchange(platform, asked, code);
  if (made.status !== 200) throw new Error(JSON.stringify(made.body));
  return { clientId, asked, tokens: made.body as Tokens };
};

/** One JSON-RPC request to `/mcp`, with this token. */
export const mcp = async (
  platform: Running,
  token: string | undefined,
  method: string,
  params: Record<string, unknown> = {},
) =>
  send(`${platform.url}/mcp`, {
    json: { jsonrpc: "2.0", id: 1, method, params },
    headers: {
      accept: "application/json, text/event-stream",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
  });

/** A stand-in that publishes clients' documents at `/<host><path>`, as fixtures/oauth.ts asks. */
export const standInDocuments = async () => {
  const documents = new Map<
    string,
    { status?: number; body: string; headers?: Record<string, string> }
  >();
  let fetches = 0;
  const server = createServer((request, response) => {
    fetches++;
    const found = documents.get(request.url ?? "");
    if (found === undefined) {
      response.writeHead(404).end();
      return;
    }
    response
      .writeHead(found.status ?? 200, {
        "content-type": "application/json",
        ...found.headers,
      })
      .end(found.body);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    /** Publishes `body` (JSON unless a string) at the https address `id`. */
    publish: (
      id: string,
      body: unknown,
      more: { status?: number; headers?: Record<string, string> } = {},
    ) => {
      const url = new URL(id);
      documents.set(`/${url.host}${url.pathname}${url.search}`, {
        body: typeof body === "string" ? body : JSON.stringify(body),
        ...more,
      });
    },
    fetches: () => fetches,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
