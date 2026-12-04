/**
 * Calls (docs/protocol/2-calls.md):
 *
 *   POST /api/w/<workspace>/<api-name>/<operation>   the router: seven checks, then hop 2 (or,
 *                                                    for `app.bb.box`, the platform's own,
 *                                                    box/box.ts)
 *   GET  /api/w/<workspace>/catalog/<api-name>       an API's catalog, as the caller may read it
 *   GET  /api/w/<workspace>/apis                     the APIs the caller may use (discovery.ts)
 *   GET  /api/w/<workspace>/members                  the members, for a frame
 *   GET  /.well-known/jwks.json                      the platform's public keys
 *
 * Nothing under /api trusts a cookie: a call carries a frame token. Every answer allows any
 * origin (frames have an opaque one) and is never cached.
 */
import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { type App, Apps } from "../apps.ts";
import { Backends } from "../backends.ts";
import { boxAppId } from "../box/api.ts";
import { Box } from "../box/box.ts";
import { bearer, type Caller, callerOf, Callers } from "../callers.ts";
import { apisFor, catalogFor } from "../discovery.ts";
import {
  backendFailed,
  backendUnavailable,
  forbidden,
  invalidInput,
  platformStopping,
  Refused,
  tooManyCalls,
  unauthenticated,
  unknownMember,
  unknownOperation,
} from "../errors.ts";
import { Keys } from "../keys.ts";
import { Members } from "../members.ts";
import { Hub } from "../live/hub.ts";
import { validate } from "../schema.ts";
import { Settings } from "../settings.ts";
import {
  answer,
  header,
  isObject,
  maxCallBytes,
  readJson,
  readJsonBytes,
} from "./common.ts";

/** How many calls one start of a backend may have in flight (docs/protocol/2-calls.md). */
export const maxCallsInFlight = 2000;
/** How long a backend has to say whether a member may subscribe to a key. */
export const askMs = 5000;
/** How much of a backend's answer to that is read: enough for a refusal's message. */
const refusalBytes = 16 * 1024;

/**
 * The start of a response's body, at most `limit` bytes kept; the rest is not read. Reading
 * stops when the response's own signal does (the ask's time is up): what came is what there is.
 */
const readSome = async (response: Response, limit: number) => {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, limit - size));
      size += Math.min(value.length, limit - size);
    }
  } catch {
    // Stopped: what came is what there is.
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods":
    "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
  "access-control-max-age": "600",
  "cache-control": "no-store",
};

const unknownConnection = () =>
  new Refused({
    status: 404,
    name: "UnknownConnection",
    message: "There is no such event connection for this frame.",
  });

const check = <A>(result: A | Refused): Effect.Effect<A, Refused> =>
  result instanceof Refused ? Effect.fail(result) : Effect.succeed(result);

