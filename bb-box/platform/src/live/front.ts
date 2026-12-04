/**
 * The routes that hold a connection open or pass bytes straight through, served on Node's own
 * `request`, `checkContinue` and `upgrade` events before Effect's router sees them
 * (docs/protocol/3-live.md):
 *
 *   POST /bb/publish                                 a backend publishes (loopback only)
 *   POST /bb/revoke                                  a backend ends subscriptions (loopback only)
 *   GET  /bb/members, /bb/members/removed            a backend learns the members (loopback only)
 *   POST /bb/token, /bb/token/revoke                 a backend asks for a token that acts as a
 *                                                    member, and ends them (loopback only)
 *   POST /api/w/<ws>/events                          a frame's one event connection
 *   ANY  /api/w/<ws>/raw/<app-id>/<prefix>/<rest>    a raw route: HTTP, or a WebSocket upgrade
 *                                                    (`box`'s, the platform's own, served here:
 *                                                    box/box.ts)
 *   ANY  /open/<app-id>/<prefix>/<rest>             an open route: no caller, HTTP or WebSocket
 *   ANY  /git/<id>.git/...                           an app's git repository (git.ts), also at
 *                                                    /api/w/<ws>/raw/box/git/<id>.git/...
 *   POST /bb/git/hook                                a push's git hook (loopback only, git.ts)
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
import { remoteAddressHeader } from "@bb-box/app-kit/address";
import { Context, Effect, Exit, Layer } from "effect";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  Server,
  ServerResponse,
} from "node:http";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { Access } from "../access.ts";
import {
  type App,
  Apps,
  defaultOpenBodyBytes,
  type RawRoute,
  usableServers,
} from "../apps.ts";
import { Backends } from "../backends.ts";
import { boxAppId } from "../box/api.ts";
import type { BoxShape } from "../box/box.ts";
import type { GitDoorShape } from "../git.ts";
import {
  bearer,
  callerOf,
  Callers,
  type MemberCaller,
  reachOf,
} from "../callers.ts";
import {
  backendFailed,
  backendUnavailable,
  forbidden,
  invalidInput,
  platformStopping,
  Refused,
  unauthenticated,
  unknownMember,
  unknownOperation,
} from "../errors.ts";
import { sandboxPolicy } from "../frame.ts";
import { isPlainPath } from "../http/guard.ts";
import { Keys } from "../keys.ts";
import { maxOpenTotal, originFor, Settings } from "../settings.ts";
import { Members } from "../members.ts";
import { remoteAddress } from "../remote.ts";
import { type EventConnection, Hub } from "./hub.ts";
import { openLimits } from "./limits.ts";
import { AgentTokens, labelProblem } from "../tokens.ts";

export interface FrontDoorShape {
  /** Serves these routes on `server`, and closes what they hold when the server closes. */
  readonly install: (server: Server) => void;
  /**
   * Calls `end` as the server closes (at once if it has), for a request elsewhere that waits
   * (the shell's members, with `wait`): the server's close waits for every request in flight.
   * The function it returns forgets `end`.
   */
  readonly untilStop: (end: () => void) => () => void;
  /**
   * Who serves the raw routes of the platform's own API (`/raw/box/...`, box/box.ts): set once,
   * at start, before the server listens.
   */
  readonly serveOwn: (raw: BoxShape["raw"]) => void;
  /**
   * Who serves apps' git repositories (`/git/...`, the raw route `/raw/box/git/...` and the hook's
   * `/bb/git/hook`, git.ts): set once, at start, before the server listens.
   */
  readonly serveGit: (door: GitDoorShape) => void;
}

/** One published event (a JSON body, or one line of ndjson) may be at most this many bytes. */
export const maxEventBytes = 64 * 1024;
/**
 * What one start of a backend may publish before the platform routes calls to it (page 3), held
 * in one queue in the order it arrived: at most this many events, bytes, and requests waiting.
 */
export const maxHeldEvents = 1000;
export const maxHeldBytes = 4 * 1024 * 1024;
export const maxHeldRequests = 100;

/** What one sign-in may hold open at once. */
export const maxEventConnections = 20;
export const maxRawConnections = 100;
/** A backend has this long to answer a WebSocket upgrade. */
const backendHandshakeMs = 10_000;
/** A refused request body is read and dropped for this long, so the refusal arrives whole. */
const drainMs = 5000;

/**
 * Open routes (docs/protocol/3-live.md, "Open routes"): what one remote address may do (how many
 * it may hold open at once is a setting, `BB_BOX_OPEN_PER_ADDRESS`, 50 unless set)...
 */
export const openBurst = 200;
export const openRefillPerSecond = 20;
/**
 * ...and every address together: so many open at once (each takes two of the platform's file
 * descriptors, and members must always have theirs; `maxOpenTotal`, in settings.ts, 256), and
 * so many addresses remembered.
 */
export { maxOpenTotal };
export const maxOpenAddresses = 10_000;
/**
 * An open route's body is limited by its manifest entry (apps.ts: 1 MB unless it says more, 64 MB
 * at most). One that may be larger than 1 MB has an idle limit (`bodyMs` with no byte) and
 * `settings.largeBodyMs` in all (ten minutes), in place of `bodyMs` for the whole of it: an
 * upload on a slow link takes minutes. The same in all also covers the backend: it must have
 * taken the body and begun to answer by then.
 */

