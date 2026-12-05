/**
 * Sign-in for MCP clients outside the box (oauth.ts; docs/protocol/2-calls.md, "Signing in an
 * MCP client"). Every address in these documents is on the public address (`BB_BOX_URL`), never
 * the request's `Host`:
 *
 *   GET  /.well-known/oauth-protected-resource/mcp   the MCP server's metadata (RFC 9728); also
 *   GET  /.well-known/oauth-protected-resource       at the root, where a client looks second
 *   GET  /.well-known/oauth-authorization-server     this server's metadata (RFC 8414)
 *   POST /oauth/register     a client's metadata (JSON)   201 { client_id, ... } (RFC 7591)
 *   GET  /oauth/authorize    the authorization request    302 to the shell's page that asks the
 *                                                         person (`/approve/<id>`), or back to
 *                                                         the client with an error
 *   POST /oauth/token        a form                       { access_token, refresh_token, ... }
 *   POST /oauth/revoke       a form: token               200, the token's grant ended (RFC 7009)
 *
 * Any other `/.well-known/` address is `404`, not the shell's page. The endpoints a client calls
 * take any origin (a client may be a page elsewhere) and no cookie: nothing here acts as the
 * person whose browser it is. The person answers on the shell's page, with the shell's own
 * routes (`/shell/approvals/<id>`, http/shell.ts).
 *
 * A refusal is OAuth's: `{ error, error_description }` with the RFC's name and a sentence a
 * person can act on; too many requests from one address is `429` with `temporarily_unavailable`
 * and `Retry-After`.
 */
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { limits, mcpResource, OAuth, type OAuthError } from "../oauth.ts";
import { Settings } from "../settings.ts";
import { clientAddress, header, isObject, readBody, urlOf } from "./common.ts";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, mcp-protocol-version",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "600",
};

const noStore = { "cache-control": "no-store", pragma: "no-cache" };

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { ...cors, ...noStore, ...headers },
  });

const failure = (error: OAuthError) =>
  json(
    { error: error.error, error_description: error.description },
    error.status,
    error.status === 429
      ? {
          "retry-after": String(
            error.description.includes("an hour")
              ? limits.register.windowMs / 1000
              : limits.token.windowMs / 1000,
          ),
        }
      : {},
  );

/** A form body (`application/x-www-form-urlencoded`), as the token endpoints take. */
const readForm = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const type = header(request, "content-type") ?? "";
    if (!/^application\/x-www-form-urlencoded\b/i.test(type)) return undefined;
    const body = yield* Effect.result(readBody(request));
    if (body._tag === "Failure") return undefined;
    try {
      return new URLSearchParams(
        new TextDecoder("utf-8", { fatal: true }).decode(body.success),
      );
    } catch {
      return undefined;
    }
  });

const notForm = () =>
  json(
    {
      error: "invalid_request",
      error_description:
        "Send the parameters as a form (application/x-www-form-urlencoded), at most 64 KB.",
    },
    400,
  );

export const OAuthRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const oauth = yield* OAuth;
    const settings = yield* Settings;
    const issuer = settings.publicUrl;
    const address = (request: HttpServerRequest.HttpServerRequest) =>
      clientAddress(request, settings.trustProxy);

    const resourceMetadata = {
      resource: mcpResource(settings),
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource_name: "bb box",
    };
    const serverMetadata = {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
    const document = (body: unknown) => () =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(body, {
          headers: { ...cors, "cache-control": "public, max-age=300" },
        }),
      );
    const preflight = () =>
      Effect.succeed(HttpServerResponse.empty({ status: 204, headers: cors }));

    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ] as const) {
      yield* router.add("GET", path, document(resourceMetadata));
      yield* router.add("OPTIONS", path, preflight);
    }
    yield* router.add(
      "GET",
      "/.well-known/oauth-authorization-server",
      document(serverMetadata),
    );
    yield* router.add(
      "OPTIONS",
      "/.well-known/oauth-authorization-server",
      preflight,
    );
    // Anything else there is no document of this server's: not the shell's page, which a client
    // probing for OpenID Connect's would take for one.
    yield* router.add("*", "/.well-known/*", () =>
      Effect.succeed(
        json(
          {
            error: "not_found",
            error_description: `There is no such document here: this server's is ${issuer}/.well-known/oauth-authorization-server.`,
          },
          404,
        ),
      ),
    );

    yield* router.add("POST", "/oauth/register", (request) =>
      Effect.gen(function* () {
        const body = yield* Effect.result(readBody(request));
        let metadata: unknown;
        try {
          metadata =
            body._tag === "Failure"
              ? undefined
              : JSON.parse(new TextDecoder().decode(body.success));
        } catch {
          metadata = undefined;
        }
        const made = yield* Effect.result(
          oauth.register(
            isObject(metadata) ? metadata : undefined,
            address(request),
          ),
        );
        return made._tag === "Failure"
          ? failure(made.failure)
          : json(made.success, 201);
      }),
    );

    yield* router.add("GET", "/oauth/authorize", (request) =>
      Effect.gen(function* () {
        const to = yield* Effect.result(
          oauth.authorize(urlOf(request).searchParams, address(request)),
        );
        // Only too many requests from one address fails: everything else is a page or a way back.
        return to._tag === "Failure"
          ? failure(to.failure)
          : HttpServerResponse.redirect(to.success, {
              status: 302,
              headers: { ...noStore, "referrer-policy": "no-referrer" },
            });
      }),
    );

    yield* router.add("POST", "/oauth/token", (request) =>
      Effect.gen(function* () {
        const form = yield* readForm(request);
        if (form === undefined) return notForm();
        const tokens = yield* Effect.result(
          oauth.token(form, address(request), header(request, "authorization")),
        );
        return tokens._tag === "Failure"
          ? failure(tokens.failure)
          : json(tokens.success);
      }),
    );

    yield* router.add("POST", "/oauth/revoke", (request) =>
      Effect.gen(function* () {
        const form = yield* readForm(request);
        if (form === undefined) return notForm();
        const done = yield* Effect.result(oauth.revoke(form, address(request)));
        return done._tag === "Failure" ? failure(done.failure) : json({});
      }),
    );

    for (const path of [
      "/oauth/register",
      "/oauth/token",
      "/oauth/revoke",
    ] as const)
      yield* router.add("OPTIONS", path, preflight);
  }),
);
