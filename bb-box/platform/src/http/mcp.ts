/**
 * The box's own MCP server (docs/protocol/2-calls.md, "Over MCP"):
 *
 *   POST /mcp    MCP's Streamable HTTP transport, stateless: one JSON-RPC message a request,
 *                answered as `application/json`; no session and no stream
 *
 * It takes a token that acts as a person, as the HTTP API does, and only that: the workspace,
 * the member and the app whose `uses` is its reach are the token's. An MCP client outside the box
 * signs in by OAuth (oauth.ts, http/oauth.ts): a request with no token, or one that is not taken,
 * is `401` with `WWW-Authenticate` naming where to find how (RFC 9728), and the access token it
 * is given is taken here and nowhere else. Its three tools (mcp.ts) are
 * made from the same functions as `GET /api/w/<ws>/apis`, the catalog route and a call
 * (discovery.ts, calls.ts), so they reach exactly what the token reaches over HTTP.
 *
 * Written here rather than with the official SDK's server: what a stateless server answers is
 * five methods of JSON-RPC, and the SDK's server would bring a web framework and a schema
 * library into a platform with four dependencies, around code that is Effect.
 */
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { Apps, type Catalog, maxInputCap } from "../apps.ts";
import { Backends } from "../backends.ts";
import { Calls } from "../calls.ts";
import { bearer, Callers, reachOf, type TokenCaller } from "../callers.ts";
import { Refused, unauthenticated, unknownOperation } from "../errors.ts";
import {
  answered,
  callTool,
  describeApi,
  describeTool,
  instructions,
  listApis,
  listTool,
  refusedAnswer,
  tools,
} from "../mcp.ts";
import { Members } from "../members.ts";
import { accessPrefix, challenge, refreshPrefix } from "../oauth.ts";
import { validate } from "../schema.ts";
import { Settings } from "../settings.ts";
import { header, isObject, readJsonBytes, refusal, sizeOf } from "./common.ts";

/** The versions of MCP this server speaks, newest first. */
/**
 * The input a call of `call_operation` gave. A model sometimes writes the JSON out as a string
 * (`"{\"text\": \"hi\"}"`) where an object was meant. When the operation does not take that
 * string as it is, and it is JSON of an object or a list, the value inside is what was meant;
 * anything else goes on as given, and is refused as HTTP would refuse it.
 */
const inputGiven = (
  given: unknown,
  api: Catalog | undefined,
  operation: string,
): unknown => {
  if (given === undefined) return {};
  if (typeof given !== "string") return given;
  const schema = api?.operations[operation]?.input;
  if (
    schema === undefined ||
    validate(schema, given, api?.$defs ?? {}) === undefined
  )
    return given;
  try {
    const inside: unknown = JSON.parse(given);
    return typeof inside === "object" && inside !== null ? inside : given;
  } catch {
    return given;
  }
};

export const protocolVersions = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

/** How large a message may be: the largest input an operation may take, and room around it. */
const maxMessageBytes = maxInputCap + 64 * 1024;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, mcp-protocol-version",
  "access-control-allow-methods": "POST, OPTIONS",
  // A client in a browser reads where to sign in from the refusal.
  "access-control-expose-headers": "www-authenticate",
  "access-control-max-age": "600",
  "cache-control": "no-store",
};

/** A JSON-RPC answer, with the status a protocol error is sent with. */
const rpc = (body: Record<string, unknown>, status = 200) =>
  HttpServerResponse.jsonUnsafe(
    { jsonrpc: "2.0", ...body },
    { status, headers: cors },
  );

const rpcError = (id: unknown, code: number, message: string, status = 200) =>
  rpc({ id, error: { code, message } }, status);

/** JSON-RPC's codes. */
const parseError = -32700;
const invalidRequest = -32600;
const methodNotFound = -32601;
const invalidParams = -32602;

