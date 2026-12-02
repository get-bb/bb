/**
 * The routes that hold a connection open or pass bytes straight through, served on Node's own
 * `request`, `checkContinue` and `upgrade` events before Effect's router sees them
 * (docs/protocol/3-live.md):
 *
 *   POST /bb/publish                                 a backend publishes (loopback only)
 *   POST /api/w/<ws>/events                          a frame's one event connection
 *   ANY  /api/w/<ws>/raw/<app-id>/<prefix>/<rest>    a raw route: HTTP, or a WebSocket upgrade
 *
 * Why not in Effect's router: its upgrade hands over a parsed WebSocket, and a raw route here
 * passes the upgraded connection's bytes through without reading a frame; and these
 * connections must close at once when access is taken away (access.ts), toward the browser and
 * toward the backend, which is plainest with the Node objects in hand. Every check is the same
 * code the router uses (callers.ts), and the same guard rules apply (http/guard.ts).
 *
 * Nothing a request contains may stop the platform: every handler here, and every callback it
 * leaves behind, runs inside `shield`, which logs what was thrown and ends that one request.
 *
 * Every upgrade comes here: one that is not for a raw route is refused, so Effect's router never
 * sees an upgrade. Every request also gets the body deadline (30 seconds from the headers to the
 * end of the body), except an ndjson publish, which has an idle limit instead.
 */
import { Context, Effect, Layer } from "effect";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { Access } from "../access.ts";
import { Apps, type RawRoute } from "../apps.ts";
import { Backends } from "../backends.ts";
import { bearer, type Caller, Callers } from "../callers.ts";
import {
  backendFailed,
  backendUnavailable,
  forbidden,
  invalidInput,
  Refused,
  unauthenticated,
  unknownOperation,
} from "../errors.ts";
import { isPlainPath } from "../http/guard.ts";
import { originFor, Settings } from "../settings.ts";
import { type EventConnection, Hub } from "./hub.ts";

export interface FrontDoorShape {
  /** Serves these routes on `server`, and closes what they hold when the server closes. */
  readonly install: (server: Server) => void;
}

/** One published event (a JSON body, or one line of ndjson) may be at most this many bytes. */
export const maxEventBytes = 64 * 1024;
/** A request's body must have arrived this long after its headers (Node's own limit is off). */
export const bodyMs = 30_000;
/** An ndjson publish with no line (a blank one counts) for this long is ended. */
export const publishIdleMs = 30_000;
/** What one sign-in may hold open at once. */
export const maxEventConnections = 20;
export const maxRawConnections = 100;
/** A backend has this long to answer a WebSocket upgrade. */
const backendHandshakeMs = 10_000;
/** A refused request body is read and dropped for this long, so the refusal arrives whole. */
const drainMs = 5000;

/** A topic's key: letters, digits and `._~-`. */
const keyPattern = /^[A-Za-z0-9._~-]{1,200}$/;
/** An HTTP token, as a method or a header name is. */
const tokenPattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "cache-control": "no-store",
};

/** Request headers never passed to a backend, beside the hop-by-hop ones. */
const notPassed = new Set(["authorization", "cookie", "host", "bb-caller", "expect"]);
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The hop-by-hop headers of a message: the fixed ones and those its `Connection` names. */
const hopHeaders = (connection: string | string[] | undefined) => {
  const names = new Set(hopByHop);
  for (const value of Array.isArray(connection) ? connection : [connection ?? ""]) {
    for (const name of value.split(",")) names.add(name.trim().toLowerCase());
  }
  return names;
};

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
const noop = () => undefined;

/** Whether a request says it has a body. */
const hasBody = (request: IncomingMessage) =>
  request.headers["transfer-encoding"] !== undefined ||
  Number(request.headers["content-length"] ?? "0") !== 0;

