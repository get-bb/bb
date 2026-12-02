/**
 * Calls (docs/protocol/2-calls.md):
 *
 *   POST /api/w/<workspace>/<api-name>/<operation>   the router: seven checks, then hop 2
 *   GET  /api/w/<workspace>/catalog/<api-name>       an API's catalog
 *   GET  /.well-known/jwks.json                      the platform's public keys
 *
 * Nothing under /api trusts a cookie: a call carries a frame token. Every answer allows any
 * origin (frames have an opaque one) and is never cached.
 */
import { Effect } from "effect";
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http";
import { randomBytes } from "node:crypto";
import { type App, Apps } from "../apps.ts";
import { Backends } from "../backends.ts";
import { Db } from "../db.ts";
import {
  backendFailed,
  backendUnavailable,
  forbidden,
  invalidInput,
  type Refused,
  unauthenticated,
  unknownOperation,
  unknownWorkspace,
} from "../errors.ts";
import { Keys } from "../keys.ts";
import { type Member, Members } from "../members.ts";
import { validate } from "../schema.ts";
import { Settings } from "../settings.ts";
import { answer, header, isObject, readJson } from "./common.ts";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "600",
};

/** A caller token lives 60 seconds and is made for one call. */
const callerTokenSeconds = 60;

interface Caller {
  readonly member: Member;
  readonly app: App;
}