export const McpRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const apps = yield* Apps;
    const backends = yield* Backends;
    const callers = yield* Callers;
    const calls = yield* Calls;
    const members = yield* Members;
    const settings = yield* Settings;

    /**
     * Refused before any message is read: `401` with `WWW-Authenticate: Bearer` and where to
     * find how to sign in (RFC 9728); for a token that was sent, why it was not taken.
     */
    const unauthorized = (error: Refused, tokenSent: boolean) =>
      HttpServerResponse.setHeaders(refusal(error), {
        ...cors,
        "www-authenticate": challenge(
          settings,
          tokenSent ? error.message : undefined,
        ),
      });

    /** Check 1, for a token that acts as a person and nothing else. */
    const callerFor = (
      request: HttpServerRequest.HttpServerRequest,
    ): TokenCaller | Refused => {
      const token = bearer(header(request, "authorization"));
      if (token?.startsWith(accessPrefix)) return callers.fromGrant(token);
      if (token?.startsWith(refreshPrefix)) {
        return unauthenticated(
          "This is a refresh token: turn it in at the token endpoint for an access token, and send that.",
        );
      }
      if (token !== undefined && backends.appForToken(token) !== undefined) {
        return unauthenticated(
          "A backend's own token is not taken here: send a token that acts as a person, which the backend asks for (POST /bb/token).",
        );
      }
      const caller = callers.fromToken(token);
      if (caller instanceof Refused) return caller;
      if (caller.via === "browser") {
        return unauthenticated(
          "A frame's token is not taken here: send a token that acts as a person, which an app's backend asks for (POST /bb/token), or one made in Settings, Tokens.",
        );
      }
      return caller;
    };

    /** A tool's answer, for a caller checked at the start of this request. */
    const callTools = (
      caller: TokenCaller,
      origin: string,
      name: string,
      args: Record<string, unknown>,
    ): Effect.Effect<unknown> => {
      const workspace = members.workspace().id;
      const text = (key: string) =>
        typeof args[key] === "string" ? (args[key] as string) : undefined;
      const refused = (error: Refused) =>
        refusedAnswer({
          name: error.name,
          message: error.message,
          from: "platform",
          details: error.details,
        });
      if (name === listTool) {
        const app = reachOf(caller.appId, apps.byId);
        if (app === undefined) {
          return Effect.succeed(
            refused(
              new Refused({
                status: 403,
                name: "Forbidden",
                message: "The app holding this token is not installed.",
              }),
            ),
          );
        }
        return Effect.succeed(
          answered(listApis(callers, caller, app, apps.all, workspace, origin)),
        );
      }
      if (name === describeTool) {
        const api = text("api");
        const operation = text("operation");
        if (
          api === undefined ||
          (args["operation"] !== undefined && operation === undefined)
        ) {
          return Effect.succeed(
            refused(
              new Refused({
                status: 400,
                name: "InvalidInput",
                message: `${describeTool} takes api, the API's name, and operation if you want just one: both strings.`,
              }),
            ),
          );
        }
        const server = apps.serving(api);
        if (server?.api === undefined) {
          return Effect.succeed(
            refused(unknownOperation(`No app here serves ${api}.`)),
          );
        }
        const described = describeApi(
          callers,
          caller,
          server,
          operation,
          workspace,
          origin,
        );
        return Effect.succeed(
          described instanceof Refused
            ? refused(described)
            : answered(described),
        );
      }
      // call_operation
      const api = text("api");
      const operation = text("operation");
      if (api === undefined || operation === undefined) {
        return Effect.succeed(
          refused(
            new Refused({
              status: 400,
              name: "InvalidInput",
              message: `${callTool} takes api and operation, both strings, and input.`,
            }),
          ),
        );
      }
      const input = inputGiven(
        args["input"],
        apps.serving(api)?.api,
        operation,
      );
      return calls
        .call(caller, api, operation, (limit) => {
          // The input as JSON again: the bytes the backend is sent, and checked as HTTP's are.
          const bytes = new TextEncoder().encode(JSON.stringify(input));
          return bytes.length > limit
            ? Effect.fail(
                new Refused({
                  status: 400,
                  name: "InvalidInput",
                  message: `The input is larger than ${sizeOf(limit)}.`,
                }),
              )
            : Effect.succeed({
                value: input,
                bytes: new Uint8Array(bytes),
              });
        })
        .pipe(
          Effect.map(({ status, body }) =>
            status === 200
              ? answered(body)
              : refusedAnswer(
                  (body as { error: { name: string; message: string } })
                    .error as {
                    name: string;
                    message: string;
                    from: "app";
                  },
                ),
          ),
          Effect.catchTag("Refused", (error) => Effect.succeed(refused(error))),
        );
    };

    const handle = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (request.method === "OPTIONS") {
          return HttpServerResponse.empty({ status: 204, headers: cors });
        }
        if (request.method !== "POST") {
          // No stream to open (GET) and no session to end (DELETE): this server keeps none.
          return HttpServerResponse.setHeaders(
            refusal(
              new Refused({
                status: 405,
                name: "MethodNotAllowed",
                message:
                  "The MCP server takes POST only: it keeps no session and opens no stream.",
              }),
            ),
            { ...cors, allow: "POST" },
          );
        }
        const caller = callerFor(request);
        if (caller instanceof Refused) {
          return unauthorized(
            caller,
            header(request, "authorization") !== undefined,
          );
        }
        const read = yield* Effect.result(
          readJsonBytes(request, maxMessageBytes),
        );
        if (read._tag === "Failure") {
          return rpcError(null, parseError, read.failure.message, 400);
        }
        const message = read.success.value;
        if (Array.isArray(message)) {
          return rpcError(
            null,
            invalidRequest,
            "Send one message a request: a batch is not taken.",
            400,
          );
        }
        if (!isObject(message) || message["jsonrpc"] !== "2.0") {
          return rpcError(
            null,
            invalidRequest,
            "This is not a JSON-RPC 2.0 message.",
            400,
          );
        }
        // A notification, or an answer to a request this server never sends: nothing to say.
        if (
          typeof message["method"] !== "string" ||
          !Object.hasOwn(message, "id")
        ) {
          return HttpServerResponse.empty({ status: 202, headers: cors });
        }
        const id = message["id"];
        if (typeof id !== "string" && typeof id !== "number") {
          return rpcError(
            null,
            invalidRequest,
            "A request's id is a string or a number.",
            400,
          );
        }
        const method = message["method"];
        const params = isObject(message["params"]) ? message["params"] : {};
        const asked = header(request, "mcp-protocol-version");
        if (
          method !== "initialize" &&
          asked !== undefined &&
          !protocolVersions.includes(asked)
        ) {
          return rpcError(
            id,
            invalidRequest,
            `This server speaks MCP ${protocolVersions.join(", ")}, not ${asked}.`,
            400,
          );
        }
        if (method === "initialize") {
          const wanted = params["protocolVersion"];
          return rpc({
            id,
            result: {
              protocolVersion:
                typeof wanted === "string" && protocolVersions.includes(wanted)
                  ? wanted
                  : protocolVersions[0],
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: "bb-box", title: "bb box", version: "1" },
              instructions,
            },
          });
        }
        if (method === "ping") return rpc({ id, result: {} });
        if (method === "tools/list") return rpc({ id, result: { tools } });
        if (method === "tools/call") {
          const name = params["name"];
          const args = params["arguments"] ?? {};
          if (
            typeof name !== "string" ||
            !tools.some((tool) => tool.name === name)
          ) {
            return rpcError(
              id,
              invalidParams,
              `There is no tool ${String(name)}: the tools are ${tools.map((tool) => tool.name).join(", ")}.`,
            );
          }
          if (!isObject(args)) {
            return rpcError(
              id,
              invalidParams,
              "A tool's arguments are an object.",
            );
          }
          return rpc({
            id,
            // Addresses on the box's public address, as the guide gives them: a client that
            // came by loopback (a backend's) hands them to commands that may run elsewhere.
            result: yield* callTools(caller, settings.publicUrl, name, args),
          });
        }
        return rpcError(
          id,
          methodNotFound,
          `This server does not answer ${method}: it has tools only.`,
        );
      });

    yield* router.add("*", "/mcp", handle);
  }),
);