const send = (
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) => {
  if (response.headersSent) return void response.destroy();
  response.writeHead(status, { ...cors, ...headers, "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const refuse = (response: ServerResponse, error: Refused) =>
  send(response, error.status, {
    error: { name: error.name, message: error.message, from: "platform" },
  });

/**
 * Refuses a request whose body may still be coming: the rest is read and dropped for a while,
 * so that the refusal reaches the sender whole, and then the connection is closed.
 */
const refuseAndDrain = (request: IncomingMessage, response: ServerResponse, error: Refused) => {
  refuse(response, error);
  request.resume();
  if (request.complete) return;
  const stop = setTimeout(() => request.destroy(), drainMs);
  stop.unref();
  request.once("close", () => clearTimeout(stop));
};

/** Refuses an upgrade on the raw socket, with the status of page 2. */
const refuseUpgrade = (socket: Duplex, error: Refused) => {
  const body = JSON.stringify({
    error: { name: error.name, message: error.message, from: "platform" },
  });
  if (!socket.writable) return void socket.destroy();
  socket.end(
    `HTTP/1.1 ${error.status} ${error.name}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

const tooManyConnections = (what: string) =>
  new Refused({
    status: 429,
    name: "TooManyConnections",
    message: `This sign-in already holds as many ${what} as it may.`,
  });

/**
 * Wraps a callback so that what it throws is logged and handed to `onError`, never to Node,
 * where it would stop the platform.
 */
export const shield =
  (onError: () => void) =>
  <A extends unknown[]>(callback: (...args: A) => void) =>
  (...args: A) => {
    try {
      callback(...args);
    } catch (error) {
      console.error("A request failed inside the platform:", error);
      try {
        onError();
      } catch {
        // Ending the request failed too; there is nothing more to do for it.
      }
    }
  };

/** Ends a request that failed inside the platform: a 500 if nothing was sent, else cut off. */
const failRequest = (request: IncomingMessage, response: ServerResponse) => {
  if (response.headersSent) {
    response.destroy();
    request.destroy();
    return;
  }
  send(
    response,
    500,
    { error: { name: "Failed", message: "Something went wrong here.", from: "platform" } },
    { connection: "close" },
  );
  request.resume();
};

export type Handlers = {
  /** Answers `request` (or `checkContinue`, with `proceed` sending `100 Continue`). */
  readonly request: (
    event: "request" | "checkContinue",
    request: IncomingMessage,
    response: ServerResponse,
    safe: ReturnType<typeof shield>,
  ) => boolean;
  readonly upgrade: (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    safe: ReturnType<typeof shield>,
  ) => void;
};

/**
 * Puts `handlers` in front of `server`'s `request`, `checkContinue` and `upgrade` events, each
 * inside a boundary. A request handler answers false to pass the request on to the listeners
 * (Effect's router).
 */
export const takeEvents = (server: Server, handlers: Handlers) => {
  const emit = server.emit.bind(server) as (event: string, ...args: unknown[]) => boolean;
  server.emit = ((event: string, ...args: unknown[]) => {
    if (event === "request" || event === "checkContinue") {
      const request = args[0] as IncomingMessage;
      const response = args[1] as ServerResponse;
      const safe = shield(() => failRequest(request, response));
      let handled: boolean;
      try {
        handled = handlers.request(event, request, response, safe);
      } catch (error) {
        console.error("A request failed inside the platform:", error);
        failRequest(request, response);
        handled = true;
      }
      return handled || emit(event, ...args);
    }
    if (event === "upgrade") {
      const socket = args[1] as Duplex;
      socket.on("error", noop);
      const safe = shield(() => socket.destroy());
      safe(() => handlers.upgrade(args[0] as IncomingMessage, socket, args[2] as Buffer, safe))();
      return true;
    }
    return emit(event, ...args);
  }) as typeof server.emit;
};

export class FrontDoor extends Context.Service<FrontDoor, FrontDoorShape>()("bb-next/FrontDoor") {
  static readonly layer = Layer.effect(
    FrontDoor,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const callers = yield* Callers;
      const apps = yield* Apps;
      const backends = yield* Backends;
      const hub = yield* Hub;
      const access = yield* Access;
      const publishing = new Set<IncomingMessage>();

      /** Which of these routes a request is for, if any. */
      const route = (request: IncomingMessage) => {
        const path = (request.url ?? "").split("?")[0]!;
        if (path === "/bb/publish") return { kind: "publish" as const };
        const match = /^\/api\/w\/([^/]+)\/(events|raw)(\/.*)?$/.exec(path);
        if (match === null) return undefined;
        if (match[2] === "events")
          return match[3] === undefined ? { kind: "events" as const, ws: match[1]! } : undefined;
        return { kind: "raw" as const, ws: match[1]!, rest: match[3] ?? "" };
      };

      /** The guard's rules: a host the platform answers to, and a path in plain form. */
      const guard = (request: IncomingMessage) =>
        originFor(settings, one(request.headers.host)) === undefined
          ? forbidden("The platform does not answer to this address.")
          : !isPlainPath(request.url ?? "")
            ? invalidInput("This address is not in plain form.")
            : undefined;

      /**
       * Registers something a caller opens, then checks access again: whichever order a
       * removal runs in, either it sees this or this sees it (access.ts).
       */
      const register = (
        caller: Caller,
        kind: "events" | "raw",
        close: (why: "ended" | "stopping") => void,
      ) => {
        const forget = access.track({
          memberId: caller.member.id,
          sessionId: caller.sessionId,
          kind,
          close,
        });
        if (callers.sessionAlive(caller.sessionId, caller.member.id)) return forget;
        forget();
        return unauthenticated("The sign-in this token came from has ended.");
      };

      /** The body deadline: a request whose body has not all arrived in time is cut off. */
      const deadline = (request: IncomingMessage, safe: ReturnType<typeof shield>) => {
        if (request.complete) return;
        const timer = setTimeout(
          safe(() => {
            if (request.complete || request.socket.destroyed) return;
            request.socket.end(
              "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            );
            request.socket.destroySoon();
          }),
          bodyMs,
        );
        timer.unref();
        request.once("end", () => clearTimeout(timer));
        request.once("close", () => clearTimeout(timer));
      };

      // ---- Publishing -------------------------------------------------------------------

      const publish = (
        request: IncomingMessage,
        response: ServerResponse,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        // Only on the address backends are given, never through a proxy or another name.
        const loopback = `127.0.0.1:${settings.port}`;
        if (
          request.method !== "POST" ||
          request.headers.host !== loopback ||
          request.headers["x-forwarded-for"] !== undefined ||
          request.headers["forwarded"] !== undefined
        ) {
          return refuseAndDrain(
            request,
            response,
            forbidden(`Publish only on http://${loopback}.`),
          );
        }
        const app = backends.appForToken(bearer(one(request.headers.authorization)) ?? "");
        if (app?.api === undefined) {
          return refuseAndDrain(
            request,
            response,
            unauthenticated("Publish with this backend's BB_APP_TOKEN."),
          );
        }
        const api = app.api;
        /** The address of one published item, or a refusal. */
        const addressOf = (
          item: unknown,
        ): { address: string; event: Record<string, unknown> } | Refused => {
          if (typeof item !== "object" || item === null || Array.isArray(item))
            return invalidInput("Each item must be an object.");
          const { topic, key, event } = item as Record<string, unknown>;
          if (typeof topic !== "string") return invalidInput("An item's topic must be a string.");
          const declared = Object.hasOwn(api.topics, topic) ? api.topics[topic]! : undefined;
          if (declared === undefined) {
            return unknownOperation(`${api.name} has no topic named ${JSON.stringify(topic)}.`);
          }
          if (
            declared.keyed ? typeof key !== "string" || !keyPattern.test(key) : key !== undefined
          ) {
            return invalidInput(
              declared.keyed
                ? `${topic} needs a key of letters, digits and ._~-.`
                : `${topic} takes no key.`,
            );
          }
          if (
            typeof event !== "object" ||
            event === null ||
            Array.isArray(event) ||
            typeof (event as { type?: unknown }).type !== "string"
          ) {
            return invalidInput("An event is an object with a string `type`.");
          }
          return {
            address: `${api.name}/${topic}${declared.keyed ? `/${key}` : ""}`,
            event: event as Record<string, unknown>,
          };
        };
        const ndjson = (request.headers["content-type"] ?? "").startsWith("application/x-ndjson");
        const decoder = new TextDecoder("utf-8", { fatal: true });
        /** Bytes of the item not ended yet. */
        let pending: Buffer[] = [];
        let pendingBytes = 0;
        let position: string | undefined;
        let count = 0;
        let failed = false;
        let idle: NodeJS.Timeout | undefined;
        const fail = (error: Refused) => {
          failed = true;
          clearTimeout(idle);
          pending = [];
          refuseAndDrain(request, response, error);
        };
        const tooLarge = () => fail(invalidInput("An event is larger than 64 KB."));
        const take = (bytes: Buffer) => {
          let line: string;
          let item: unknown;
          try {
            line = decoder.decode(bytes);
            if (line.trim() === "") return;
            item = JSON.parse(line);
          } catch {
            return fail(invalidInput("Each item must be JSON in UTF-8."));
          }
          const target = addressOf(item);
          if (target instanceof Refused) return fail(target);
          position = hub.publish(target.address, target.event);
          count++;
        };
        const keepIdle = () => {
          clearTimeout(idle);
          idle = setTimeout(
            safe(() =>
              fail(
                new Refused({
                  status: 408,
                  name: "TimedOut",
                  message: `Nothing arrived for ${publishIdleMs / 1000} seconds.`,
                }),
              ),
            ),
            publishIdleMs,
          );
          idle.unref();
        };
        proceed();
        publishing.add(request);
        if (ndjson) keepIdle();
        request.on(
          "data",
          safe((chunk: Buffer) => {
            if (failed) return;
            let start = 0;
            if (ndjson) {
              // Each line is published as soon as it has arrived. Only a whole line (a blank one
              // counts) keeps the request open: bytes of a line that never ends do not.
              let end: number;
              while (!failed && (end = chunk.indexOf(0x0a, start)) >= 0) {
                if (pendingBytes + end - start > maxEventBytes) return tooLarge();
                const line = Buffer.concat([...pending, chunk.subarray(start, end)]);
                pending = [];
                pendingBytes = 0;
                start = end + 1;
                keepIdle();
                take(line);
              }
              if (failed) return;
            }
            pendingBytes += chunk.length - start;
            if (pendingBytes > maxEventBytes) return tooLarge();
            if (start < chunk.length) pending.push(chunk.subarray(start));
          }),
        );
        request.on(
          "end",
          safe(() => {
            publishing.delete(request);
            clearTimeout(idle);
            if (failed) return;
            take(Buffer.concat(pending));
            if (failed) return;
            if (position === undefined)
              return refuse(response, invalidInput("Nothing was published."));
            send(response, 200, ndjson ? { position, count } : { position });
          }),
        );
        request.on("close", () => {
          publishing.delete(request);
          clearTimeout(idle);
        });
      };

      // ---- The event connection ----------------------------------------------------------

      const events = (request: IncomingMessage, response: ServerResponse, ws: string) => {
        request.resume();
        if (request.method !== "POST")
          return refuse(response, unknownOperation("Open events with POST."));
        if (hasBody(request))
          return refuse(response, invalidInput("The event connection takes no body."));
        const caller = callers.fromToken(bearer(one(request.headers.authorization)));
        if (caller instanceof Refused) return refuse(response, caller);
        const wrongWorkspace = callers.workspace(ws);
        if (wrongWorkspace !== undefined) return refuse(response, wrongWorkspace);
        if (access.count(caller.sessionId, "events") >= maxEventConnections) {
          return refuse(response, tooManyConnections("event connections"));
        }
        let connection: EventConnection | undefined;
        const forget = register(caller, "events", (why) =>
          // Stopping: no `closed`, so the frame opens a new connection once the platform is back.
          why === "stopping"
            ? connection?.close()
            : connection?.close({
                name: "Unauthenticated",
                message: "Your access here has ended.",
              }),
        );
        if (forget instanceof Refused) return refuse(response, forget);
        connection = hub.open(
          response,
          { memberId: caller.member.id, sessionId: caller.sessionId, appId: caller.appId },
          cors,
        );
        response.on("close", forget);
      };

      // ---- Raw routes ----------------------------------------------------------------------

      /** Checks 1, 2, 3, 4, 5 and 7 of page 2 for a raw route; there is no input check. */
      const rawTarget = (token: string | undefined, ws: string, rest: string) => {
        const caller = callers.fromToken(token);
        if (caller instanceof Refused) return caller;
        const wrongWorkspace = callers.workspace(ws);
        if (wrongWorkspace !== undefined) return wrongWorkspace;
        const match = /^\/([a-z0-9-]+)(\/.*)?$/.exec(rest);
        const server = match === null ? undefined : apps.byId(match[1]!);
        const path = match?.[2] ?? "";
        // 3: the route, by app id and the longest matching prefix.
        const found = (server?.api?.raw ?? [])
          .filter((r: RawRoute) => path === r.prefix || path.startsWith(`${r.prefix}/`))
          .sort((a, b) => b.prefix.length - a.prefix.length)[0];
        if (server === undefined || found === undefined) {
          return unknownOperation("No app here has that raw route.");
        }
        const allowed = callers.mayUse(caller, server, found, `${server.id} raw ${found.prefix}`);
        if (allowed instanceof Refused) return allowed;
        const port = backends.port(server.id);
        if (port === undefined)
          return backendUnavailable(`${server.name} is not running right now.`);
        if (access.count(caller.sessionId, "raw") >= maxRawConnections) {
          return tooManyConnections("raw connections");
        }
        return {
          caller,
          port,
          path: `/bb/raw${found.prefix}${path.slice(found.prefix.length)}`,
          token: callers.callerToken(server, caller, `raw:${found.prefix}`),
        };
      };

      /** Headers passed on: none that is hop-by-hop for this message, and none of `drop`. */
      const passHeaders = (headers: IncomingHttpHeaders, drop: ReadonlySet<string>) => {
        const hop = hopHeaders(headers.connection);
        const result: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(headers)) {
          if (value === undefined || drop.has(name) || hop.has(name)) continue;
          result[name] = value;
        }
        return result;
      };

      const queryOf = (request: IncomingMessage) =>
        (request.url ?? "").includes("?")
          ? `?${(request.url ?? "").split("?").slice(1).join("?")}`
          : "";

      const rawHttp = (
        request: IncomingMessage,
        response: ServerResponse,
        ws: string,
        rest: string,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        const target = rawTarget(bearer(one(request.headers.authorization)), ws, rest);
        if (target instanceof Refused) {
          request.resume();
          return refuse(response, target);
        }
        let upstream: ReturnType<typeof httpRequest> | undefined;
        const close = () => {
          upstream?.destroy();
          response.destroy();
        };
        const forget = register(target.caller, "raw", close);
        if (forget instanceof Refused) {
          request.resume();
          return refuse(response, forget);
        }
        response.on("close", () => {
          forget();
          if (!response.writableFinished) upstream?.destroy();
        });
        proceed();
        upstream = httpRequest({
          host: "127.0.0.1",
          port: target.port,
          method: request.method,
          path: target.path + queryOf(request),
          headers: {
            ...passHeaders(request.headers, notPassed),
            host: `127.0.0.1:${target.port}`,
            "bb-caller": target.token,
          },
        });
        upstream.on(
          "response",
          safe((answer: IncomingMessage) => {
            answer.on("error", close);
            // A backend cannot set cookies on the platform's address.
            const headers = passHeaders(answer.headers, new Set(["set-cookie"]));
            response.writeHead(answer.statusCode ?? 502, {
              ...headers,
              "access-control-allow-origin": "*",
            });
            response.flushHeaders();
            // Streamed as it comes: nothing is buffered here.
            answer.pipe(response);
          }),
        );
        upstream.on(
          "error",
          safe(() =>
            response.headersSent
              ? close()
              : refuse(response, backendUnavailable("The app's backend did not answer.")),
          ),
        );
        request.pipe(upstream);
      };

      /** A WebSocket handshake as RFC 6455 has it: GET, a key, version 13, no body. */
      const handshakeProblem = (request: IncomingMessage, offered: string[]) =>
        request.method !== "GET" ||
        (request.headers.upgrade ?? "").toLowerCase() !== "websocket" ||
        !/^[A-Za-z0-9+/]{22}==$/.test(one(request.headers["sec-websocket-key"]) ?? "") ||
        one(request.headers["sec-websocket-version"]) !== "13" ||
        hasBody(request) ||
        !offered.includes("bb.v1");

      const rawUpgrade = (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
        ws: string,
        rest: string,
        safe: ReturnType<typeof shield>,
      ) => {
        const offered = (one(request.headers["sec-websocket-protocol"]) ?? "")
          .split(",")
          .map((p) => p.trim());
        if (handshakeProblem(request, offered)) {
          return refuseUpgrade(
            socket,
            invalidInput(
              'Open a WebSocket (GET, version 13) with the subprotocols "bb.v1" and "bb.token.<token>".',
            ),
          );
        }
        const token = offered.find((p) => p.startsWith("bb.token."))?.slice("bb.token.".length);
        const target = rawTarget(token, ws, rest);
        if (target instanceof Refused) return refuseUpgrade(socket, target);
        let backend: Socket | undefined;
        const close = () => {
          backend?.destroy();
          socket.destroy();
        };
        const forget = register(target.caller, "raw", close);
        if (forget instanceof Refused) return refuseUpgrade(socket, forget);
        socket.on("close", () => {
          forget();
          backend?.destroy();
        });
        // Nothing from the browser goes on until the backend has accepted.
        socket.pause();
        const lines = [
          `GET ${target.path}${queryOf(request)} HTTP/1.1`,
          `Host: 127.0.0.1:${target.port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Protocol: bb.v1",
          `BB-Caller: ${target.token}`,
        ];
        for (const [name, value] of Object.entries(
          passHeaders(request.headers, new Set([...notPassed, "sec-websocket-protocol"])),
        )) {
          for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
        }
        backend = connect(target.port, "127.0.0.1");
        const opened = backend;
        /** Until the backend has accepted, a failure is answered; after, both sides close. */
        let piping = false;
        let settled = false;
        const refused = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          opened.destroy();
          refuseUpgrade(socket, backendFailed("The app's backend did not accept the WebSocket."));
        };
        const timer = setTimeout(safe(refused), backendHandshakeMs);
        timer.unref();
        let answer = Buffer.alloc(0);
        const onData = safe((chunk: Buffer) => {
          answer = Buffer.concat([answer, chunk]);
          const end = answer.indexOf("\r\n\r\n");
          if (end < 0) {
            if (answer.length > 16 * 1024) refused();
            return;
          }
          opened.off("data", onData);
          const accepted = acceptedHandshake(answer.subarray(0, end).toString("latin1"));
          if (accepted === undefined) return refused();
          settled = true;
          piping = true;
          clearTimeout(timer);
          // The browser gets a 101 of the platform's making, with the backend's accept key.
          socket.write(
            [
              "HTTP/1.1 101 Switching Protocols",
              "Upgrade: websocket",
              "Connection: Upgrade",
              ...accepted,
            ].join("\r\n") + "\r\n\r\n",
          );
          const after = answer.subarray(end + 4);
          if (after.length > 0) socket.write(after);
          if (head.length > 0) opened.write(head);
          // From here the bytes pass through both ways, frames unread.
          opened.pipe(socket);
          socket.pipe(opened);
          socket.resume();
        });
        opened.on(
          "connect",
          safe(() => opened.write(`${lines.join("\r\n")}\r\n\r\n`)),
        );
        opened.on("data", onData);
        opened.on("error", () => (piping ? close() : refused()));
        opened.on("close", () => (piping ? socket.destroy() : refused()));
      };

      const install = (server: Server) => {
        takeEvents(server, {
          request: (event, request, response, safe) => {
            request.on("error", noop);
            response.on("error", noop);
            const target = route(request);
            const ndjsonPublish =
              target?.kind === "publish" &&
              (request.headers["content-type"] ?? "").startsWith("application/x-ndjson");
            if (!ndjsonPublish) deadline(request, safe);
            // Preflights are answered by the router (http/api.ts).
            if (target === undefined || request.method === "OPTIONS") return false;
            const proceed =
              event === "checkContinue" ? () => response.writeContinue() : () => undefined;
            if (target.kind === "publish") {
              publish(request, response, proceed, safe);
              return true;
            }
            const refused = guard(request);
            if (refused !== undefined) {
              request.resume();
              refuse(response, refused);
            } else if (target.kind === "events") {
              events(request, response, target.ws);
            } else {
              rawHttp(request, response, target.ws, target.rest, proceed, safe);
            }
            return true;
          },
          upgrade: (request, socket, head, safe) => {
            const target = route(request);
            const refused = guard(request);
            if (refused !== undefined) return refuseUpgrade(socket, refused);
            // Nothing else here takes an upgrade, so Effect's router never sees one.
            if (target?.kind !== "raw") {
              return refuseUpgrade(socket, unknownOperation("Nothing to upgrade here."));
            }
            rawUpgrade(request, socket, head, target.ws, target.rest, safe);
          },
        });
        // Effect closes the server when the platform stops; what is held open here goes first,
        // or closing would wait for it.
        const close = server.close.bind(server);
        server.close = ((callback?: (error?: Error) => void) => {
          access.closeAll();
          for (const request of publishing) request.destroy();
          return close(callback);
        }) as typeof server.close;
      };

      return FrontDoor.of({ install });
    }),
  );
}

/**
 * The `Sec-WebSocket-*` headers to send the browser if `head` (a backend's answer to the
 * upgrade, without its blank line) accepts the WebSocket with "bb.v1", or undefined. The platform
 * writes `Upgrade` and `Connection` itself; nothing else of the backend's answer goes on.
 */
const acceptedHandshake = (head: string) => {
  const [status = "", ...rest] = head.split("\r\n");
  if (!/^HTTP\/1\.1 101(?: |$)/.test(status)) return undefined;
  const headers = new Map<string, string[]>();
  for (const line of rest) {
    const colon = line.indexOf(":");
    if (colon <= 0) return undefined;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!tokenPattern.test(name)) return undefined;
    headers.set(name, [...(headers.get(name) ?? []), line.slice(colon + 1).trim()]);
  }
  const single = (name: string) => {
    const values = headers.get(name) ?? [];
    return values.length === 1 ? values[0] : undefined;
  };
  if (
    single("upgrade")?.toLowerCase() !== "websocket" ||
    single("sec-websocket-protocol") !== "bb.v1" ||
    single("sec-websocket-accept") === undefined
  ) {
    return undefined;
  }
  // Only what the handshake needs goes on: no cookie, nothing else of the backend's.
  const lines: string[] = [];
  for (const [name, values] of headers) {
    if (!name.startsWith("sec-websocket-")) continue;
    for (const value of values) lines.push(`${name}: ${value}`);
  }
  return lines;
};
