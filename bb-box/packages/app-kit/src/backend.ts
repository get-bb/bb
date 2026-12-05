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
 * answered `401` and the handler never runs. As it loads, it takes `BB_APP_TOKEN` out of the
 * environment (`appToken()` has it), as it does `BB_APP_SECRET` (`appSecret()`), so no process the
 * backend starts inherits either. Raw routes (docs/protocol/3-live.md) are served
 * under `/bb/raw/<prefix>/...`, HTTP or WebSocket, verified the same way with `op` `raw:<prefix>`.
 */
import { createPublicKey, type KeyObject, verify } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";
import type {
  Api,
  ErrorOf,
  EventOf,
  InputOf,
  OperationForApps,
  OperationName,
  OutputOf,
  TopicForApps,
  TopicName,
} from "./api.ts";
import { type BackendState, BbError, events, failure } from "./live.ts";

/**
 * Who made a call, for a member: signed-in browser UI (`via` `browser`, `app` `box` for Home), a backend calling for a
 * member it named (`via` `app`, `app` the calling app), an agent with a token that acts as the
 * member (`via` `agent`, `app` the app that asked for the token: Agents, for a thread), or a
 * tool outside the box with a token the member made for themselves in Settings (`via`
 * `personal`, `app` `box`: no app asked for it).
 */
export interface Caller {
  /** The member's id. */
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
  readonly workspace: string;
  /** The app whose frontend or backend made the call; `box` for a person's own token. */
  readonly app: string;
  readonly via: "browser" | "app" | "agent" | "personal";
}

/**
 * A backend calling as itself, with no member (docs/protocol/2-calls.md, "One backend calling
 * another"). Only an operation or topic whose permission has `apps: true` is given one.
 */
export interface AppCaller {
  readonly id: undefined;
  readonly workspace: string;
  /** The calling app. */
  readonly app: string;
  readonly via: "app";
}

/** Who may call operation `K`: a member's caller, or an app as itself too if its permission says. */
export type CallerOf<A extends Api, K extends OperationName<A>> =
  OperationForApps<A, K> extends true ? Caller | AppCaller : Caller;
/** Who may follow topic `T`: a member's caller, or an app as itself too if its permission says. */
export type FollowerOf<A extends Api, T extends TopicName<A>> =
  TopicForApps<A, T> extends true ? Caller | AppCaller : Caller;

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
    caller: CallerOf<A, K>,
  ) => OutputOf<A, K> | Promise<OutputOf<A, K>>;
};
export type { ErrorOf };

/** Handlers for one raw route. `path` is what follows the prefix (`""` or `/ticks`). */
export interface RawHandlers {
  readonly http?: (
    request: IncomingMessage,
    response: ServerResponse,
    caller: Caller,
    path: string,
  ) => void | Promise<void>;
  /** What it throws or rejects with closes the socket with `1011`. */
  readonly websocket?: (
    socket: WebSocket,
    caller: Caller,
    path: string,
  ) => void | Promise<void>;
}

/**
 * Handlers for one open route (docs/protocol/3-live.md, "Open routes"): anyone who can reach the
 * platform can call it, and nothing is verified. `caller` is always `null`: there is no member,
 * and no cookie either; whatever the handler trusts, it checks itself (a signature in the link,
 * the `Authorization` header's token of its own).
 */
export interface OpenHandlers {
  readonly http?: (
    request: IncomingMessage,
    response: ServerResponse,
    caller: null,
    path: string,
  ) => void | Promise<void>;
  /** Whether to take this WebSocket (its `Authorization`, say); refused with `401` if not. */
  readonly allow?: (
    request: IncomingMessage,
    path: string,
  ) => boolean | Promise<boolean>;
  /** What it throws or rejects with closes the socket with `1011`. */
  readonly websocket?: (
    socket: WebSocket,
    caller: null,
    path: string,
    request: IncomingMessage,
  ) => void | Promise<void>;
}

export interface ServeOptions<A extends Api = Api> {
  readonly port?: number;
  readonly app?: string;
  readonly jwksUrl?: string;
  /** Handlers for the raw routes the API declares, by prefix. */
  readonly raw?: { [P in keyof NonNullable<A["raw"]>]?: RawHandlers };
  /**
   * For each topic whose keys are asked about (`keys: "ask"`): whether this caller may subscribe
   * to this key. The platform asks on every subscribe and waits at most 5 seconds; answer from
   * what is at hand.
   */
  readonly maySubscribe?: {
    [T in TopicName<A>]?: (
      key: string,
      caller: FollowerOf<A, T>,
    ) => boolean | Promise<boolean>;
  };
  /** Handlers for the open routes the manifest declares (`backend.open`), by prefix. */
  readonly open?: Record<string, OpenHandlers>;
}