/** A limit as a person reads it, exactly: "25 MB", "1536 KB", "1000 bytes". */
export const sizeOf = (bytes: number) =>
  bytes % (1024 * 1024) === 0
    ? `${bytes / (1024 * 1024)} MB`
    : bytes % 1024 === 0
      ? `${bytes / 1024} KB`
      : `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
/** Every answer on an open route carries the frame's sandbox, beside any the backend's policy. */
export const openSandbox = sandboxPolicy;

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
const notPassed = new Set([
  "authorization",
  "cookie",
  "host",
  "bb-caller",
  "expect",
  remoteAddressHeader,
]);
/** On an open route `Authorization` does go through: the app checks its own tokens. */
const notPassedOpen = new Set([
  "cookie",
  "host",
  "bb-caller",
  "expect",
  remoteAddressHeader,
]);
/**
 * Answer headers that would change how a browser treats the platform's whole address, never
 * passed from a backend (on an open route, only `openKept` is passed at all).
 */
const originWide = new Set([
  "set-cookie",
  "clear-site-data",
  "strict-transport-security",
  "alt-svc",
  "nel",
  "report-to",
  "reporting-endpoints",
  "service-worker-allowed",
  // Read by a proxy in front of the platform, which would serve a file of its own choosing.
  "x-accel-redirect",
  "x-sendfile",
  "x-lighttpd-send-file",
]);
/**
 * The backend's answer headers an open route passes: what media, caching, a redirect and an
 * app's own sign-in need. Nothing else, so that a header a browser or a proxy acts on for the
 * whole address never passes because nobody thought of it (page 3; the list may grow).
 */
const openKept = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "content-disposition",
  "content-language",
  "content-range",
  "accept-ranges",
  "cache-control",
  "etag",
  "last-modified",
  "expires",
  "vary",
  "location",
  "retry-after",
  "www-authenticate",
  "x-robots-tag",
  "x-frame-options",
  "x-request-id",
]);

/**
 * Whether a `WWW-Authenticate` is a well-formed list of `Bearer` challenges and nothing else.
 * Any other scheme (`Basic`, `Digest`, `Negotiate`) makes the browser ask for a password in a
 * dialog of its own, on the platform's name; anything that is not a list of challenges at all
 * might be read as one by some browser, so it is dropped too. A challenge is its scheme, then a
 * token68 or `name=value` parameters (quoted values may hold commas), each after a comma.
 */
const onlyBearer = (value: string | string[]) =>
  (Array.isArray(value) ? value : [value]).every((one) => {
    const token = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
    const param = `${token}\\s*=\\s*(?:${token}|"")`;
    const parts = one
      .replace(/"(?:[^"\\]|\\.)*"/g, '""')
      .split(",")
      .map((part) => part.trim());
    let inChallenge = false;
    for (const part of parts) {
      // An empty element of the list is allowed, and says nothing.
      if (part === "") continue;
      const challenge = new RegExp(
        `^(${token})(?:\\s+(?:[A-Za-z0-9._~+/-]+=*|${param}))?$`,
      ).exec(part);
      if (challenge !== null) {
        if (challenge[1]!.toLowerCase() !== "bearer") return false;
        inChallenge = true;
      } else if (!inChallenge || !new RegExp(`^${param}$`).test(part))
        return false;
    }
    return inChallenge;
  });

/**
 * Requests to an open route whose manifest entry says `crossOrigin` (page 3, "Open routes"),
 * marked as they arrive, so that every answer to one, the platform's own refusals included, is
 * readable by a page of any origin. Without credentials: no `Access-Control-Allow-Credentials`
 * ever, and none of the backend's `Access-Control-*` (they are not in `openKept`).
 */
const crossOriginRequests = new WeakSet<IncomingMessage>();
const openCors = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers":
    "Content-Length, Content-Range, Content-Disposition, Retry-After",
};
/** The platform's answer to a preflight on such a route; the backend never sees it. */
const openPreflight = {
  "access-control-allow-methods": "GET, HEAD, POST",
  "access-control-allow-headers": "Content-Type, Range",
  "access-control-max-age": "7200",
};

/** The headers of an answer on an open route: the backend's that may pass, and the platform's. */
const openAnswerHeaders = (
  headers: IncomingHttpHeaders,
  status: number,
  crossOrigin = false,
) => {
  const result: Record<string, string | string[]> = {};
  // What the backend's `Connection` names is for the hop to the platform only.
  const hop = hopHeaders(headers.connection);
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || hop.has(name)) continue;
    if (name === "www-authenticate" && !onlyBearer(value)) continue;
    if (openKept.has(name)) result[name] = value;
  }
  // A browser applies every policy it is given: the backend's can only make it stricter. (One
  // its `Connection` names was for the platform only.)
  const policy = hop.has("content-security-policy")
    ? undefined
    : headers["content-security-policy"];
  result["content-security-policy"] = [
    ...(policy === undefined ? [] : Array.isArray(policy) ? policy : [policy]),
    openSandbox,
  ];
  result["x-content-type-options"] = "nosniff";
  if (
    result["content-type"] === undefined &&
    status !== 204 &&
    status !== 304
  ) {
    result["content-type"] = "application/octet-stream";
  }
  result["cache-control"] ??= "no-store";
  if (crossOrigin) Object.assign(result, openCors);
  return result;
};

/**
 * The platform's own answer on an open route, with the open route's headers: readable across
 * origins only on a route that says `crossOrigin`.
 */
const refuseOpen = (
  response: ServerResponse,
  error: Refused,
  headers: Record<string, string> = {},
) => {
  if (response.headersSent) return void response.destroy();
  response.writeHead(error.status, {
    ...openAnswerHeaders(
      {},
      error.status,
      crossOriginRequests.has(response.req),
    ),
    ...headers,
    "content-type": "application/json",
  });
  response.end(
    JSON.stringify({
      error: { name: error.name, message: error.message, from: "platform" },
    }),
  );
};

const tooManyRequests = () =>
  new Refused({
    status: 429,
    name: "TooManyRequests",
    message: "Too many requests from this address. Try again in a moment.",
  });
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
  for (const value of Array.isArray(connection)
    ? connection
    : [connection ?? ""]) {
    for (const name of value.split(",")) names.add(name.trim().toLowerCase());
  }
  return names;
};

const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;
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
  response.writeHead(status, {
    ...cors,
    ...headers,
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
};
const refuse = (response: ServerResponse, error: Refused) =>
  send(response, error.status, {
    error: { name: error.name, message: error.message, from: "platform" },
  });
/** What a request is answered once the platform has begun to stop. */
/**
 * Refuses a request whose body may still be coming: the rest is read and dropped for a while,
 * so that the refusal reaches the sender whole, and then the connection is closed.
 */
const refuseAndDrain = (
  request: IncomingMessage,
  response: ServerResponse,
  error: Refused,
  answer: (response: ServerResponse, error: Refused) => void = refuse,
) => {
  answer(response, error);
  request.resume();
  if (request.complete) return;
  const stop = setTimeout(() => request.destroy(), drainMs);
  stop.unref();
  request.once("close", () => clearTimeout(stop));
};

/** How long a refused upgrade's socket is given to take the refusal before it is cut. */
const refusedCloseMs = 1000;

/**
 * Refuses an upgrade on the raw socket, with the status of page 2, and closes it whole: what
 * the caller still sends is read and dropped, and the socket is cut if the caller does not close
 * its side in time. Anything held for the socket is given back on its `close`, which a caller
 * that never closes would otherwise put off for good.
 */
const refuseUpgrade = (
  socket: Duplex,
  error: Refused,
  from: "platform" | "app" = "platform",
  headers: Record<string, string> = {},
) => {
  const body = JSON.stringify({
    error: { name: error.name, message: error.message, from },
  });
  if (!socket.writable) return void socket.destroy();
  const lines = Object.entries(headers).map(
    ([name, value]) => `${name}: ${value}\r\n`,
  );
  socket.resume();
  const cut = setTimeout(() => socket.destroy(), refusedCloseMs);
  cut.unref();
  socket.once("close", () => clearTimeout(cut));
  socket.end(
    `HTTP/1.1 ${error.status} ${error.name}\r\nContent-Type: application/json\r\n${lines.join("")}` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
};

/** Refuses an upgrade on an open route, dressed as every answer there is (page 3). */
const refuseOpenUpgrade = (
  socket: Duplex,
  error: Refused,
  from: "platform" | "app" = "platform",
) =>
  refuseUpgrade(socket, error, from, {
    "Content-Security-Policy": openSandbox,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    ...(error.status === 429 ? { "Retry-After": "1" } : {}),
  });

/**
 * The words of a header's value, any of which a lenient server might take for a token: split at
 * spaces, commas, semicolons, `=` and quotes. For finding the platform's tokens to strip, never
 * for signing anyone in (that is `bearer`, in callers.ts, which takes only `Bearer <token>`).
 */
const wordsOf = (value: string) =>
  value.split(/[\s,;="']+/).filter((word) => word !== "");

/** Whether a request is for an open route: `/open/...`. */
const isOpenPath = (request: IncomingMessage) =>
  /^\/open(\/|\?|$)/.test(request.url ?? "");

const tooManyConnections = (what: string, holder = "This sign-in") =>
  new Refused({
    status: 429,
    name: "TooManyConnections",
    message: `${holder} already holds as many ${what} as it may.`,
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

/**
 * Ends a request that failed inside the platform: a 500 if nothing was sent (an open route's
 * own, on an open route), else cut off.
 */
const failRequest = (request: IncomingMessage, response: ServerResponse) => {
  if (response.headersSent) {
    response.destroy();
    request.destroy();
    return;
  }
  if (isOpenPath(request)) {
    refuseOpen(
      response,
      new Refused({
        status: 500,
        name: "Failed",
        message: "Something went wrong here.",
      }),
      { connection: "close" },
    );
    request.resume();
    return;
  }
  send(
    response,
    500,
    {
      error: {
        name: "Failed",
        message: "Something went wrong here.",
        from: "platform",
      },
    },
    { connection: "close" },
  );
  request.resume();
};

export type Handlers = {
  /** Called first for every request, before anything may answer it. */
  readonly mark?: (request: IncomingMessage) => void;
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
  const emit = server.emit.bind(server) as (
    event: string,
    ...args: unknown[]
  ) => boolean;
  // Node answers an `Expect` it cannot meet itself unless someone listens: answered below.
  server.on("checkExpectation", noop);
  server.emit = ((event: string, ...args: unknown[]) => {
    if (event === "checkExpectation") {
      const request = args[0] as IncomingMessage;
      const response = args[1] as ServerResponse;
      request.on("error", noop);
      response.on("error", noop);
      shield(noop)(() => handlers.mark?.(request))();
      const failed = new Refused({
        status: 417,
        name: "ExpectationFailed",
        message: "The platform does not meet the expectation this request has.",
      });
      refuseAndDrain(
        request,
        response,
        failed,
        isOpenPath(request) ? refuseOpen : refuse,
      );
      return true;
    }
    if (event === "request" || event === "checkContinue") {
      const request = args[0] as IncomingMessage;
      const response = args[1] as ServerResponse;
      const safe = shield(() => failRequest(request, response));
      let handled: boolean;
      try {
        handlers.mark?.(request);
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
      safe(() =>
        handlers.upgrade(
          args[0] as IncomingMessage,
          socket,
          args[2] as Buffer,
          safe,
        ),
      )();
      return true;
    }
    return emit(event, ...args);
  }) as typeof server.emit;
};

export class FrontDoor extends Context.Service<FrontDoor, FrontDoorShape>()(
  "bb-box/FrontDoor",
) {
  static readonly layer = Layer.effect(
    FrontDoor,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const { bodyMs, publishIdleMs } = settings;
      const callers = yield* Callers;
      const apps = yield* Apps;
      const backends = yield* Backends;
      const hub = yield* Hub;
      const access = yield* Access;
      const members = yield* Members;
      const keys = yield* Keys;
      const tokens = yield* AgentTokens;
      /** Requests waiting for a change (`/bb/members/removed` with `wait`, say), ended at the stop. */
      const waiting = new Set<() => void>();
      let closed = false;
      const publishing = new Set<IncomingMessage>();

      /** A publish request with items in, or waiting on, a start's held queue. */
      type Holder = {
        position?: string;
        readonly settle: (routed: boolean) => void;
      };
      /** One start's queue of what it published before it was routed (page 3). */
      type Held = {
        done: boolean;
        bytes: number;
        readonly items: Array<{
          readonly address: string;
          readonly event: Record<string, unknown>;
          readonly holder: Holder;
        }>;
        readonly holders: Set<Holder>;
      };
      /** By the start's `whenRouted`, which is one promise for each start. */
      const heldQueues = new WeakMap<Promise<boolean>, Held>();
      /**
       * The start's queue. When the start is routed its items are published in the order they
       * came, across requests; if it ends first they are dropped. Either way every holder is
       * settled and the queue let go.
       */
      const heldFor = (routed: Promise<boolean>): Held => {
        const known = heldQueues.get(routed);
        if (known !== undefined) return known;
        const held: Held = {
          done: false,
          bytes: 0,
          items: [],
          holders: new Set(),
        };
        heldQueues.set(routed, held);
        void routed.then((yes) => {
          held.done = true;
          heldQueues.delete(routed);
          const items = held.items.splice(0);
          held.bytes = 0;
          if (yes) {
            for (const item of items) {
              try {
                item.holder.position = hub.publish(item.address, item.event);
              } catch (error) {
                console.error("A held event could not be published:", error);
              }
            }
          }
          const holders = [...held.holders];
          held.holders.clear();
          for (const holder of holders) holder.settle(yes);
        });
        return held;
      };

      // ---- A backend's life, told to frames (page 3, "A backend's state") ----------------

      /** The APIs an app's frames may call: those it uses (every API, with `*`), and its own. */
      const usedApis = (appId: string) => {
        // A person's own token comes through `box`, and reaches every API (callers.ts).
        const app = reachOf(appId, apps.byId);
        if (app === undefined) return new Set<string>();
        return new Set(
          usableServers(app, apps.all).map((server) => server.api!.name),
        );
      };
      /** What a frame is told of the backend that serves one API. */
      const backendEvent = (server: App) => ({
        type: "backend",
        api: server.api!.name,
        ...backends.state(server.id),
      });
      /** The apps whose backend serves an API, as the set is now. */
      const servers = () =>
        apps.all.filter(
          (app) => app.api !== undefined && app.backend !== undefined,
        );
      /** Event connections backends hold, following topics as themselves, by app. */
      const appConnections = new Map<string, Set<EventConnection>>();
      /** Ends those of a start of the backend that is over. */
      const endAppConnections = (appId: string, all = false) => {
        for (const connection of appConnections.get(appId) ?? []) {
          if (
            all ||
            backends.appForToken(connection.appToken ?? "")?.id !== appId
          ) {
            connection.close();
          }
        }
      };
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const appId of appConnections.keys())
            endAppConnections(appId, true);
        }),
      );
      const unlisten = backends.onChange((appId) => {
        endAppConnections(appId);
        const server = servers().find((app) => app.id === appId);
        if (server === undefined) return;
        hub.tell(
          (connection) => usedApis(connection.appId).has(server.api!.name),
          backendEvent(server),
        );
      });
      yield* Effect.addFinalizer(() => Effect.sync(unlisten));
      // An app removed: what its frames hold open ends (the shell closes them too), and so do
      // its backend's own connections. Its frame tokens are refused from now on (callers.ts).
      const unlistenApps = apps.onChange((change) => {
        if (change.kind !== "removed") return;
        const reason = {
          name: "NotFound",
          message: `${change.app.name} was removed from this workspace.`,
        };
        hub.closeWhere(
          (connection) => connection.appId === change.app.id,
          reason,
        );
        endAppConnections(change.app.id, true);
      });
      yield* Effect.addFinalizer(() => Effect.sync(unlistenApps));
      // Every start's end, routed or not: its event connections end with it.
      const unlistenEnded = backends.onEnded((appId) =>
        endAppConnections(appId),
      );
      yield* Effect.addFinalizer(() => Effect.sync(unlistenEnded));

      /** Which of these routes a request is for, if any. */
      const route = (request: IncomingMessage) => {
        const path = (request.url ?? "").split("?")[0]!;
        if (path === "/bb/publish") return { kind: "publish" as const };
        if (path === "/bb/revoke") return { kind: "revoke" as const };
        if (path === "/bb/token") return { kind: "token" as const };
        if (path === "/bb/token/revoke")
          return { kind: "tokenRevoke" as const };
        if (path === "/bb/members") return { kind: "members" as const };
        if (path === "/bb/members/removed") return { kind: "removed" as const };
        if (path === "/bb/members/joined") return { kind: "joined" as const };
        if (path === "/bb/git/hook") return { kind: "gitHook" as const };
        const git = /^\/git(\/.*)$/.exec(path);
        if (git !== null) return { kind: "git" as const, rest: git[1]! };
        const open = /^\/open(\/.*)$/.exec(path);
        if (open !== null) return { kind: "open" as const, rest: open[1]! };
        const match = /^\/api\/w\/([^/]+)\/(events|raw)(\/.*)?$/.exec(path);
        if (match === null) return undefined;
        if (match[2] === "events")
          return match[3] === undefined
            ? { kind: "events" as const, ws: match[1]! }
            : undefined;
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
        caller: MemberCaller,
        kind: "events" | "raw",
        close: (why: "ended" | "stopping") => void,
      ) => {
        const forget = access.track({
          memberId: caller.member.id,
          sessionId: caller.sessionId,
          kind,
          close,
        });
        if (callers.sessionAlive(caller.sessionId, caller.member.id))
          return forget;
        forget();
        return unauthenticated(
          caller.via !== "browser"
            ? "This token has ended."
            : "The sign-in this token came from has ended.",
        );
      };

      /**
       * The body deadline: a request whose body has not all arrived in time is cut off, with a
       * 408 if nothing of its answer has gone yet (an open route's own, on an open route), and
       * without one if it has: never a second status on an answer already started.
       */
      const deadline = (
        request: IncomingMessage,
        response: ServerResponse,
        safe: ReturnType<typeof shield>,
        large: boolean | "idle" = false,
      ) => {
        if (request.complete) return;
        const cut = safe(() => {
          if (request.complete || request.socket.destroyed) return;
          if (response.headersSent) {
            response.destroy();
            request.destroy();
            return;
          }
          if (large === "idle") {
            // An app's archive (http/shell.ts, or the platform's own `/raw/box/install`): the
            // sentence, and the install it was for cleans
            // up what it had unpacked once its body ends here.
            const body = JSON.stringify({
              error: {
                name: "TimedOut",
                message: `Nothing more of the archive arrived for ${bodyMs / 1000} seconds. Nothing was installed.`,
                from: "platform",
              },
            });
            request.socket.end(
              `HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
            );
            request.socket.destroySoon();
            request.destroy();
            return;
          }
          if (isOpenPath(request)) {
            refuseOpen(
              response,
              new Refused({
                status: 408,
                name: "TimedOut",
                message: "The body did not arrive in time.",
              }),
              { connection: "close" },
            );
            request.socket.destroySoon();
            return;
          }
          request.socket.end(
            "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
          );
          request.socket.destroySoon();
        });
        // The whole body within `bodyMs`; a large one, a byte every `bodyMs` and all of it
        // within `largeBodyMs`; an app's archive, a byte every `bodyMs` however long it takes
        // (an install has no limit of size, docs/installing-apps.md).
        const timer =
          large === "idle"
            ? undefined
            : setTimeout(cut, large ? settings.largeBodyMs : bodyMs);
        timer?.unref();
        let idle: NodeJS.Timeout | undefined;
        let watch: NodeJS.Timeout | undefined;
        if (large === "idle") {
          // Its route reads the body only once it has checked who asks: a `data` listener here
          // would let what arrives meanwhile go by unread. The connection's own count of bytes
          // says whether anything still arrives.
          let seen = request.socket.bytesRead;
          let quietSince = Date.now();
          watch = setInterval(
            () => {
              const now = request.socket.bytesRead;
              if (now !== seen) {
                seen = now;
                quietSince = Date.now();
              } else if (Date.now() - quietSince >= bodyMs) {
                clearInterval(watch);
                cut();
              }
            },
            Math.min(1000, bodyMs / 4),
          );
          watch.unref();
        } else if (large) {
          const quiet = () => {
            clearTimeout(idle);
            idle = setTimeout(cut, bodyMs);
            idle.unref();
          };
          quiet();
          request.on("data", quiet);
        }
        const done = () => {
          clearTimeout(timer);
          clearTimeout(idle);
          clearInterval(watch);
        };
        request.once("end", done);
        request.once("close", done);
      };

      // ---- Publishing -------------------------------------------------------------------

      /**
       * The app whose backend is calling the platform (`/bb/...`): only on the address backends
       * are given, never through a proxy or another name, and with its `BB_APP_TOKEN`.
       */
      const backendCaller = (
        request: IncomingMessage,
        method: string,
        what: string,
      ) => {
        const loopback = `127.0.0.1:${settings.port}`;
        if (
          request.method !== method ||
          request.headers.host !== loopback ||
          request.headers["x-forwarded-for"] !== undefined ||
          request.headers["forwarded"] !== undefined
        ) {
          return forbidden(
            `${what} only with ${method} on http://${loopback}.`,
          );
        }
        const app = backends.appForToken(
          bearer(one(request.headers.authorization)) ?? "",
        );
        if (app === undefined)
          return unauthenticated(`${what} with this backend's BB_APP_TOKEN.`);
        return app;
      };

      /** A backend's small JSON body (64 KB at most), or the refusal that answers it. */
      const smallJson = (
        request: IncomingMessage,
        safe: ReturnType<typeof shield>,
        then: (body: Record<string, unknown> | Refused) => void,
      ) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let over = false;
        request.on(
          "data",
          safe((chunk: Buffer) => {
            size += chunk.length;
            if (size > maxEventBytes) over = true;
            else chunks.push(chunk);
          }),
        );
        request.on(
          "end",
          safe(() => {
            if (over)
              return then(invalidInput("The body is larger than 64 KB."));
            let body: unknown;
            try {
              body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            } catch {
              return then(invalidInput("The body must be JSON."));
            }
            if (
              typeof body !== "object" ||
              body === null ||
              Array.isArray(body)
            ) {
              return then(invalidInput("The body must be a JSON object."));
            }
            then(body as Record<string, unknown>);
          }),
        );
      };

      // ---- Tokens that act as a person, for backends (tokens.ts) ------------------------------

      /**
       * `POST /bb/token` `{ member, label }`: a token for that member, through the calling app,
       * answered `{ token, expiresAt }`. `POST /bb/token/revoke` `{ label }`: every token the
       * calling app gave with that label ends, answered `{ revoked }` (how many still held).
       */
      const agentToken = (
        request: IncomingMessage,
        response: ServerResponse,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
        kind: "token" | "tokenRevoke",
      ) => {
        const app = backendCaller(
          request,
          "POST",
          kind === "token" ? "Ask for a token" : "Revoke tokens",
        );
        if (app instanceof Refused)
          return refuseAndDrain(request, response, app);
        proceed();
        smallJson(request, safe, (body) => {
          if (body instanceof Refused) return refuse(response, body);
          const label = labelProblem(body["label"]);
          if (label !== undefined) return refuse(response, invalidInput(label));
          if (kind === "tokenRevoke") {
            return send(response, 200, {
              revoked: tokens.revoke(app.id, body["label"] as string),
            });
          }
          const id = body["member"];
          if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(id))
            return refuse(
              response,
              invalidInput("member must be a member's id."),
            );
          if (access.revoking(id) || members.byId(id) === undefined) {
            return refuse(
              response,
              unknownMember(`There is no member ${id} in this workspace.`),
            );
          }
          send(
            response,
            200,
            tokens.issue(app.id, id, body["label"] as string),
          );
        });
      };

      // ---- The members, for backends --------------------------------------------------------

      const membersList = (
        request: IncomingMessage,
        response: ServerResponse,
      ) => {
        const app = backendCaller(request, "GET", "Ask for the members");
        if (app instanceof Refused)
          return refuseAndDrain(request, response, app);
        request.resume();
        send(response, 200, {
          members: members
            .list()
            .map(({ id, name, email, role }) => ({ id, name, email, role })),
        });
      };

      /** Removals after a cursor, waiting up to `wait` seconds (25 at most) for one. */
      /** `/bb/members/removed` and `/bb/members/joined`: a page of either, from a cursor. */
      const memberChanges = (
        request: IncomingMessage,
        response: ServerResponse,
        safe: ReturnType<typeof shield>,
        kind: "removed" | "joined",
      ) => {
        const app = backendCaller(
          request,
          "GET",
          kind === "removed" ? "Ask for removals" : "Ask who joined",
        );
        if (app instanceof Refused)
          return refuseAndDrain(request, response, app);
        request.resume();
        const query = new URL(request.url ?? "/", "http://platform")
          .searchParams;
        const after = query.get("after") ?? "0";
        const wait = query.get("wait") ?? "0";
        // Read once: a page now, or, if there is none and the backend will wait, after the next.
        const read = ():
          | { readonly removed: ReadonlyArray<unknown> }
          | { readonly joined: ReadonlyArray<unknown> }
          | undefined =>
          kind === "removed"
            ? members.removedSince(after)
            : members.joinedSince(after);
        const now = read();
        if (now === undefined || !/^\d{1,3}$/.test(wait)) {
          return refuse(
            response,
            invalidInput(
              "`after` must be a cursor the platform gave, and `wait` seconds.",
            ),
          );
        }
        const answer = (page = read()) => send(response, 200, page);
        const some =
          "removed" in now ? now.removed.length > 0 : now.joined.length > 0;
        if (some || wait === "0") return answer(now);
        let done = false;
        const finish = (how: "answered" | "stopping" | "gone") => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          stop();
          waiting.delete(end);
          if (how === "answered") return answer();
          if (how === "gone") return void response.destroy();
          // At the stop the backend is told so, as a request taken after it would be, rather
          // than having its connection cut: app-kit then knows not to report it as a failure.
          response.shouldKeepAlive = false;
          refuse(response, platformStopping());
        };
        const end = () => finish("stopping");
        const stop = (
          kind === "removed" ? members.onRemoved : members.onJoined
        )(safe(() => finish("answered")));
        const timer = setTimeout(
          safe(() => finish("answered")),
          Math.min(Number(wait), 25) * 1000,
        );
        waiting.add(end);
        response.on("close", () => finish("gone"));
      };

      // ---- Ending subscriptions ------------------------------------------------------------

      const revoke = (
        request: IncomingMessage,
        response: ServerResponse,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        const app = backendCaller(request, "POST", "End subscriptions");
        if (app instanceof Refused)
          return refuseAndDrain(request, response, app);
        proceed();
        smallJson(request, safe, (body) => {
          if (body instanceof Refused) return refuse(response, body);
          const { topic, key, member, message } = body;
          const api = app.api;
          const declared =
            api !== undefined &&
            typeof topic === "string" &&
            Object.hasOwn(api.topics, topic)
              ? api.topics[topic]!
              : undefined;
          if (api === undefined || declared === undefined) {
            return refuse(
              response,
              unknownOperation(
                `${app.name}'s API has no topic named ${JSON.stringify(topic)}.`,
              ),
            );
          }
          if (
            declared.keyed
              ? typeof key !== "string" || !keyPattern.test(key)
              : key !== undefined
          ) {
            return refuse(
              response,
              invalidInput(
                declared.keyed
                  ? `${topic} needs a key of letters, digits and ._~-.`
                  : `${topic} takes no key.`,
              ),
            );
          }
          if (
            member !== undefined &&
            (typeof member !== "string" || member === "")
          ) {
            return refuse(
              response,
              invalidInput("`member` must be a member's id, if given."),
            );
          }
          if (
            message !== undefined &&
            (typeof message !== "string" || message.length > 200)
          ) {
            return refuse(
              response,
              invalidInput(
                "`message` must be a sentence of at most 200 characters.",
              ),
            );
          }
          const ended = hub.end(
            `${api.name}/${topic}${declared.keyed ? `/${key}` : ""}`,
            member,
            {
              name: "Forbidden",
              message:
                (message as string | undefined) ||
                "Your access to this has ended.",
            },
          );
          send(response, 200, { ended });
        });
      };

      // ---- Publishing -------------------------------------------------------------------

      const publish = (
        request: IncomingMessage,
        response: ServerResponse,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        const app = backendCaller(request, "POST", "Publish");
        if (app instanceof Refused)
          return refuseAndDrain(request, response, app);
        // Held until the platform routes calls to this start of the backend: a frame told to
        // read on its word would otherwise read from a backend it cannot reach yet.
        const routed = backends.whenRouted(
          bearer(one(request.headers.authorization)) ?? "",
        );
        if (app.api === undefined) {
          return refuseAndDrain(
            request,
            response,
            unknownOperation(`${app.name} serves no API, so it has no topics.`),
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
          if (typeof topic !== "string")
            return invalidInput("An item's topic must be a string.");
          const declared = Object.hasOwn(api.topics, topic)
            ? api.topics[topic]!
            : undefined;
          if (declared === undefined) {
            return unknownOperation(
              `${api.name} has no topic named ${JSON.stringify(topic)}.`,
            );
          }
          if (
            declared.keyed
              ? typeof key !== "string" || !keyPattern.test(key)
              : key !== undefined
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
        const ndjson = (request.headers["content-type"] ?? "").startsWith(
          "application/x-ndjson",
        );
        const decoder = new TextDecoder("utf-8", { fatal: true });
        /** Bytes of the item not ended yet. */
        let pending: Buffer[] = [];
        let pendingBytes = 0;
        let count = 0;
        let failed = false;
        let ended = false;
        let idle: NodeJS.Timeout | undefined;
        const queue = heldFor(routed);
        const answer = () => {
          if (failed || holder.position === undefined) return;
          send(
            response,
            200,
            ndjson
              ? { position: holder.position, count }
              : { position: holder.position },
          );
        };
        const holder: Holder = {
          settle: safe((yes: boolean) => {
            if (failed) return;
            if (!yes) {
              return fail(
                backendUnavailable(
                  `This start of ${app.name}'s backend ended before the platform routed calls to it.`,
                ),
              );
            }
            if (ended) answer();
          }),
        };
        const fail = (error: Refused) => {
          failed = true;
          clearTimeout(idle);
          pending = [];
          // What it published before this stays held, as a routed start's would stay published.
          queue.holders.delete(holder);
          refuseAndDrain(request, response, error);
        };
        if (!queue.done) {
          if (queue.holders.size >= maxHeldRequests) {
            return refuseAndDrain(
              request,
              response,
              backendUnavailable(
                `${app.name}'s backend is not routed yet, and ${maxHeldRequests} of its publishes are already waiting for it.`,
              ),
            );
          }
          queue.holders.add(holder);
        }
        const tooLarge = () =>
          fail(invalidInput("An event is larger than 64 KB."));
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
          if (queue.done) {
            count++;
            holder.position = hub.publish(target.address, target.event);
            return;
          }
          if (
            queue.items.length >= maxHeldEvents ||
            queue.bytes + bytes.length > maxHeldBytes
          ) {
            return fail(
              backendUnavailable(
                `${app.name}'s backend is not routed yet, and what it published meanwhile is already as much as is held for it (${maxHeldEvents} events or 4 MB).`,
              ),
            );
          }
          count++;
          queue.items.push({ ...target, holder });
          queue.bytes += bytes.length;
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
                if (pendingBytes + end - start > maxEventBytes)
                  return tooLarge();
                const line = Buffer.concat([
                  ...pending,
                  chunk.subarray(start, end),
                ]);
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
            if (count === 0) {
              queue.holders.delete(holder);
              return refuse(response, invalidInput("Nothing was published."));
            }
            ended = true;
            // Answered now, or once what it holds is published.
            if (!queue.holders.has(holder)) answer();
          }),
        );
        request.on("close", () => {
          publishing.delete(request);
          clearTimeout(idle);
        });
        // A request gone before its answer (its connection closed) lets go of its place among
        // those waiting; what it published stays held.
        response.on("close", () => {
          if (!response.writableFinished) queue.holders.delete(holder);
        });
      };

      // ---- The event connection ----------------------------------------------------------

      const events = (
        request: IncomingMessage,
        response: ServerResponse,
        ws: string,
      ) => {
        request.resume();
        if (request.method !== "POST")
          return refuse(response, unknownOperation("Open events with POST."));
        if (hasBody(request))
          return refuse(
            response,
            invalidInput("The event connection takes no body."),
          );
        const caller = callerOf(callers, backends.appForToken, settings.port, {
          authorization: one(request.headers.authorization),
          host: one(request.headers.host),
          forwarded:
            request.headers["x-forwarded-for"] !== undefined ||
            request.headers["forwarded"] !== undefined,
          member: one(request.headers["bb-member"]),
          asItself: true,
        });
        if (caller instanceof Refused) return refuse(response, caller);
        const wrongWorkspace = callers.workspace(ws);
        if (wrongWorkspace !== undefined)
          return refuse(response, wrongWorkspace);
        let connection: EventConnection | undefined;
        if (caller.via === "app") {
          // A backend following topics as itself: its connections end with its start.
          let held = appConnections.get(caller.appId);
          if (held === undefined)
            appConnections.set(caller.appId, (held = new Set()));
          const mine = [...held].filter(
            (other) => other.appToken === caller.appToken,
          );
          if (mine.length >= maxEventConnections) {
            return refuse(
              response,
              tooManyConnections(
                "event connections",
                "This start of the backend",
              ),
            );
          }
          const own = hub.open(
            response,
            {
              memberId: undefined,
              sessionId: undefined,
              appId: caller.appId,
              appToken: caller.appToken,
            },
            cors,
          );
          connection = own;
          held.add(own);
          response.on("close", () => held.delete(own));
          if (!caller.running()) own.close();
        } else {
          if (access.count(caller.sessionId, "events") >= maxEventConnections) {
            return refuse(response, tooManyConnections("event connections"));
          }
          const forget = register(caller, "events", (why) =>
            // Stopping: no `closed`, so the frame opens a new connection once the platform is
            // back.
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
            {
              memberId: caller.member.id,
              sessionId: caller.sessionId,
              appId: caller.appId,
            },
            cors,
          );
          response.on("close", forget);
        }
        // Where each backend this caller may call stands, after `open`; then each change.
        const used = usedApis(caller.appId);
        const opened = connection.id;
        for (const server of servers()) {
          if (used.has(server.api!.name))
            hub.tell((other) => other.id === opened, backendEvent(server));
        }
      };

      // ---- Raw routes ----------------------------------------------------------------------

      /** Checks 1, 2, 3, 4, 5 and 7 of page 2 for a raw route; there is no input check. */
      const rawTarget = (
        token: string | undefined,
        ws: string,
        rest: string,
      ) => {
        const caller = callers.fromToken(token);
        if (caller instanceof Refused) return caller;
        const wrongWorkspace = callers.workspace(ws);
        if (wrongWorkspace !== undefined) return wrongWorkspace;
        const match = /^\/([a-z0-9-]+)(\/.*)?$/.exec(rest);
        const server = match === null ? undefined : apps.byId(match[1]!);
        const path = match?.[2] ?? "";
        // 3: the route, by app id and the longest matching prefix.
        const found = (server?.api?.raw ?? [])
          .filter(
            (r: RawRoute) =>
              path === r.prefix || path.startsWith(`${r.prefix}/`),
          )
          .sort((a, b) => b.prefix.length - a.prefix.length)[0];
        if (server === undefined || found === undefined) {
          return unknownOperation("No app here has that raw route.");
        }
        const allowed = callers.mayUse(
          caller,
          server,
          found,
          `${server.id} raw ${found.prefix}`,
        );
        if (allowed instanceof Refused) return allowed;
        if (access.count(caller.sessionId, "raw") >= maxRawConnections) {
          return tooManyConnections("raw connections");
        }
        // The platform's own API: served here, in process (box/box.ts).
        if (server.id === boxAppId) return { caller, own: found.prefix };
        const port = backends.port(server.id);
        if (port === undefined)
          return backendUnavailable(`${server.name} is not running right now.`);
        return {
          caller,
          own: undefined,
          port,
          path: `/bb/raw${found.prefix}${path.slice(found.prefix.length)}`,
          token: callers.callerToken(server, caller, `raw:${found.prefix}`),
        };
      };

      /** Headers passed on: none that is hop-by-hop for this message, and none of `drop`. */
      const passHeaders = (
        headers: IncomingHttpHeaders,
        drop: ReadonlySet<string>,
      ) => {
        const hop = hopHeaders(headers.connection);
        const result: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(headers)) {
          if (value === undefined || drop.has(name) || hop.has(name)) continue;
          // Who `tailscale serve` says the person is: forgeable from this machine, and never
          // how a backend learns who is calling.
          if (name.startsWith("tailscale-")) continue;
          result[name] = value;
        }
        return result;
      };

      const queryOf = (request: IncomingMessage) =>
        (request.url ?? "").includes("?")
          ? `?${(request.url ?? "").split("?").slice(1).join("?")}`
          : "";

      /** Who serves the platform's own raw routes (box/box.ts), once it has said. */
      let own: BoxShape["raw"] | undefined;
      /** Who serves apps' git repositories (git.ts), once it has said. */
      let gitDoor: GitDoorShape | undefined;

      /**
       * A raw route of the platform's own API, served here: the caller was checked as for any
       * raw route, and what it holds open counts and ends as any raw response does. The body is
       * handed over as it arrives (an app's archive has no limit of size), and the work is called
       * off if the caller goes away before the answer.
       */
      const ownRaw = (
        request: IncomingMessage,
        response: ServerResponse,
        caller: MemberCaller,
        prefix: string,
        proceed: () => void,
      ) => {
        const stop = new AbortController();
        const close = () => {
          stop.abort();
          response.destroy();
        };
        const forget = register(caller, "raw", close);
        if (forget instanceof Refused) {
          request.resume();
          return refuse(response, forget);
        }
        response.on("close", () => {
          forget();
          if (!response.writableFinished) stop.abort();
        });
        if (own === undefined) {
          request.resume();
          return refuse(
            response,
            backendUnavailable("bb box's own API is not ready yet."),
          );
        }
        proceed();
        // Only an install reads a body; anything sent to another is read and dropped.
        if (prefix !== "/install") request.resume();
        void Effect.runPromiseExit(
          own(
            prefix,
            request.method ?? "GET",
            request as AsyncIterable<Uint8Array>,
            caller,
          ),
          { signal: stop.signal },
        ).then((exit) => {
          if (response.headersSent || response.destroyed) return;
          if (Exit.isSuccess(exit)) {
            const { status, type, body } = exit.value;
            response.writeHead(status, {
              ...cors,
              "content-type": type,
              "content-length": String(Buffer.byteLength(body)),
            });
            response.end(request.method === "HEAD" ? undefined : body);
            return;
          }
          const failed = exit.cause.reasons.find(
            (reason) => reason._tag === "Fail",
          );
          const error =
            failed !== undefined && failed.error instanceof Refused
              ? failed.error
              : new Refused({
                  status: 500,
                  name: "Failed",
                  message: "bb box could not do this.",
                });
          if (failed === undefined && !stop.signal.aborted)
            console.error("bb box's own raw route failed:", exit.cause);
          send(response, error.status, {
            error: {
              ...error.details,
              name: error.name,
              message: error.message,
              from: "platform",
            },
          });
        });
      };

      // Each request a raw or an open route passes to a backend goes on a connection of its
      // own, closed once answered, never one kept from an earlier request. A backend may close
      // a connection just after answering on it (one refusing an upload does, so the rest is
      // not sent), and a request sent on it meanwhile was cut and answered "The app's backend
      // did not answer." (test/backend-connections.test.ts). On the loopback a new connection
      // costs about 0.05 ms.
      const rawHttp = (
        request: IncomingMessage,
        response: ServerResponse,
        ws: string,
        rest: string,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        // app.bb.box's raw route /git: the git door, which makes the same checks itself.
        const git = /^\/box\/git(\/.*)?$/.exec(rest);
        if (git !== null && gitDoor !== undefined)
          return gitDoor.serve(request, response, git[1] ?? "", ws, proceed);
        const target = rawTarget(
          bearer(one(request.headers.authorization)),
          ws,
          rest,
        );
        if (target instanceof Refused) {
          request.resume();
          return refuse(response, target);
        }
        if (target.own !== undefined)
          return ownRaw(request, response, target.caller, target.own, proceed);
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
          // A connection of its own (see rawHttp).
          agent: false,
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
            // A backend cannot set cookies, or anything else for the platform's whole address.
            const headers = passHeaders(answer.headers, originWide);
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
              : refuse(
                  response,
                  backendUnavailable("The app's backend did not answer."),
                ),
          ),
        );
        request.pipe(upstream);
      };

      /** A WebSocket handshake as RFC 6455 has it: GET, a key, version 13, no body. */
      const handshakeProblem = (request: IncomingMessage) =>
        request.method !== "GET" ||
        (request.headers.upgrade ?? "").toLowerCase() !== "websocket" ||
        !/^[A-Za-z0-9+/]{22}==$/.test(
          one(request.headers["sec-websocket-key"]) ?? "",
        ) ||
        one(request.headers["sec-websocket-version"]) !== "13" ||
        hasBody(request);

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
        if (handshakeProblem(request) || !offered.includes("bb.v1")) {
          return refuseUpgrade(
            socket,
            invalidInput(
              'Open a WebSocket (GET, version 13) with the subprotocols "bb.v1" and "bb.token.<token>".',
            ),
          );
        }
        const token = offered
          .find((p) => p.startsWith("bb.token."))
          ?.slice("bb.token.".length);
        const target = rawTarget(token, ws, rest);
        if (target instanceof Refused) return refuseUpgrade(socket, target);
        if (target.own !== undefined) {
          return refuseUpgrade(
            socket,
            invalidInput("bb box's own raw routes take no WebSocket."),
          );
        }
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
        const lines = [
          `GET ${target.path}${queryOf(request)} HTTP/1.1`,
          `Host: 127.0.0.1:${target.port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Protocol: bb.v1",
          `BB-Caller: ${target.token}`,
        ];
        for (const [name, value] of Object.entries(
          passHeaders(
            request.headers,
            new Set([...notPassed, "sec-websocket-protocol"]),
          ),
        )) {
          for (const one of Array.isArray(value) ? value : [value])
            lines.push(`${name}: ${one}`);
        }
        backend = bridge(socket, head, safe, target.port, lines, (answer) =>
          acceptedHandshake(answer, (protocol) => protocol === "bb.v1"),
        );
      };

      /**
       * Sends an upgrade on to a backend and, once it accepts, passes the bytes both ways
       * unread. `accept` reads the backend's answer (without its blank line): the
       * `Sec-WebSocket-*` lines to send on in a 101 of the platform's making, or a refusal.
       */
      const bridge = (
        socket: Duplex,
        head: Buffer,
        safe: ReturnType<typeof shield>,
        port: number,
        lines: ReadonlyArray<string>,
        accept: (
          answer: string,
        ) => string[] | { refused: Refused; from: "app" } | undefined,
        refuseWith: typeof refuseUpgrade = refuseUpgrade,
      ) => {
        // Nothing from the caller goes on until the backend has accepted.
        socket.pause();
        const opened = connect(port, "127.0.0.1");
        /** Until the backend has accepted, a failure is answered; after, both sides close. */
        let piping = false;
        let settled = false;
        const refused = (
          error = backendFailed(
            "The app's backend did not accept the WebSocket.",
          ),
          from: "platform" | "app" = "platform",
        ) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          opened.destroy();
          refuseWith(socket, error, from);
        };
        const timer = setTimeout(
          safe(() => refused()),
          backendHandshakeMs,
        );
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
          const accepted = accept(answer.subarray(0, end).toString("latin1"));
          if (accepted === undefined) return refused();
          if (!Array.isArray(accepted))
            return refused(accepted.refused, accepted.from);
          settled = true;
          piping = true;
          clearTimeout(timer);
          // The caller gets a 101 of the platform's making, with the backend's accept key.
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
        opened.on("error", () => (piping ? socket.destroy() : refused()));
        opened.on("close", () => (piping ? socket.destroy() : refused()));
        return opened;
      };

      // ---- Open routes -----------------------------------------------------------------------

      /** Per remote address and in all: what is open, and each address's allowance. */
      const limits = openLimits({
        perAddress: settings.openPerAddress,
        burst: openBurst,
        refillPerSecond: openRefillPerSecond,
        total: maxOpenTotal,
        addresses: maxOpenAddresses,
      });
      /** Everything open routes hold open, ended when the platform stops. */
      const openHeld = new Set<{ destroy: () => void }>();
      const forgetQuiet = setInterval(limits.sweep, 60_000);
      forgetQuiet.unref();

      /**
       * The address a request comes from: the connection's; or, when a proxy on this machine is
       * in front and says so (`BB_BOX_TRUST_PROXY`), the last address of `X-Forwarded-For` on
       * a request from this machine, which is the one that proxy saw.
       */
      const remoteOf = (request: IncomingMessage) =>
        remoteAddress(
          request.socket.remoteAddress,
          one(request.headers["x-forwarded-for"]),
          settings.trustProxy,
        );

      /** Takes one request from the address's allowance; the function it returns gives back its place. */
      const admitOpen = (address: string): Refused | (() => void) =>
        limits.admit(address) ?? tooManyRequests();

      /**
       * Whether a token is the platform's, never an app's own: one this platform signed (a
       * frame's or a call's, expired or not) or a backend's `BB_APP_TOKEN`.
       */
      const platformToken = (token: string) =>
        keys.signedHere(token) || backends.appForToken(token) !== undefined;

      /**
       * What of a request's headers an open route passes on: as any route's, less the cookie,
       * an `Authorization` that holds a platform token however it is written, and on a request
       * that is not an upgrade any WebSocket header (an upgrade's offer is filtered in
       * `openUpgrade`); and who connected, as the limits count it (`remoteOf`), in a header of the
       * platform's own.
       */
      const openRequestHeaders = (
        request: IncomingMessage,
        upgrade: boolean,
      ) => {
        const headers = passHeaders(request.headers, notPassedOpen);
        headers[remoteAddressHeader] = remoteOf(request);
        if (wordsOf(one(headers["authorization"]) ?? "").some(platformToken)) {
          delete headers["authorization"];
        }
        if (!upgrade) {
          for (const name of Object.keys(headers)) {
            if (name.startsWith("sec-websocket-")) delete headers[name];
          }
        }
        return headers;
      };

      /** A path an open route refuses: an escaped `/`, `\\` or NUL, which a backend could decode. */
      const ambiguousPath = (request: IncomingMessage) =>
        /%(2f|5c|00)/i.test((request.url ?? "").split("?")[0]!)
          ? invalidInput(
              "An open route's path may not hold an escaped /, \\ or NUL.",
            )
          : undefined;

      /** The open route `/open/<app-id>/<prefix>/<rest>` is for: the longest prefix that fits. */
      const openRouteFor = (rest: string) => {
        const match = /^\/([a-z0-9-]+)(\/.*)?$/.exec(rest);
        const app = match === null ? undefined : apps.byId(match[1]!);
        const path = match?.[2] ?? "";
        return (app?.backend?.open ?? [])
          .filter(
            (route) =>
              path === route.prefix || path.startsWith(`${route.prefix}/`),
          )
          .sort((a, b) => b.prefix.length - a.prefix.length)[0];
      };

      /** The backend and its path for `/open/<app-id>/<prefix>/<rest>`: no caller, no checks. */
      const openTarget = (rest: string) => {
        const match = /^\/([a-z0-9-]+)(\/.*)?$/.exec(rest);
        const app = match === null ? undefined : apps.byId(match[1]!);
        const path = match?.[2] ?? "";
        const route = openRouteFor(rest);
        if (app === undefined || route === undefined) {
          return unknownOperation("No app here has that open route.");
        }
        const { prefix, maxBodyBytes } = route;
        const port = backends.port(app.id);
        if (port === undefined)
          return backendUnavailable(`${app.name} is not running right now.`);
        return {
          port,
          path: `/bb/open${prefix}${path.slice(prefix.length)}`,
          maxBodyBytes,
        };
      };

      /**
       * A preflight on a route that says `crossOrigin`: counted against the address's limits as
       * any request is, holding its place until its answer is written. It takes no body.
       */
      const preflight = (
        request: IncomingMessage,
        response: ServerResponse,
      ) => {
        const release = admitOpen(remoteOf(request));
        if (release instanceof Refused) {
          return refuseAndDrain(request, response, release, (to, error) =>
            refuseOpen(to, error, { "retry-after": "1" }),
          );
        }
        response.once("close", release);
        if (hasBody(request)) {
          return refuseAndDrain(
            request,
            response,
            invalidInput("A preflight takes no body."),
            refuseOpen,
          );
        }
        request.resume();
        response.writeHead(204, {
          ...openAnswerHeaders({}, 204, true),
          ...openPreflight,
        });
        response.end();
      };

      const openHttp = (
        request: IncomingMessage,
        response: ServerResponse,
        rest: string,
        proceed: () => void,
        safe: ReturnType<typeof shield>,
      ) => {
        const crossOrigin = crossOriginRequests.has(request);
        // A preflight on a route that says `crossOrigin` is the platform's to answer (page 3),
        // whether or not the backend is up, so that the page can then read why a request fails.
        if (crossOrigin && request.method === "OPTIONS") {
          const ambiguous = ambiguousPath(request);
          if (ambiguous !== undefined)
            return refuseAndDrain(request, response, ambiguous, refuseOpen);
          return preflight(request, response);
        }
        const target = ambiguousPath(request) ?? openTarget(rest);
        if (target instanceof Refused)
          return refuseAndDrain(request, response, target, refuseOpen);
        if (
          Number(request.headers["content-length"] ?? "0") > target.maxBodyBytes
        ) {
          return refuseAndDrain(
            request,
            response,
            invalidInput(
              `The body of a request to this open route may be at most ${sizeOf(target.maxBodyBytes)}.`,
            ),
            refuseOpen,
          );
        }
        const release = admitOpen(remoteOf(request));
        if (release instanceof Refused) {
          return refuseAndDrain(request, response, release, (to, error) =>
            refuseOpen(to, error, { "retry-after": "1" }),
          );
        }
        let upstream: ReturnType<typeof httpRequest> | undefined;
        const held = {
          destroy: () => {
            upstream?.destroy();
            response.destroy();
          },
        };
        openHeld.add(held);
        // The place is held until both ways are done: the answer, and the upload, which is done
        // once it is all written to the backend (not merely read from the caller) or cut.
        let uploadDone = false;
        let responseDone = false;
        const settle = () => {
          if (!uploadDone || !responseDone) return;
          openHeld.delete(held);
          release();
        };
        const uploaded = () => {
          uploadDone = true;
          settle();
        };
        response.on("close", () => {
          responseDone = true;
          if (!response.writableFinished) upstream?.destroy();
          // The answer is over with an upload still coming or still being written: it is stopped.
          if (!request.complete) request.destroy();
          if (!request.complete || upstream?.writableFinished !== true)
            upstream?.destroy();
          settle();
        });
        proceed();
        upstream = httpRequest({
          host: "127.0.0.1",
          port: target.port,
          // A connection of its own (see rawHttp).
          agent: false,
          method: request.method,
          path: target.path + queryOf(request),
          // No cookie, nothing that says who is signed in; `Authorization` is the app's own.
          headers: {
            ...openRequestHeaders(request, false),
            host: `127.0.0.1:${target.port}`,
          },
        });
        upstream.once("finish", uploaded);
        upstream.once("close", uploaded);
        // The backend's time to begin its answer; past it, the place is given back with the
        // platform's refusal, and the connection to the backend goes once that is out. On a
        // route that takes more than 1 MB, `largeBodyMs` from the start of the request to take
        // the body and begin (a body still arriving then is cut by `deadline`); on any other,
        // `openAnswerMs` once the request has all come, as a call's answer has.
        let answerBy: ReturnType<typeof setTimeout> | undefined;
        const answerWithin = (ms: number, words: string) => {
          answerBy = setTimeout(
            safe(() => {
              if (response.headersSent) return;
              response.once("close", () => upstream?.destroy());
              refuseOpen(response, backendUnavailable(words), {
                connection: "close",
              });
            }),
            ms,
          );
          answerBy.unref();
        };
        if (target.maxBodyBytes > defaultOpenBodyBytes) {
          answerWithin(
            settings.largeBodyMs,
            "The app's backend did not take the body and answer in time.",
          );
        } else {
          request.once("end", () => {
            if (!response.headersSent && !response.destroyed) {
              answerWithin(
                settings.openAnswerMs,
                "The app's backend did not answer in time.",
              );
            }
          });
        }
        response.once("close", () => clearTimeout(answerBy));
        upstream.on(
          "response",
          safe((answer: IncomingMessage) => {
            clearTimeout(answerBy);
            answer.on("error", held.destroy);
            const status = answer.statusCode ?? 502;
            response.writeHead(
              status,
              openAnswerHeaders(answer.headers, status, crossOrigin),
            );
            response.flushHeaders();
            answer.pipe(response);
          }),
        );
        upstream.on(
          "error",
          safe(() =>
            response.headersSent
              ? held.destroy()
              : refuseOpen(
                  response,
                  backendUnavailable("The app's backend did not answer."),
                ),
          ),
        );
        // A body that passes the limit as it streams is cut off.
        let bytes = 0;
        request.on(
          "data",
          safe((chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > target.maxBodyBytes) held.destroy();
          }),
        );
        request.pipe(upstream);
      };

      const openUpgrade = (
        request: IncomingMessage,
        socket: Duplex,
        head: Buffer,
        rest: string,
        safe: ReturnType<typeof shield>,
      ) => {
        if (handshakeProblem(request)) {
          return refuseOpenUpgrade(
            socket,
            invalidInput("Open a WebSocket (GET, version 13)."),
          );
        }
        const target = ambiguousPath(request) ?? openTarget(rest);
        if (target instanceof Refused) return refuseOpenUpgrade(socket, target);
        const release = admitOpen(remoteOf(request));
        if (release instanceof Refused)
          return refuseOpenUpgrade(socket, release);
        const passed = openRequestHeaders(request, true);
        // The platform's credential subprotocols (`bb.token.` is reserved) and any offer that is
        // a platform token itself are never offered on.
        const offered = (one(passed["sec-websocket-protocol"]) ?? "")
          .split(",")
          .map((p) => p.trim())
          .filter(
            (p) => p !== "" && !p.startsWith("bb.token.") && !platformToken(p),
          );
        delete passed["sec-websocket-protocol"];
        let backend: Socket | undefined;
        const held = { destroy: () => socket.destroy() };
        openHeld.add(held);
        socket.on("close", () => {
          openHeld.delete(held);
          release();
          backend?.destroy();
        });
        const lines = [
          `GET ${target.path}${queryOf(request)} HTTP/1.1`,
          `Host: 127.0.0.1:${target.port}`,
          "Connection: Upgrade",
          "Upgrade: websocket",
        ];
        if (offered.length > 0)
          lines.push(`Sec-WebSocket-Protocol: ${offered.join(", ")}`);
        for (const [name, value] of Object.entries(passed)) {
          for (const one of Array.isArray(value) ? value : [value])
            lines.push(`${name}: ${one}`);
        }
        backend = bridge(
          socket,
          head,
          safe,
          target.port,
          lines,
          (answer) => {
            // A 4xx is the app refusing the caller (a wrong token, say): it is told so.
            const status = /^HTTP\/1\.1 (4\d\d)(?: |$)/.exec(answer)?.[1];
            if (status !== undefined) {
              return {
                refused: new Refused({
                  status: Number(status),
                  name: "Refused",
                  message: "The app refused this connection.",
                }),
                from: "app",
              };
            }
            return acceptedHandshake(answer, (protocol) =>
              protocol === undefined ? true : offered.includes(protocol),
            );
          },
          refuseOpenUpgrade,
        );
      };

      const install = (server: Server) => {
        // Every connection, and how many requests are in flight on each: the platform's stop
        // ends those with none, which closing alone would wait for (one a backend has just
        // opened, its first request not yet sent, say).
        const connections = new Set<Socket>();
        const inFlight = new WeakMap<Socket, number>();
        /** Those that became a WebSocket: what closes them is theirs (the access, open routes). */
        const upgraded = new WeakSet<Duplex>();
        let stopping = false;
        server.on("connection", (socket: Socket) => {
          connections.add(socket);
          socket.once("close", () => connections.delete(socket));
        });
        takeEvents(server, {
          mark: (request) => {
            const target = route(request);
            if (
              target?.kind === "open" &&
              openRouteFor(target.rest)?.crossOrigin === true
            ) {
              crossOriginRequests.add(request);
            }
          },
          request: (event, request, response, safe) => {
            request.on("error", noop);
            response.on("error", noop);
            // A request on a connection kept from before the stop is not taken: a long wait
            // begun now (a backend's follow of the members, say) would hold the stop 20 s.
            if (stopping) {
              response.shouldKeepAlive = false;
              refuseAndDrain(
                request,
                response,
                platformStopping(),
                isOpenPath(request) ? refuseOpen : refuse,
              );
              return true;
            }
            const socket = request.socket;
            inFlight.set(socket, (inFlight.get(socket) ?? 0) + 1);
            response.once("close", () =>
              inFlight.set(socket, (inFlight.get(socket) ?? 1) - 1),
            );
            const target = route(request);
            const ndjsonPublish =
              target?.kind === "publish" &&
              (request.headers["content-type"] ?? "").startsWith(
                "application/x-ndjson",
              );
            // An open route that takes more than 1 MB is given longer for its body; an app's
            // archive (the shell's upload, http/shell.ts, and the platform's own raw route
            // /raw/box/install), as long as it keeps arriving.
            const large =
              request.method === "POST" &&
              ((request.url ?? "").split("?")[0] === "/shell/apps" ||
                target?.kind === "git" ||
                (target?.kind === "raw" &&
                  /^\/box\/(install|git)(\/|$)/.test(target.rest)))
                ? ("idle" as const)
                : target?.kind === "open" &&
                  (openRouteFor(target.rest)?.maxBodyBytes ?? 0) >
                    defaultOpenBodyBytes;
            if (!ndjsonPublish) deadline(request, response, safe, large);
            // Preflights under /api/ are answered by the router (http/api.ts); an open route's go
            // to its backend like any request, unless it says `crossOrigin` (openHttp).
            if (
              target === undefined ||
              (request.method === "OPTIONS" && target.kind !== "open")
            ) {
              return false;
            }
            const proceed =
              event === "checkContinue"
                ? () => response.writeContinue()
                : () => undefined;
            if (target.kind === "publish") {
              publish(request, response, proceed, safe);
              return true;
            }
            if (target.kind === "revoke") {
              revoke(request, response, proceed, safe);
              return true;
            }
            if (target.kind === "token" || target.kind === "tokenRevoke") {
              agentToken(request, response, proceed, safe, target.kind);
              return true;
            }
            if (target.kind === "members") {
              membersList(request, response);
              return true;
            }
            if (target.kind === "removed" || target.kind === "joined") {
              memberChanges(request, response, safe, target.kind);
              return true;
            }
            if (target.kind === "gitHook" || target.kind === "git") {
              const refused =
                target.kind === "git" ? guard(request) : undefined;
              if (gitDoor === undefined || refused !== undefined) {
                request.resume();
                refuse(
                  response,
                  refused ??
                    backendUnavailable("bb box's git is not ready yet."),
                );
              } else if (target.kind === "gitHook") {
                gitDoor.hook(request, response);
              } else {
                gitDoor.serve(
                  request,
                  response,
                  target.rest,
                  undefined,
                  proceed,
                );
              }
              return true;
            }
            const refused = guard(request);
            if (refused !== undefined) {
              request.resume();
              if (target.kind === "open") refuseOpen(response, refused);
              else refuse(response, refused);
            } else if (target.kind === "open") {
              openHttp(request, response, target.rest, proceed, safe);
            } else if (target.kind === "events") {
              events(request, response, target.ws);
            } else {
              rawHttp(request, response, target.ws, target.rest, proceed, safe);
            }
            return true;
          },
          upgrade: (request, socket, head, safe) => {
            upgraded.add(socket);
            const target = route(request);
            const refused = guard(request);
            if (refused !== undefined) {
              return target?.kind === "open"
                ? refuseOpenUpgrade(socket, refused)
                : refuseUpgrade(socket, refused);
            }
            if (target?.kind === "open")
              return openUpgrade(request, socket, head, target.rest, safe);
            // Nothing else here takes an upgrade, so Effect's router never sees one.
            if (target?.kind !== "raw") {
              return refuseUpgrade(
                socket,
                unknownOperation("Nothing to upgrade here."),
              );
            }
            rawUpgrade(request, socket, head, target.ws, target.rest, safe);
          },
        });
        // Effect closes the server when the platform stops. From then on every request is
        // answered "The platform is stopping." (above), and what is held open here ends; the
        // backends are told to stop, and the door stays open until they have ended, so that
        // what they ask of the platform while they stop (a publish, the members) is answered
        // so, not cut. Then it closes.
        const close = server.close.bind(server);
        server.close = ((callback?: (error?: Error) => void) => {
          stopping = true;
          closed = true;
          access.closeAll();
          // Backends' own event connections, and the platform's calls and asks of them in
          // flight, end now too.
          for (const appId of appConnections.keys())
            endAppConnections(appId, true);
          backends.stopCalls();
          for (const held of openHeld) held.destroy();
          for (const end of waiting) end();
          clearInterval(forgetQuiet);
          void backends.stopAll().finally(() => {
            // A publish whose body never came would keep the drain waiting: its backend has
            // ended, so nobody is waiting for its answer.
            for (const request of publishing) request.destroy();
            // A connection whose request is answered after this (a call just cut, say) stays
            // open for its keep-alive, and closing would wait for it: each is closed once idle.
            for (const socket of connections) {
              if (!upgraded.has(socket) && (inFlight.get(socket) ?? 0) === 0)
                socket.destroy();
            }
            const idle = setInterval(() => server.closeIdleConnections(), 100);
            idle.unref();
            server.once("close", () => clearInterval(idle));
            close(callback);
          });
          return server;
        }) as typeof server.close;
      };

      const untilStop = (end: () => void) => {
        if (closed) {
          end();
          return () => undefined;
        }
        waiting.add(end);
        return () => void waiting.delete(end);
      };

      return FrontDoor.of({
        install,
        untilStop,
        serveOwn: (raw) => {
          own = raw;
        },
        serveGit: (door) => {
          gitDoor = door;
        },
      });
    }),
  );
}

/**
 * The `Sec-WebSocket-*` headers to send the browser if `head` (a backend's answer to the
 * upgrade, without its blank line) accepts the WebSocket with a subprotocol `protocolOk` takes
 * (none is `undefined`), or undefined. The platform
 * writes `Upgrade` and `Connection` itself; nothing else of the backend's answer goes on.
 */
const acceptedHandshake = (
  head: string,
  protocolOk: (protocol: string | undefined) => boolean,
) => {
  const [status = "", ...rest] = head.split("\r\n");
  if (!/^HTTP\/1\.1 101(?: |$)/.test(status)) return undefined;
  const headers = new Map<string, string[]>();
  for (const line of rest) {
    const colon = line.indexOf(":");
    if (colon <= 0) return undefined;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!tokenPattern.test(name)) return undefined;
    headers.set(name, [
      ...(headers.get(name) ?? []),
      line.slice(colon + 1).trim(),
    ]);
  }
  const single = (name: string) => {
    const values = headers.get(name) ?? [];
    return values.length === 1 ? values[0] : undefined;
  };
  const protocols = headers.get("sec-websocket-protocol") ?? [];
  if (
    single("upgrade")?.toLowerCase() !== "websocket" ||
    protocols.length > 1 ||
    !protocolOk(protocols[0]) ||
    single("sec-websocket-accept") === undefined
  ) {
    return undefined;
  }
  // Only what the handshake needs goes on: no cookie, nothing else of the backend's, and nothing
  // its `Connection` names, which was for the platform only.
  const hop = hopHeaders(headers.get("connection"));
  const lines: string[] = [];
  for (const [name, values] of headers) {
    if (!name.startsWith("sec-websocket-") || hop.has(name)) continue;
    for (const value of values) lines.push(`${name}: ${value}`);
  }
  return lines;
};