export const ApiRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const keys = yield* Keys;
    const apps = yield* Apps;
    const backends = yield* Backends;
    const callers = yield* Callers;
    const hub = yield* Hub;
    const settings = yield* Settings;
    const members = yield* Members;
    const box = yield* Box;

    /** Calls in flight from each start of a backend, by its token. */
    const callsInFlight = new Map<string, number>();

    const callerFor = (
      request: HttpServerRequest.HttpServerRequest,
      asItself = false,
    ) =>
      callerOf(callers, backends.appForToken, settings.port, {
        asItself,
        authorization: header(request, "authorization"),
        host: header(request, "host"),
        forwarded:
          header(request, "x-forwarded-for") !== undefined ||
          header(request, "forwarded") !== undefined,
        // Present is present, empty included: an empty BB-Member is refused, never read as a
        // call by the app itself.
        member:
          typeof request.headers["bb-member"] === "string"
            ? request.headers["bb-member"]
            : undefined,
      });

    /** The refusal for a caller that may no longer go on (`callers.stillAllowed`). */
    const ended = (caller: Caller) =>
      caller.via === "browser"
        ? unauthenticated("The sign-in this token came from has ended.")
        : caller.via === "agent"
          ? unauthenticated(
              "This token has ended: it was revoked, its hour is up, or the app or the member it was for is gone.",
            )
          : caller.running()
            ? unknownMember(
                `${caller.member?.name ?? "The member"} is no longer in this workspace.`,
              )
            : unauthenticated("This start of the calling backend has ended.");

    const call = (
      request: HttpServerRequest.HttpServerRequest,
      parts: ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        const [workspace, apiName, operation] = parts as [
          string,
          string,
          string,
        ];
        const caller = yield* check(callerFor(request));
        yield* check(callers.workspace(workspace));
        // 3: an installed app serves the API, and it has the operation.
        const server = apps.serving(apiName);
        const op = server?.api?.operations[operation];
        if (
          server?.api === undefined ||
          op === undefined ||
          !Object.hasOwn(server.api.operations, operation)
        ) {
          return yield* unknownOperation(
            `No app here serves ${apiName}/${operation}.`,
          );
        }
        // 4 and 5: the calling app may use it, and the member has its permission.
        yield* check(
          callers.mayUse(caller, server, op, `${apiName}/${operation}`),
        );
        // 6: the body is JSON, no larger than the operation allows, and fits the input schema.
        const { value: input, bytes } = yield* readJsonBytes(
          request,
          op.maxInputBytes ?? maxCallBytes,
        );
        const problem = validate(op.input, input, server.api.$defs);
        if (problem !== undefined) return yield* invalidInput(problem);
        // Access again, now that the body has arrived: a slow body must not outlive a removal.
        if (!callers.stillAllowed(caller)) return yield* ended(caller);
        // The platform's own API: answered here, in process (box/box.ts).
        if (server.id === boxAppId) {
          return HttpServerResponse.jsonUnsafe(
            yield* box.call(
              operation,
              input as Record<string, unknown>,
              caller,
            ),
          );
        }
        // 7: the backend is running.
        const port = backends.port(server.id);
        if (port === undefined) {
          return yield* backendUnavailable(
            `${server.name} is not running right now.`,
          );
        }
        // The bytes that were checked, as they came: written again, they could be larger.
        const sent = forward(port, server, op.errors, operation, bytes, {
          token: callers.callerToken(server, caller, `${apiName}/${operation}`),
        });
        if (caller.via === "browser") return yield* sent;
        // A start of a backend may have so many calls in flight and no more: what bounds a loop
        // of calls between backends (A calls B calls A), far above anything real. A token's
        // calls are counted per token, with the same bound.
        const counted =
          caller.via === "app" ? caller.appToken : caller.sessionId;
        const inFlight = callsInFlight.get(counted) ?? 0;
        if (inFlight >= maxCallsInFlight) {
          return yield* tooManyCalls(
            caller.via === "app"
              ? `This start of the backend already has ${maxCallsInFlight} calls in flight; a loop of calls between backends, perhaps.`
              : `This token already has ${maxCallsInFlight} calls in flight.`,
          );
        }
        callsInFlight.set(counted, inFlight + 1);
        return yield* Effect.ensuring(
          sent,
          Effect.sync(() => {
            const left = (callsInFlight.get(counted) ?? 1) - 1;
            if (left === 0) callsInFlight.delete(counted);
            else callsInFlight.set(counted, left);
          }),
        );
      });

    /** Hop 2: the call to the backend, with a caller token made for it. */
    const forward = (
      port: number,
      server: App,
      declared: ReadonlyArray<string>,
      operation: string,
      input: Uint8Array<ArrayBuffer>,
      { token }: { token: string },
    ): Effect.Effect<HttpServerResponse.HttpServerResponse, Refused> =>
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await fetch(
              `http://127.0.0.1:${port}/bb/op/${operation}`,
              {
                method: "POST",
                headers: {
                  "bb-caller": token,
                  "content-type": "application/json",
                },
                body: input,
                signal: AbortSignal.any([
                  signal,
                  backends.stopping,
                  AbortSignal.timeout(60_000),
                ]),
                // A redirect is not followed (it would carry BB-Caller elsewhere); it is a failure.
                redirect: "manual",
              },
            );
            return { status: response.status, text: await response.text() };
          },
          catch: () =>
            backends.stopping.aborted
              ? platformStopping()
              : backendUnavailable(`${server.name} did not answer.`),
        });
        let body: unknown;
        try {
          body = JSON.parse(result.text);
        } catch {
          return yield* backendFailed(
            `${server.name} answered with something that is not JSON.`,
          );
        }
        if (result.status === 200) return HttpServerResponse.jsonUnsafe(body);
        const error =
          isObject(body) && isObject(body["error"]) ? body["error"] : undefined;
        if (
          result.status === 422 &&
          error !== undefined &&
          typeof error["name"] === "string" &&
          declared.includes(error["name"])
        ) {
          const message =
            typeof error["message"] === "string"
              ? error["message"]
              : error["name"];
          return HttpServerResponse.jsonUnsafe(
            { error: { name: error["name"], message, from: "app" } },
            { status: 422 },
          );
        }
        return yield* backendFailed(`${server.name} could not do this.`);
      });

    /**
     * Asks the serving backend whether the caller may subscribe to `key` of a topic whose keys
     * are asked about: `200` admits, `403` refuses, anything else (or nothing in time) fails.
     */
    const askBackend = (
      server: App,
      caller: Caller,
      apiName: string,
      topicName: string,
      key: string,
      cancelled: AbortSignal,
    ): Effect.Effect<void, Refused> =>
      Effect.gen(function* () {
        const port = backends.port(server.id);
        if (port === undefined) {
          return yield* backendUnavailable(
            `${server.name} is not running right now.`,
          );
        }
        const token = callers.callerToken(
          server,
          caller,
          `subscribe:${apiName}/${topicName}`,
        );
        const result = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await fetch(
              `http://127.0.0.1:${port}/bb/subscribe/${topicName}`,
              {
                method: "POST",
                headers: {
                  "bb-caller": token,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ key }),
                signal: AbortSignal.any([
                  signal,
                  cancelled,
                  backends.stopping,
                  AbortSignal.timeout(askMs),
                ]),
                redirect: "manual",
              },
            );
            // Only a refusal's message is read, and only so much of it; any other body is not.
            if (response.status !== 403) {
              void response.body?.cancel().catch(() => undefined);
              return { status: response.status, text: "" };
            }
            return {
              status: response.status,
              text: await readSome(response, refusalBytes),
            };
          },
          catch: () =>
            backendUnavailable(
              `${server.name} did not say in time whether you may.`,
            ),
        });
        if (result.status === 200) return;
        if (result.status === 403) {
          let message = "You may not follow this.";
          try {
            const body = JSON.parse(result.text);
            const said =
              isObject(body) && isObject(body["error"])
                ? body["error"]["message"]
                : "";
            if (typeof said === "string" && said !== "")
              message = said.slice(0, 500);
          } catch {
            // No message of its own: the platform's.
          }
          return yield* forbidden(message);
        }
        return yield* backendFailed(
          `${server.name} could not say whether you may.`,
        );
      });

    const catalog = (
      request: HttpServerRequest.HttpServerRequest,
      workspace: string,
      name: string,
    ) =>
      Effect.gen(function* () {
        const caller = yield* check(callerFor(request));
        yield* check(callers.workspace(workspace));
        const server = apps.serving(name);
        if (server?.api === undefined)
          return yield* unknownOperation(`No app here serves ${name}.`);
        return HttpServerResponse.jsonUnsafe(
          catalogFor(caller, server, server.api),
        );
      });

    /** What the caller may use (docs/protocol/2-calls.md, "What a caller may use"). */
    const apiList = (
      request: HttpServerRequest.HttpServerRequest,
      workspace: string,
    ) =>
      Effect.gen(function* () {
        const caller = yield* check(callerFor(request));
        yield* check(callers.workspace(workspace));
        const app = caller.via === "app" ? caller.app : apps.byId(caller.appId);
        if (app === undefined)
          return yield* forbidden(
            "The app holding this token is not installed.",
          );
        return HttpServerResponse.jsonUnsafe(
          apisFor(callers, caller, app, apps.all, workspace),
        );
      });

    /**
     * The workspace's members, for a frame (docs/protocol/4-frames.md, "The members"): id, name,
     * email and role, in the order they joined. A backend has `GET /bb/members`.
     */
    const memberList = (
      request: HttpServerRequest.HttpServerRequest,
      workspace: string,
    ) =>
      Effect.gen(function* () {
        yield* check(
          callers.fromToken(bearer(header(request, "authorization"))),
        );
        yield* check(callers.workspace(workspace));
        return HttpServerResponse.jsonUnsafe({
          members: members
            .list()
            .map(({ id, name, email, role }) => ({ id, name, email, role })),
        });
      });

    /**
     * `subscribe` and `unsubscribe` (docs/protocol/3-live.md): checked like an operation, with
     * the topic's visibility and permission, on a connection this frame opened.
     */
    const subscription = (
      request: HttpServerRequest.HttpServerRequest,
      workspace: string,
      action: "subscribe" | "unsubscribe",
    ) =>
      Effect.gen(function* () {
        // A backend follows topics as itself: `BB-Member` is refused by its presence.
        const caller = yield* check(callerFor(request, true));
        yield* check(callers.workspace(workspace));
        const body = yield* readJson(request);
        const input = isObject(body) ? body : {};
        if (!callers.stillAllowed(caller)) return yield* ended(caller);
        const connection =
          typeof input["connection"] === "string"
            ? hub.connection(input["connection"])
            : undefined;
        if (
          connection === undefined ||
          connection.appId !== caller.appId ||
          (caller.via === "app"
            ? connection.appToken !== caller.appToken
            : connection.memberId !== caller.member.id ||
              connection.sessionId !== caller.sessionId)
        ) {
          return yield* unknownConnection();
        }
        // 3: the topic is declared by the API, with a key if and only if it is keyed.
        const address =
          typeof input["topic"] === "string" ? input["topic"] : "";
        const [apiName = "", topicName = "", key, ...extra] =
          address.split("/");
        const server = apps.serving(apiName);
        const topic =
          server?.api !== undefined &&
          Object.hasOwn(server.api.topics, topicName)
            ? server.api.topics[topicName]
            : undefined;
        if (
          server === undefined ||
          topic === undefined ||
          extra.length > 0 ||
          (topic.keyed
            ? key === undefined || !/^[A-Za-z0-9._~-]{1,200}$/.test(key)
            : key !== undefined)
        ) {
          return yield* unknownOperation(`No app here publishes ${address}.`);
        }
        // 4 and 5.
        yield* check(
          callers.mayUse(caller, server, topic, `${apiName}/${topicName}`),
        );
        if (action === "unsubscribe") {
          hub.unsubscribe(connection, address);
          return HttpServerResponse.jsonUnsafe({});
        }
        // Which keys this member may have (docs/protocol/3-live.md, "Who may subscribe"),
        // decided before anything is subscribed or replayed.
        if (topic.keys === "own" && key !== caller.member?.id) {
          return yield* forbidden(
            caller.member === undefined
              ? `${apiName}/${topicName} takes a member's own id as its key, and a backend follows as itself.`
              : `${apiName}/${topicName} takes only your own member id as its key.`,
          );
        }
        // A topic whose keys are asked about: the backend is asked first, and the subscribe
        // holds its place on the connection meanwhile. An end the backend sends meanwhile, an
        // unsubscribe, a closed connection and an ended sign-in all count, so the checks and
        // the subscribe are one step, after the answer. So they are for any other topic too.
        const asking =
          topic.keys === "ask" ? hub.asking(connection, address) : undefined;
        const from =
          typeof input["from"] === "string" ? input["from"] : undefined;
        const alive = () => callers.stillAllowed(caller);
        const result =
          asking === "TooMany" || asking === "UnknownConnection"
            ? asking
            : yield* Effect.ensuring(
                Effect.gen(function* () {
                  if (asking === undefined) {
                    return yield* Effect.sync(() =>
                      alive()
                        ? hub.subscribe(connection, address, from)
                        : "Unauthenticated",
                    );
                  }
                  yield* askBackend(
                    server,
                    caller,
                    apiName,
                    topicName,
                    key!,
                    asking.signal,
                  ).pipe(
                    // Taken back or closed meanwhile: `finish` says which.
                    Effect.catchIf(
                      () => asking.signal.aborted,
                      () => Effect.void,
                    ),
                  );
                  return yield* Effect.sync(() => asking.finish(alive, from));
                }),
                Effect.sync(() =>
                  asking === undefined ? undefined : asking.done(),
                ),
              );
        if (result === "Ended")
          return yield* forbidden("Your access to this has ended.");
        if (result === "Unauthenticated") return yield* ended(caller);
        if (result === "Unsubscribed") {
          return yield* new Refused({
            status: 409,
            name: "Unsubscribed",
            message:
              "This subscription was taken back before the app said yes.",
          });
        }
        if (result === "PositionGone") {
          return yield* new Refused({
            status: 410,
            name: "PositionGone",
            message:
              "Events after that position are no longer kept. Read the current state again.",
          });
        }
        if (result === "UnknownConnection") return yield* unknownConnection();
        if (result === "TooMany") {
          return yield* new Refused({
            status: 400,
            name: "TooManySubscriptions",
            message: "This connection holds as many subscriptions as it may.",
          });
        }
        return HttpServerResponse.jsonUnsafe(result);
      });

    yield* router.add("*", "/api/*", (request) => {
      if (request.method === "OPTIONS") {
        // A preflight: frames have an opaque origin. Raw routes may use any method and header.
        const asked = header(request, "access-control-request-headers");
        const method = header(request, "access-control-request-method");
        return Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              ...cors,
              ...(asked === undefined
                ? {}
                : { "access-control-allow-headers": asked }),
              // Any method a raw route may take, as asked (an HTTP token, nothing else).
              ...(method !== undefined &&
              /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(method)
                ? {
                    "access-control-allow-methods": `${cors["access-control-allow-methods"]}, ${method}`,
                  }
                : {}),
            },
          }),
        );
      }
      // The path was checked to be in plain form (guard.ts). Segments are compared as they
      // came, not decoded: every name here is letters, digits and `._-`, which need no escape.
      const segments = request.url.split("?")[0]!.split("/").slice(1);
      if (
        segments.length === 4 &&
        segments[0] === "api" &&
        segments[1] === "w" &&
        segments[3] === "members"
      ) {
        const handled =
          request.method === "GET"
            ? memberList(request, segments[2]!)
            : Effect.fail(unknownOperation("Ask for the members with GET."));
        return Effect.map(answer(handled, cors), (response) =>
          HttpServerResponse.setHeaders(response, cors),
        );
      }
      if (
        segments.length === 4 &&
        segments[0] === "api" &&
        segments[1] === "w" &&
        segments[3] === "apis"
      ) {
        const handled =
          request.method === "GET"
            ? apiList(request, segments[2]!)
            : Effect.fail(
                unknownOperation("Ask for the APIs you may use with GET."),
              );
        return Effect.map(answer(handled, cors), (response) =>
          HttpServerResponse.setHeaders(response, cors),
        );
      }
      if (
        segments.length === 4 &&
        segments[0] === "api" &&
        segments[1] === "w" &&
        request.method === "POST" &&
        (segments[3] === "subscribe" || segments[3] === "unsubscribe")
      ) {
        return Effect.map(
          answer(subscription(request, segments[2]!, segments[3]), cors),
          (response) => HttpServerResponse.setHeaders(response, cors),
        );
      }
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