/**
 * The app token (docs/protocol/2-calls.md), taken out of the environment as app-kit loads, so that
 * no process the backend starts inherits it.
 */
const takenAppToken = process.env["BB_APP_TOKEN"];
delete process.env["BB_APP_TOKEN"];

/** This start's `BB_APP_TOKEN`, for a backend that calls the platform itself. */
export const appToken = () => {
  if (takenAppToken === undefined || takenAppToken === "")
    throw new Error("BB_APP_TOKEN is not set; the platform sets it.");
  return takenAppToken;
};

/** The app's secret (docs/protocol/2-calls.md), taken out of the environment as the token is. */
const takenAppSecret = process.env["BB_APP_SECRET"];
delete process.env["BB_APP_SECRET"];

/**
 * The app's own secret, 32 random bytes as base64url: the same on every start, another for every
 * app, kept by the platform apart from the app's data folder (`BB_DATA_DIR`), so that the folder
 * alone does not open what the app sealed with it. For keys that seal what the app stores (model
 * sign-ins, say) or sign its links: derive one per use (HKDF with a label) rather than use it as
 * it is.
 */
export const appSecret = () => {
  if (takenAppSecret === undefined || takenAppSecret === "")
    throw new Error("BB_APP_SECRET is not set; the platform sets it.");
  return takenAppSecret;
};

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`${name} is not set; the platform sets it.`);
  return value;
};

const callerOf = (claims: Record<string, unknown>): Caller | AppCaller =>
  typeof claims["sub"] !== "string"
    ? {
        id: undefined,
        workspace: String(claims["ws"]),
        app: String(claims["app"]),
        via: "app",
      }
    : {
        id: claims["sub"],
        name: String(claims["name"]),
        email: String(claims["email"]),
        role: claims["role"] === "owner" ? "owner" : "member",
        workspace: String(claims["ws"]),
        app: String(claims["app"]),
        via:
          claims["via"] === "app" ||
          claims["via"] === "agent" ||
          claims["via"] === "personal"
            ? claims["via"]
            : "browser",
      };

/** Whether a token with no member may reach what needs `permission`: only with `apps: true`. */
const forApps = (api: Api, permission: string) =>
  Object.hasOwn(api.permissions, permission) &&
  api.permissions[permission]!.apps === true;

/** How long `call` waits for an answer unless told otherwise: past the platform's own 60 s. */
export const backendCallTimeoutMs = 70_000;

/**
 * Calls an operation of another app's API (or its own), through the platform
 * (docs/protocol/2-calls.md, "One backend calling another"): as this app, for the member
 * `member` names (a member's id; the `id` of the caller a handler serves, for "as that caller"),
 * or with no member. The platform checks it as it checks a frame's call, against the member's
 * permissions, or, with no member, against the permission's `apps: true`; the callee sees
 * `via: "app"` and this app as `app`. Answers the output, or rejects with a `BbError` named as
 * the platform or the callee named it (`Unavailable`, 503, when the platform could not be
 * reached or did not answer within `timeoutMs`, 70 s unless given).
 */