export const ApiRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const keys = yield* Keys;
    const members = yield* Members;
    const apps = yield* Apps;
    const backends = yield* Backends;
    const settings = yield* Settings;
    const db = yield* Db;

    /** Check 1: a frame token this platform signed, unexpired, whose session and member exist. */
    const caller = (request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header(request, "authorization") ?? "");
        const claims = match === null ? undefined : keys.verify(match[1]!);
        if (
          claims === undefined ||
          claims["aud"] !== "bb-platform" ||
          claims["iss"] !== settings.publicUrl ||
          typeof claims["sub"] !== "string" ||
          typeof claims["sid"] !== "string" ||
          typeof claims["app"] !== "string" ||
          claims["ws"] !== members.workspace().id
        ) {
          return yield* unauthenticated("The frame token is missing, expired or not from here.");
        }
        const session = db.get<{ userId: string; expiresAt: number | string }>(
          `select userId, expiresAt from session where id = ?`,
          claims["sid"],
        );
        const member = members.byId(claims["sub"]);
        if (
          session === undefined ||
          session.userId !== claims["sub"] ||
          new Date(session.expiresAt).getTime() <= Date.now() ||
          member === undefined
        ) {
          return yield* unauthenticated("The sign-in this token came from has ended.");
        }
        return { member, appId: claims["app"] };
      });

    /** Check 2: the workspace in the path is one this server reaches for this member. */
    const checkWorkspace = (workspace: string) =>
      workspace === members.workspace().id
        ? Effect.void
        : Effect.fail(unknownWorkspace("This server has no workspace by that id."));

    const call = (request: HttpServerRequest.HttpServerRequest, parts: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const [workspace, apiName, operation] = parts as [string, string, string];
        const { member, appId } = yield* caller(request);
        yield* checkWorkspace(workspace);
        // 3: an installed app serves the API, and it has the operation.
        const server = apps.serving(apiName);
        const op = server?.api?.operations[operation];
        if (
          server?.api === undefined ||
          op === undefined ||
          !Object.hasOwn(server.api.operations, operation)
        ) {
          return yield* unknownOperation(`No app here serves ${apiName}/${operation}.`);
        }
        // 4: the calling app may use it.
        const app = apps.byId(appId);
        if (app === undefined)
          return yield* forbidden("The app holding this token is not installed.");
        const serves = server.id === app.id;
        if (!serves && !app.uses.includes(apiName)) {
          return yield* forbidden(`${app.name} does not list ${apiName} among the APIs it uses.`);
        }
        if (op.visibility === "private" && !serves) {
          return yield* forbidden(`${apiName}/${operation} is private to ${server.name}.`);
        }
        // 5: the member has the operation's permission bundle.
        const bundle = server.api.permissions[op.permission]!;
        if (bundle.grantedTo === "owner" && member.role !== "owner") {
          return yield* forbidden(`You need "${bundle.title}" for this.`);
        }
        // 6: the body is JSON and fits the input schema.
        const input = yield* readJson(request);
        const problem = validate(op.input, input, server.api.$defs);
        if (problem !== undefined) return yield* invalidInput(problem);
        // 7: the backend is running.
        const port = backends.port(server.id);
        if (port === undefined) {
          return yield* backendUnavailable(`${server.name} is not running right now.`);
        }
        return yield* forward(
          port,
          server,
          op.errors,
          `${apiName}/${operation}`,
          operation,
          input,
          {
            member,
            app,
          },
        );
      });

    /** Hop 2: the call to the backend, with a caller token made for it. */
    const forward = (
      port: number,
      server: App,
      declared: ReadonlyArray<string>,
      fullName: string,
      operation: string,
      input: unknown,
      { member, app }: Caller,
    ): Effect.Effect<HttpServerResponse.HttpServerResponse, Refused> =>
      Effect.gen(function* () {
        const now = Math.floor(Date.now() / 1000);
        const token = keys.sign({
          iss: settings.publicUrl,
          aud: server.id,
          sub: member.id,
          name: member.name,
          email: member.email,
          role: member.role,
          ws: members.workspace().id,
          app: app.id,
          via: "browser",
          op: fullName,
          jti: randomBytes(12).toString("hex"),
          iat: now,
          exp: now + callerTokenSeconds,
        });
        const result = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await fetch(`http://127.0.0.1:${port}/bb/op/${operation}`, {
              method: "POST",
              headers: { "bb-caller": token, "content-type": "application/json" },
              body: JSON.stringify(input),
              signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
            });
            return { status: response.status, text: await response.text() };
          },
          catch: () => backendUnavailable(`${server.name} did not answer.`),
        });
        let body: unknown;
        try {
          body = JSON.parse(result.text);
        } catch {
          return yield* backendFailed(`${server.name} answered with something that is not JSON.`);
        }
        if (result.status === 200) return HttpServerResponse.jsonUnsafe(body);
        const error = isObject(body) && isObject(body["error"]) ? body["error"] : undefined;
        if (
          result.status === 422 &&
          error !== undefined &&
          typeof error["name"] === "string" &&
          declared.includes(error["name"])
        ) {
          const message = typeof error["message"] === "string" ? error["message"] : error["name"];
          return HttpServerResponse.jsonUnsafe(
            { error: { name: error["name"], message, from: "app" } },
            { status: 422 },
          );
        }
        return yield* backendFailed(`${server.name} could not do this.`);
      });

    const catalog = (
      request: HttpServerRequest.HttpServerRequest,
      workspace: string,
      name: string,
    ) =>
      Effect.gen(function* () {
        yield* caller(request);
        yield* checkWorkspace(workspace);
        const server = apps.serving(name);
        if (server?.api === undefined)
          return yield* unknownOperation(`No app here serves ${name}.`);
        return HttpServerResponse.jsonUnsafe(server.api.json);
      });

    yield* router.add("*", "/api/*", (request) => {
      if (request.method === "OPTIONS")
        return Effect.succeed(HttpServerResponse.empty({ status: 204, headers: cors }));
      // The path was checked to be in plain form (guard.ts); each segment is decoded once.
      const segments = request.url.split("?")[0]!.split("/").slice(1).map(decode);
      const handled =
        segments.length === 5 && segments[0] === "api" && segments[1] === "w"
          ? request.method === "POST" && segments[3] !== "catalog"
            ? call(request, segments.slice(2))
            : request.method === "GET" && segments[3] === "catalog"
              ? catalog(request, segments[2]!, segments[4]!)
              : Effect.fail(unknownOperation("There is no such call."))
          : Effect.fail(unknownOperation("There is no such call."));
      return Effect.map(answer(handled, cors), (response) =>
        HttpServerResponse.setHeaders(response, cors),
      );
    });

    yield* router.add("GET", "/.well-known/jwks.json", () =>
      Effect.succeed(HttpServerResponse.jsonUnsafe(keys.jwks)),
    );
  }),
);

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
};
