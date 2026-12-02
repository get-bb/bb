/**
 * Serving an API from a backend (docs/protocol/2-calls.md, hop 2):
 *
 *   serve(helloApi, {
 *     whoami: (input, caller) => ({ name: caller.name }),
 *   })
 *
 * listens on `PORT` (127.0.0.1), answers `GET /bb/health`, and for `POST /bb/op/<operation>`
 * verifies the caller token before the handler runs: signed by a key from `BB_JWKS_URL`, not
 * expired, `aud` equal to `BB_APP`, `op` equal to the operation asked for. Anything else is
 * answered `401` and the handler never runs.
 */
import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Api, ErrorOf, InputOf, OperationName, OutputOf } from "./api.ts";

export interface Caller {
  /** The member's id. */
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
  readonly workspace: string;
  /** The app whose frontend or backend made the call. */
  readonly app: string;
  readonly via: string;
}

/** Throw one to answer with an error the operation declares (`422`). */
export class AppError<N extends string = string> extends Error {
  override readonly name: N;
  constructor(name: N, message: string) {
    super(message);
    this.name = name;
  }
}

export type Handlers<A extends Api> = {
  [K in OperationName<A>]: (
    input: InputOf<A, K>,
    caller: Caller,
  ) => OutputOf<A, K> | Promise<OutputOf<A, K>>;
};
export type { ErrorOf };

export interface ServeOptions {
  readonly port?: number;
  readonly app?: string;
  readonly jwksUrl?: string;
}

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`${name} is not set; the platform sets it.`);
  return value;
};

export const serve = <A extends Api>(api: A, handlers: Handlers<A>, options: ServeOptions = {}) => {
  const app = options.app ?? env("BB_APP");
  const keys = jwks(options.jwksUrl ?? env("BB_JWKS_URL"));
  const port = options.port ?? Number(env("PORT"));

  const server: Server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://backend");
      if (request.method === "GET" && url.pathname === "/bb/health")
        return send(response, 200, { ok: true });
      const match = /^\/bb\/op\/([A-Za-z0-9.]+)$/.exec(url.pathname);
      const name = match?.[1];
      if (request.method !== "POST" || name === undefined || !Object.hasOwn(api.operations, name)) {
        return send(response, 404, error("NotFound", "There is no such operation."));
      }
      const header = request.headers["bb-caller"];
      const claims = typeof header === "string" ? await keys.verify(header) : undefined;
      if (claims === undefined || claims["aud"] !== app || claims["op"] !== `${api.name}/${name}`) {
        return send(
          response,
          401,
          error("Unauthenticated", "The caller token is missing or not for this call."),
        );
      }
      let input: unknown;
      try {
        input = JSON.parse(await readBody(request));
      } catch {
        return send(response, 400, error("InvalidInput", "The body must be JSON."));
      }
      const caller: Caller = {
        id: String(claims["sub"]),
        name: String(claims["name"]),
        email: String(claims["email"]),
        role: claims["role"] === "owner" ? "owner" : "member",
        workspace: String(claims["ws"]),
        app: String(claims["app"]),
        via: String(claims["via"]),
      };
      const handler = handlers[name as OperationName<A>] as (
        input: unknown,
        caller: Caller,
      ) => unknown;
      try {
        return send(response, 200, await handler(input, caller));
      } catch (failure) {
        const declared = api.operations[name]!.errors;
        if (failure instanceof AppError && declared.includes(failure.name)) {
          return send(response, 422, error(failure.name, failure.message));
        }
        throw failure;
      }
    } catch (failure) {
      console.error(failure);
      if (!response.headersSent) send(response, 500, error("Failed", "Something went wrong."));
    }
  });
  server.listen(port, "127.0.0.1");
  return server;
};

const error = (name: string, message: string) => ({ error: { name, message } });

const send = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body ?? null));
};

const readBody = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) request.destroy(new Error("The body is too large."));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

/**
 * The platform's public keys, fetched when a token names a key id not seen yet (at most once
 * every five seconds, so a stream of bad tokens cannot make it fetch without end).
 */
const jwks = (url: string) => {
  const keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let inFlight: Promise<void> | undefined;
  const load = async () => {
    try {
      const response = await fetch(url);
      const body = (await response.json()) as { keys?: Array<Record<string, unknown>> };
      for (const jwk of body.keys ?? []) {
        if (typeof jwk["kid"] !== "string" || jwk["kty"] !== "OKP" || jwk["crv"] !== "Ed25519")
          continue;
        keys.set(jwk["kid"], createPublicKey({ key: jwk as never, format: "jwk" }));
      }
    } catch {
      // The platform is not answering; the token is refused and a later one tries again.
    }
  };
  /** Calls that meet an unknown key id while a fetch is running wait for that same fetch. */
  const refresh = () => {
    if (inFlight !== undefined) return inFlight;
    if (Date.now() - fetchedAt < 5000) return Promise.resolve();
    fetchedAt = Date.now();
    inFlight = load().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
  return {
    verify: async (token: string): Promise<Record<string, unknown> | undefined> => {
      const parts = token.split(".");
      if (parts.length !== 3) return undefined;
      const [head, body, signature] = parts as [string, string, string];
      try {
        const header = JSON.parse(Buffer.from(head, "base64url").toString());
        if (header.alg !== "EdDSA" || typeof header.kid !== "string") return undefined;
        if (!keys.has(header.kid)) await refresh();
        const key = keys.get(header.kid);
        if (key === undefined) return undefined;
        if (
          !verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))
        ) {
          return undefined;
        }
        const claims = JSON.parse(Buffer.from(body, "base64url").toString());
        if (typeof claims?.exp !== "number" || claims.exp <= Date.now() / 1000) return undefined;
        return claims;
      } catch {
        return undefined;
      }
    },
  };
};