export const call = async <A extends Api, K extends OperationName<A>>(
  api: A,
  operation: K,
  input: InputOf<A, K>,
  options: { readonly member?: string; readonly timeoutMs?: number } = {},
): Promise<OutputOf<A, K>> => {
  const url = `${env("BB_PLATFORM_URL")}/api/w/${env("BB_WORKSPACE")}/${api.name}/${operation}`;
  // A member's id, or no member at all: an empty one is a mistake, not a call as the app.
  if (options.member !== undefined && options.member === "") {
    throw new BbError(
      "InvalidInput",
      "A call's member is empty: give a member's id, or leave it out.",
      400,
      "platform",
    );
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${appToken()}`,
        "content-type": "application/json",
        ...(options.member === undefined
          ? {}
          : { "bb-member": options.member }),
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(options.timeoutMs ?? backendCallTimeoutMs),
    });
  } catch {
    throw new BbError(
      "Unavailable",
      `${api.name}/${operation} got no answer from the platform.`,
      503,
      "platform",
    );
  }
  follower?.heard();
  if (!response.ok) {
    const refused = await failure(response);
    if (stoppingAnswer(refused.status, refused))
      throw new PlatformStopping(refused.message);
    throw refused;
  }
  return (await response.json()) as OutputOf<A, K>;
};

/**
 * What a call of the platform rejects with when the platform answered that it is stopping
 * (`503 Unavailable`, "The platform is stopping."): from its stop's start until its backends
 * have ended, every call is answered so, and this backend is told to stop next. Not worth a line
 * in the log: app-kit says nothing about it, and an app need not either. A `BbError`, named
 * `Unavailable`, 503, from the platform.
 */
export class PlatformStopping extends BbError {
  constructor(message: string) {
    super("Unavailable", message, 503, "platform");
  }
}

/** Whether an answer of the platform's is "The platform is stopping." */
const stoppingAnswer = (
  status: number,
  error: { name?: unknown; from?: unknown } | undefined,
): boolean =>
  status === 503 && error?.name === "Unavailable" && error.from === "platform";

/** The backend's one event connection, for `follow`, made when first needed. */
let follower: ReturnType<typeof events> | undefined;
const following = () =>
  (follower ??= events(
    env("BB_WORKSPACE"),
    (url, init = {}) =>
      fetch(`${env("BB_PLATFORM_URL")}${url}`, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string>),
          authorization: `Bearer ${appToken()}`,
        },
      }),
    async () => appToken(),
    () => undefined,
  ));

/**
 * Follows a topic of another app's API (or its own) as this app, with no member
 * (docs/protocol/3-live.md, "Following a topic from a backend"): what a frame's `subscribe` does,
 * on the backend's one event connection. The topic's permission must have `apps: true`; a topic
 * whose keys are asked about asks its backend, which is told the caller is this app. `onGone`
 * runs when events were missed (the platform or that backend started again, or the position is
 * no longer kept): read again what the events would have said. `onRefused`: it ended for good.
 * Resolves once the platform has it, with a function that stops following.
 */
export const follow = <A extends Api, T extends TopicName<A>>(
  api: A,
  topic: T,
  key: string | undefined,
  handler: (event: EventOf<A, T>) => void,
  options: {
    readonly onGone?: () => void;
    readonly onRefused?: (error: BbError) => void;
  } = {},
): Promise<() => void> =>
  following().subscribe(
    `${api.name}/${topic}${key === undefined ? "" : `/${key}`}`,
    handler as (event: unknown) => void,
    options,
  );

/**
 * Follows the state of the backend that serves `apiName`, as the platform tells it on the
 * event connection `follow` opens (so only while this backend follows a topic): called at once
 * (`running` until told otherwise), then on each change. Returns a function that stops it.
 */
export const onBackend = (
  apiName: string,
  listener: (state: BackendState) => void,
) => following().onBackend(apiName, listener);

/** How long `publish` waits for the platform's answer unless told otherwise. */
export const publishTimeoutMs = 10_000;

/**
 * Publishes an event on one of the API's topics, through the platform
 * (`POST <BB_PLATFORM_URL>/bb/publish` with `BB_APP_TOKEN`). `key` is for a keyed topic only.
 * Answers the event's position. Rejects if the platform refuses it or has not answered within
 * `timeoutMs` (10 seconds unless given), so one stuck publish cannot hold up the ones after it.
 */
export const publish = async <A extends Api, T extends TopicName<A>>(
  api: A,
  topic: T,
  key: string | undefined,
  event: EventOf<A, T>,
  options: { readonly timeoutMs?: number } = {},
): Promise<string> => {
  const timeoutMs = options.timeoutMs ?? publishTimeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  const failed = (why: string | number) =>
    new Error(`Publishing on ${api.name}/${topic} failed: ${why}`);
  let response: Response;
  let body: {
    position?: string;
    error?: { name?: string; message?: string; from?: string };
  };
  try {
    response = await fetch(`${env("BB_PLATFORM_URL")}/bb/publish`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${appToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        topic,
        ...(key === undefined ? {} : { key }),
        event,
      }),
      signal,
    });
    body = (await response.json().catch((error: unknown) => {
      if (signal.aborted) throw error;
      return {};
    })) as typeof body;
  } catch (error) {
    throw failed(
      signal.aborted
        ? `no answer within ${timeoutMs / 1000} s`
        : (error as Error).message,
    );
  }
  if (stoppingAnswer(response.status, body.error)) {
    throw new PlatformStopping(
      `Publishing on ${api.name}/${topic} failed: ${body.error!.message}`,
    );
  }
  if (!response.ok || body.position === undefined) {
    throw failed(body.error?.message ?? response.status);
  }
  return body.position;
};

/**
 * Ends the subscriptions to one key of a topic (`key` undefined for an unkeyed one): of one
 * member, or of everyone subscribed (docs/protocol/3-live.md, "Ending a subscription"). Each
 * frame hears it as that subscription ending (`onRefused`), not as being signed out. Answers how
 * many were ended, once they are: publish after it, and the member hears nothing more.
 */
export const revoke = async <A extends Api, T extends TopicName<A>>(
  api: A,
  topic: T,
  key: string | undefined,
  options: {
    readonly member?: string;
    readonly message?: string;
    readonly timeoutMs?: number;
  } = {},
): Promise<number> => {
  const timeoutMs = options.timeoutMs ?? publishTimeoutMs;
  const failed = (why: string | number) =>
    new Error(`Ending subscriptions to ${api.name}/${topic} failed: ${why}`);
  let response: Response;
  let body: {
    ended?: number;
    error?: { name?: string; message?: string; from?: string };
  };
  try {
    response = await fetch(`${env("BB_PLATFORM_URL")}/bb/revoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${appToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        topic,
        ...(key === undefined ? {} : { key }),
        ...(options.member === undefined ? {} : { member: options.member }),
        ...(options.message === undefined ? {} : { message: options.message }),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    body = (await response.json().catch(() => ({}))) as typeof body;
  } catch (error) {
    throw failed((error as Error).message);
  }
  if (stoppingAnswer(response.status, body.error)) {
    throw new PlatformStopping(
      `Ending subscriptions to ${api.name}/${topic} failed: ${body.error!.message}`,
    );
  }
  if (!response.ok || typeof body.ended !== "number") {
    throw failed(body.error?.message ?? response.status);
  }
  return body.ended;
};

/** A member of the workspace, as the platform lists them. */
export interface Member {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
}

/** A call of the backend's own to the platform (`/bb/...`), with its app token. */
const platformGet = async <T>(
  path: string,
  timeoutMs: number,
  stop?: AbortSignal,
): Promise<T> => {
  const response = await fetch(`${env("BB_PLATFORM_URL")}${path}`, {
    headers: { authorization: `Bearer ${appToken()}` },
    signal:
      stop === undefined
        ? AbortSignal.timeout(timeoutMs)
        : AbortSignal.any([stop, AbortSignal.timeout(timeoutMs)]),
  });
  const body = (await response.json().catch(() => ({}))) as T & {
    error?: { name?: string; message?: string; from?: string };
  };
  if (!response.ok) {
    const message = `${path} failed: ${body.error?.message ?? response.status}`;
    throw stoppingAnswer(response.status, body.error)
      ? new PlatformStopping(message)
      : new Error(message);
  }
  return body;
};

/** Every member of the workspace now (docs/protocol/2-calls.md, "A backend calling the platform"). */
export const members = async (): Promise<Member[]> =>
  (await platformGet<{ members: Member[] }>("/bb/members", publishTimeoutMs))
    .members;

/**
 * Follows one of the platform's member records from a cursor (`/bb/members/removed` or
 * `/bb/members/joined`), handing each page to `onPage` and asking again from the cursor it gave.
 */
const followMembers = <K extends "removed" | "joined">(
  kind: K,
  after: string | undefined,
  onPage: (
    members: ReadonlyArray<{ readonly id: string; readonly at: number }>,
    cursor: string,
  ) => void | Promise<void>,
): (() => void) => {
  let cursor = after ?? "0";
  let stopped = false;
  let wake: (() => void) | undefined;
  const stop = new AbortController();
  void (async () => {
    let failures = 0;
    // Once the platform has said it is stopping, what comes next is this backend told to stop,
    // not a failure to report: nothing is said until it answers again.
    let platformStopping = false;
    while (!stopped) {
      try {
        const answer = await platformGet<
          { cursor: string } & Record<K, Array<{ id: string; at: number }>>
        >(
          `/bb/members/${kind}?after=${encodeURIComponent(cursor)}&wait=25`,
          35_000,
          stop.signal,
        );
        if (stopped) return;
        if (answer[kind].length > 0) await onPage(answer[kind], answer.cursor);
        cursor = answer.cursor;
        failures = 0;
        platformStopping = false;
      } catch (error) {
        if (stopped) return;
        if (error instanceof PlatformStopping) platformStopping = true;
        if (!platformStopping)
          console.error(
            `Following ${kind} members: ${(error as Error).message}`,
          );
        await new Promise<void>((resolve) => {
          const timer = setTimeout(
            resolve,
            Math.min(1000 * 2 ** failures++, 30_000),
          );
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  })();
  return () => {
    stopped = true;
    stop.abort();
    wake?.();
  };
};

/**
 * Follows the members removed from the workspace, so the backend can end what was theirs.
 * `after` is the cursor the backend kept from its last `onRemoved` ("0", the default, is from
 * the start; a cursor from another database, as after its data folder was started again, is
 * read from the start too): a removal while the backend was not running is still delivered
 * when it follows again. `onRemoved` gets each batch, oldest first, at most 100, and the
 * cursor to keep once it has dealt with it. Each removal comes at least once: if `onRemoved`
 * throws, the same batch comes again a little later, with any new removals after it. Returns
 * a function that stops following, and stops the request waiting on the platform.
 */
export const followRemovals = (options: {
  readonly after?: string;
  readonly onRemoved: (
    removed: ReadonlyArray<{ readonly id: string; readonly at: number }>,
    cursor: string,
  ) => void | Promise<void>;
}): (() => void) => followMembers("removed", options.after, options.onRemoved);

/**
 * Follows the members who joined the workspace, as `followRemovals` follows those removed: from
 * the cursor the backend kept (`"0"` for the start, which gives every member there is, in the
 * order they joined), at least once each, a batch of at most 100 at a time. Read `members()`
 * for their names. Returns a function that stops following.
 */
export const followJoins = (options: {
  readonly after?: string;
  readonly onJoined: (
    joined: ReadonlyArray<{ readonly id: string; readonly at: number }>,
    cursor: string,
  ) => void | Promise<void>;
}): (() => void) => followMembers("joined", options.after, options.onJoined);

export const serve = <A extends Api>(
  api: A,
  handlers: Handlers<A>,
  options: ServeOptions<A> = {},
) => {
  const app = options.app ?? env("BB_APP");
  const keys = jwks(options.jwksUrl ?? env("BB_JWKS_URL"));
  const port = options.port ?? Number(env("PORT"));
  const rawHandlers = (options.raw ?? {}) as Record<
    string,
    RawHandlers | undefined
  >;
  const openHandlers = options.open ?? {};
  const maySubscribe = (options.maySubscribe ?? {}) as Record<
    string,
    ((key: string, caller: Caller) => boolean | Promise<boolean>) | undefined
  >;
  // A topic that asks its backend about keys needs an answer here, or nobody could subscribe.
  for (const [name, declared] of Object.entries(api.topics ?? {})) {
    if (declared.keys === "ask" && maySubscribe[name] === undefined) {
      throw new Error(
        `${api.name}: topic ${name} asks about keys, so serve needs maySubscribe.${name}.`,
      );
    }
  }
  const sockets = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => (offered.has("bb.v1") ? "bb.v1" : false),
  });
  // An open route's caller offers what it likes: the first is taken.
  const openSockets = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => [...offered][0] ?? false,
  });

  /** The claims of the caller token, if it may make the call `op`. */
  const verified = async (
    header: string | string[] | undefined,
    op: string,
  ) => {
    const claims =
      typeof header === "string" ? await keys.verify(header) : undefined;
    return claims !== undefined && claims["aud"] === app && claims["op"] === op
      ? claims
      : undefined;
  };

  /** The route a path under `base` (`/bb/raw`, `/bb/open`) is for, and what follows its prefix. */
  const routeOf = (
    pathname: string,
    base: string,
    prefixes: ReadonlyArray<string>,
  ) => {
    if (!pathname.startsWith(`${base}/`)) return undefined;
    const path = pathname.slice(base.length);
    const prefix = prefixes
      .filter((p) => path === p || path.startsWith(`${p}/`))
      .sort((a, b) => b.length - a.length)[0];
    return prefix === undefined
      ? undefined
      : { prefix, rest: path.slice(prefix.length) };
  };
  const rawRoute = (pathname: string) =>
    routeOf(pathname, "/bb/raw", Object.keys(api.raw ?? {}));
  const openRoute = (pathname: string) =>
    routeOf(pathname, "/bb/open", Object.keys(openHandlers));

  // No request timeout of its own (Node's is 5 minutes): the platform holds the deadlines, up to
  // 10 minutes for an upload on an open route (docs/protocol/3-live.md).
  const server: Server = createServer(
    { requestTimeout: 0 },
    async (request, response) => {
      try {
        const url = new URL(request.url ?? "/", "http://backend");
        if (request.method === "GET" && url.pathname === "/bb/health")
          return send(response, 200, { ok: true });
        // An open route: no caller to verify, and the handler is told there is none.
        const open = openRoute(url.pathname);
        if (open !== undefined) {
          const handle = openHandlers[open.prefix]?.http;
          if (handle === undefined)
            return send(response, 404, error("NotFound", "Nothing here."));
          return await handle(request, response, null, open.rest);
        }
        const raw = rawRoute(url.pathname);
        if (raw !== undefined) {
          const claims = await verified(
            request.headers["bb-caller"],
            `raw:${raw.prefix}`,
          );
          if (claims === undefined) {
            return send(
              response,
              401,
              error(
                "Unauthenticated",
                "The caller token is missing or not for this route.",
              ),
            );
          }
          const handle = rawHandlers[raw.prefix]?.http;
          if (handle === undefined)
            return send(response, 404, error("NotFound", "Nothing here."));
          const caller = callerOf(claims);
          if (caller.id === undefined) {
            return send(
              response,
              401,
              error("Unauthenticated", "A raw route needs a member."),
            );
          }
          return await handle(request, response, caller, raw.rest);
        }
        // May the caller subscribe to this key? Verified like a call, with `op` naming the topic.
        const asked = /^\/bb\/subscribe\/([A-Za-z0-9.]+)$/.exec(
          url.pathname,
        )?.[1];
        if (asked !== undefined && request.method === "POST") {
          const answer = Object.hasOwn(maySubscribe, asked)
            ? maySubscribe[asked]
            : undefined;
          if (answer === undefined)
            return send(response, 404, error("NotFound", "No such topic."));
          const claims = await verified(
            request.headers["bb-caller"],
            `subscribe:${api.name}/${asked}`,
          );
          if (claims === undefined) {
            return send(
              response,
              401,
              error(
                "Unauthenticated",
                "The caller token is missing or not for this topic.",
              ),
            );
          }
          let key: unknown;
          try {
            key = (JSON.parse(await readBody(request)) as { key?: unknown })
              .key;
          } catch {
            return send(
              response,
              400,
              error("InvalidInput", "The body must be JSON."),
            );
          }
          if (typeof key !== "string") {
            return send(
              response,
              400,
              error("InvalidInput", "The body must have a key."),
            );
          }
          const caller = callerOf(claims);
          if (
            caller.id === undefined &&
            !forApps(api, api.topics?.[asked]?.permission ?? "")
          ) {
            return send(
              response,
              401,
              error("Unauthenticated", "This topic needs a member."),
            );
          }
          return (await answer(key, caller as Caller))
            ? send(response, 200, {})
            : send(
                response,
                403,
                error("Forbidden", "You may not follow this."),
              );
        }
        const match = /^\/bb\/op\/([A-Za-z0-9.]+)$/.exec(url.pathname);
        const name = match?.[1];
        if (
          request.method !== "POST" ||
          name === undefined ||
          !Object.hasOwn(api.operations, name)
        ) {
          return send(
            response,
            404,
            error("NotFound", "There is no such operation."),
          );
        }
        const claims = await verified(
          request.headers["bb-caller"],
          `${api.name}/${name}`,
        );
        if (claims === undefined) {
          return send(
            response,
            401,
            error(
              "Unauthenticated",
              "The caller token is missing or not for this call.",
            ),
          );
        }
        let input: unknown;
        try {
          // At least what the platform lets through for this operation.
          input = JSON.parse(
            await readBody(
              request,
              Math.max(api.operations[name]!.maxInputBytes ?? 0, 1024 * 1024),
            ),
          );
        } catch {
          return send(
            response,
            400,
            error("InvalidInput", "The body must be JSON."),
          );
        }
        const handler = handlers[name as OperationName<A>] as (
          input: unknown,
          caller: Caller | AppCaller,
        ) => unknown;
        const caller = callerOf(claims);
        // The platform sends no call without a member to an operation that does not take one.
        if (
          caller.id === undefined &&
          !forApps(api, api.operations[name]!.permission)
        ) {
          return send(
            response,
            401,
            error("Unauthenticated", "This operation needs a member."),
          );
        }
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
        if (!response.headersSent)
          send(response, 500, error("Failed", "Something went wrong."));
      }
    },
  );

  server.on(
    "upgrade",
    async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on("error", () => undefined);
      const refuse = (status: string) => {
        if (socket.writable)
          socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        else socket.destroy();
      };
      /** The app's socket code, run so that what it throws ends that socket, not the backend. */
      /** Runs a socket's handler: what it throws or rejects with closes that socket alone. */
      const accepted = (
        ws: WebSocket,
        handle: (ws: WebSocket) => void | Promise<void>,
      ) => {
        const failed = (failure: unknown) => {
          console.error(failure);
          ws.close(1011, "Something went wrong.");
        };
        try {
          void Promise.resolve(handle(ws)).catch(failed);
        } catch (failure) {
          failed(failure);
        }
      };
      // What the app's check throws or rejects refuses this socket, and nothing else.
      try {
        const pathname = new URL(request.url ?? "/", "http://backend").pathname;
        const open = openRoute(pathname);
        if (open !== undefined) {
          const handlers = openHandlers[open.prefix];
          if (handlers?.websocket === undefined) return refuse("404 Not Found");
          if (
            handlers.allow !== undefined &&
            !(await handlers.allow(request, open.rest))
          ) {
            return refuse("401 Unauthorized");
          }
          return openSockets.handleUpgrade(request, socket, head, (ws) =>
            accepted(ws, (ws) =>
              handlers.websocket!(ws, null, open.rest, request),
            ),
          );
        }
        const raw = rawRoute(pathname);
        const handle =
          raw === undefined ? undefined : rawHandlers[raw.prefix]?.websocket;
        if (raw === undefined || handle === undefined)
          return refuse("404 Not Found");
        const claims = await verified(
          request.headers["bb-caller"],
          `raw:${raw.prefix}`,
        );
        const caller = claims === undefined ? undefined : callerOf(claims);
        if (caller?.id === undefined) return refuse("401 Unauthorized");
        sockets.handleUpgrade(request, socket, head, (ws) =>
          accepted(ws, (ws) => handle(ws, caller, raw.rest)),
        );
      } catch (failure) {
        console.error(failure);
        refuse("500 Internal Server Error");
      }
    },
  );

  server.listen(port, "127.0.0.1");
  return server;
};

