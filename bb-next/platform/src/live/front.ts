/**
 * The routes that hold a connection open or pass bytes straight through, served on Node's own
 * request and upgrade events before Effect's router sees them (docs/protocol/3-live.md):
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
  backendUnavailable,
  forbidden,
  invalidInput,
  Refused,
  unauthenticated,
  unknownOperation,
} from "../errors.ts";
import { isPlainPath } from "../http/guard.ts";
import { originFor, Settings } from "../settings.ts";
import { Hub } from "./hub.ts";

export interface FrontDoorShape {
  /** Serves these routes on `server`, and closes what they hold when the server closes. */
  readonly install: (server: Server) => void;
}

/** One published event (a JSON body, or one line of ndjson) may be at most this large. */
export const maxEventBytes = 64 * 1024;
/** A topic's key: letters, digits and `._~-`. */
const keyPattern = /^[A-Za-z0-9._~-]{1,200}$/;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "cache-control": "no-store",
};

/** Request headers never passed to a backend, beside the hop-by-hop ones. */
const notPassed = new Set(["authorization", "cookie", "host", "bb-caller"]);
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

const send = (response: ServerResponse, status: number, body: unknown) => {
  if (response.headersSent) return void response.destroy();
  response.writeHead(status, { ...cors, "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const refuse = (response: ServerResponse, error: Refused) =>
  send(response, error.status, {
    error: { name: error.name, message: error.message, from: "platform" },
  });

/** Refuses an upgrade on the raw socket, with the status of page 2. */
const refuseUpgrade = (socket: Duplex, error: Refused) => {
  const body = JSON.stringify({
    error: { name: error.name, message: error.message, from: "platform" },
  });
  socket.end(
    `HTTP/1.1 ${error.status} ${error.name}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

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

      // ---- Publishing -------------------------------------------------------------------

      const publish = (request: IncomingMessage, response: ServerResponse) => {
        // Only on the address backends are given, never through a proxy or another name.
        const loopback = `127.0.0.1:${settings.port}`;
        if (
          request.method !== "POST" ||
          request.headers.host !== loopback ||
          request.headers["x-forwarded-for"] !== undefined ||
          request.headers["forwarded"] !== undefined
        ) {
          request.resume();
          return refuse(response, forbidden(`Publish only on http://${loopback}.`));
        }
        const app = backends.appForToken(bearer(one(request.headers.authorization)) ?? "");
        if (app?.api === undefined) {
          request.resume();
          return refuse(response, unauthenticated("Publish with this backend's BB_APP_TOKEN."));
        }
        const api = app.api;
        /** The address of one published item, or a refusal. */
        const addressOf = (
          item: unknown,
        ): { address: string; event: Record<string, unknown> } | Refused => {
          if (typeof item !== "object" || item === null)
            return invalidInput("Each item must be an object.");
          const { topic, key, event } = item as Record<string, unknown>;
          const declared =
            typeof topic === "string" && Object.hasOwn(api.topics, topic)
              ? api.topics[topic]!
              : undefined;
          if (declared === undefined)
            return unknownOperation(`${api.name} has no topic "${String(topic)}".`);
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
        let buffered = "";
        let position: string | undefined;
        let count = 0;
        let failed = false;
        const fail = (error: Refused) => {
          failed = true;
          refuse(response, error);
          request.destroy();
        };
        const take = (line: string) => {
          if (line.trim() === "") return;
          let item: unknown;
          try {
            item = JSON.parse(line);
          } catch {
            return fail(invalidInput("Each item must be JSON."));
          }
          const target = addressOf(item);
          if (target instanceof Refused) return fail(target);
          position = hub.publish(target.address, target.event);
          count++;
        };
        publishing.add(request);
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => {
          if (failed) return;
          buffered += chunk;
          if (ndjson) {
            // Each line is published as soon as it has arrived.
            let end: number;
            while (!failed && (end = buffered.indexOf("\n")) >= 0) {
              const line = buffered.slice(0, end);
              buffered = buffered.slice(end + 1);
              if (line.length > maxEventBytes)
                return fail(invalidInput("An event is larger than 64 KB."));
              take(line);
            }
          }
          if (!failed && buffered.length > maxEventBytes)
            fail(invalidInput("An event is larger than 64 KB."));
        });
        request.on("end", () => {
          publishing.delete(request);
          if (failed) return;
          take(buffered);
          if (failed) return;
          if (position === undefined)
            return refuse(response, invalidInput("Nothing was published."));
          send(response, 200, ndjson ? { position, count } : { position });
        });
        request.on("close", () => publishing.delete(request));
      };

      // ---- The event connection ----------------------------------------------------------

      const events = (request: IncomingMessage, response: ServerResponse, ws: string) => {
        request.resume();
        if (request.method !== "POST")
          return refuse(response, unknownOperation("Open events with POST."));
        const caller = callers.fromToken(bearer(one(request.headers.authorization)));
        if (caller instanceof Refused) return refuse(response, caller);
        const wrongWorkspace = callers.workspace(ws);
        if (wrongWorkspace !== undefined) return refuse(response, wrongWorkspace);
        const connection = hub.open(
          response,
          { memberId: caller.member.id, sessionId: caller.sessionId, appId: caller.appId },
          cors,
        );
        const forget = access.track({
          memberId: caller.member.id,
          sessionId: caller.sessionId,
          close: () =>
            connection.close({ name: "Unauthenticated", message: "Your access here has ended." }),
        });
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
        return {
          caller,
          port,
          path: `/bb/raw${found.prefix}${path.slice(found.prefix.length)}`,
          token: callers.callerToken(server, caller, `raw:${found.prefix}`),
        };
      };

      const passHeaders = (headers: IncomingHttpHeaders, drop: ReadonlySet<string>) => {
        const result: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(headers)) {
          if (value === undefined || drop.has(name) || notPassed.has(name) || hopByHop.has(name))
            continue;
          result[name] = value;
        }
        return result;
      };

      const track = (caller: Caller, close: () => void) =>
        access.track({ memberId: caller.member.id, sessionId: caller.sessionId, close });

      const rawHttp = (
        request: IncomingMessage,
        response: ServerResponse,
        ws: string,
        rest: string,
      ) => {
        const target = rawTarget(bearer(one(request.headers.authorization)), ws, rest);
        if (target instanceof Refused) {
          request.resume();
          return refuse(response, target);
        }
        const query = (request.url ?? "").includes("?")
          ? `?${(request.url ?? "").split("?").slice(1).join("?")}`
          : "";
        const upstream = httpRequest({
          host: "127.0.0.1",
          port: target.port,
          method: request.method,
          path: target.path + query,
          headers: {
            ...passHeaders(request.headers, new Set()),
            host: `127.0.0.1:${target.port}`,
            "bb-caller": target.token,
          },
        });
        const close = () => {
          upstream.destroy();
          response.destroy();
        };
        const forget = track(target.caller, close);
        upstream.on("response", (answer) => {
          const headers: Record<string, string | string[]> = {};
          for (const [name, value] of Object.entries(answer.headers)) {
            // A backend cannot set cookies on the platform's address.
            if (value === undefined || hopByHop.has(name) || name === "set-cookie") continue;
            headers[name] = value;
          }
          response.writeHead(answer.statusCode ?? 502, {
            ...headers,
            "access-control-allow-origin": "*",
          });
          response.flushHeaders();
          // Streamed as it comes: nothing is buffered here.
          answer.pipe(response);
          answer.on("error", close);
        });
        upstream.on("error", () =>
          response.headersSent
            ? close()
            : refuse(response, backendUnavailable("The app's backend did not answer.")),
        );
        response.on("close", () => {
          forget();
          if (!response.writableFinished) upstream.destroy();
        });
        request.pipe(upstream);
      };

      const rawUpgrade = (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
        ws: string,
        rest: string,
      ) => {
        const offered = (one(request.headers["sec-websocket-protocol"]) ?? "")
          .split(",")
          .map((p) => p.trim());
        const token = offered.find((p) => p.startsWith("bb.token."))?.slice("bb.token.".length);
        if (
          (request.headers.upgrade ?? "").toLowerCase() !== "websocket" ||
          !offered.includes("bb.v1")
        ) {
          return refuseUpgrade(
            socket,
            invalidInput('Open a WebSocket with the subprotocols "bb.v1" and "bb.token.<token>".'),
          );
        }
        const target = rawTarget(token, ws, rest);
        if (target instanceof Refused) return refuseUpgrade(socket, target);
        const query = (request.url ?? "").includes("?")
          ? `?${(request.url ?? "").split("?").slice(1).join("?")}`
          : "";
        // The backend answers the handshake itself (with "bb.v1"); from then on the bytes of
        // the connection pass through both ways, frames unread.
        const lines = [
          `GET ${target.path}${query} HTTP/1.1`,
          `Host: 127.0.0.1:${target.port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Protocol: bb.v1",
          `BB-Caller: ${target.token}`,
        ];
        for (const [name, value] of Object.entries(
          passHeaders(request.headers, new Set(["sec-websocket-protocol"])),
        )) {
          for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
        }
        const backend: Socket = connect(target.port, "127.0.0.1");
        const close = () => {
          backend.destroy();
          socket.destroy();
        };
        const forget = track(target.caller, close);
        backend.on("connect", () => {
          backend.write(`${lines.join("\r\n")}\r\n\r\n`);
          if (head.length > 0) backend.write(head);
          backend.pipe(socket);
          socket.pipe(backend);
        });
        backend.on("error", close);
        socket.on("error", close);
        backend.on("close", () => {
          forget();
          socket.destroy();
        });
        socket.on("close", () => {
          forget();
          backend.destroy();
        });
      };

      const install = (server: Server) => {
        const emit = server.emit.bind(server) as (event: string, ...args: unknown[]) => boolean;
        server.emit = ((event: string, ...args: unknown[]) => {
          if (event !== "request" && event !== "upgrade") return emit(event, ...args);
          const request = args[0] as IncomingMessage;
          const target = route(request);
          // Preflights are answered by the router (http/api.ts).
          if (target === undefined || (event === "request" && request.method === "OPTIONS")) {
            return emit(event, ...args);
          }
          if (event === "upgrade") {
            const socket = args[1] as Duplex;
            const refused = guard(request);
            if (refused !== undefined) return (refuseUpgrade(socket, refused), true);
            if (target.kind !== "raw")
              return (refuseUpgrade(socket, unknownOperation("Nothing to upgrade here.")), true);
            rawUpgrade(request, socket, args[2] as Buffer, target.ws, target.rest);
            return true;
          }
          const response = args[1] as ServerResponse;
          if (target.kind === "publish") return (publish(request, response), true);
          const refused = guard(request);
          if (refused !== undefined) return (request.resume(), refuse(response, refused), true);
          if (target.kind === "events") events(request, response, target.ws);
          else rawHttp(request, response, target.ws, target.rest);
          return true;
        }) as typeof server.emit;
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