const error = (name: string, message: string) => ({ error: { name, message } });

const send = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body ?? null));
};

const readBody = (request: IncomingMessage, limit = 1024 * 1024) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) request.destroy(new Error("The body is too large."));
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
      const body = (await response.json()) as {
        keys?: Array<Record<string, unknown>>;
      };
      for (const jwk of body.keys ?? []) {
        if (
          typeof jwk["kid"] !== "string" ||
          jwk["kty"] !== "OKP" ||
          jwk["crv"] !== "Ed25519"
        )
          continue;
        keys.set(
          jwk["kid"],
          createPublicKey({ key: jwk as never, format: "jwk" }),
        );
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
    verify: async (
      token: string,
    ): Promise<Record<string, unknown> | undefined> => {
      const parts = token.split(".");
      if (parts.length !== 3) return undefined;
      const [head, body, signature] = parts as [string, string, string];
      try {
        const header = JSON.parse(Buffer.from(head, "base64url").toString());
        if (typeof header !== "object" || header === null) return undefined;
        if (header.alg !== "EdDSA" || typeof header.kid !== "string")
          return undefined;
        if (!keys.has(header.kid)) await refresh();
        const key = keys.get(header.kid);
        if (key === undefined) return undefined;
        if (
          !verify(
            null,
            Buffer.from(`${head}.${body}`),
            key,
            Buffer.from(signature, "base64url"),
          )
        ) {
          return undefined;
        }
        const claims = JSON.parse(Buffer.from(body, "base64url").toString());
        if (
          typeof claims !== "object" ||
          claims === null ||
          Array.isArray(claims)
        )
          return undefined;
        if (!Number.isFinite(claims.exp) || claims.exp <= Date.now() / 1000)
          return undefined;
        return claims as Record<string, unknown>;
      } catch {
        return undefined;
      }
    },
  };
};
