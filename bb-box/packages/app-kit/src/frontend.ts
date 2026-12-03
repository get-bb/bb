/**
 * app-kit for a frontend in a frame (docs/protocol/4-frames.md and 3-live.md):
 *
 *   const bb = await connect()
 *   const hello = bb.api<HelloApi>("app.bb.hello")
 *   const { name } = await hello.call("whoami", {})
 *   await hello.subscribe("counter", undefined, (event) => show(event.value))
 *   const socket = bb.raw().socket("/echo")
 *
 * `connect` tells the shell the app is ready, handing it a MessagePort, and waits for `init` on
 * that port; every later message between the frame and the shell uses it. Calls go to the server the
 * frame was loaded from, carry the frame token, ask the shell for a new token when it is within a
 * minute of expiring or a call answers `Unauthenticated`, and fail with a `BbError` named as the
 * platform or the app named it; a call or raw request that cannot reach the platform at all fails
 * with `Unavailable`.
 *
 * All subscriptions share the frame's one event connection. If it drops, it is opened again
 * (waiting 1 s, then longer after each failed attempt, up to 30 s) and every subscription resumes
 * from the last position it saw; when that is no longer kept, the subscription is made again
 * from now and then its `onGone` runs, so the frontend can read the current state again. It
 * stops when the person is signed out; a subscription the platform now refuses for good ends
 * with `onRefused`.
 *
 * A frame keeps its route in memory: `history.pushState` is refused in a sandboxed document by
 * WebKit. Tell the shell with `navigate`, and follow `onNavigate` for back and forward.
 */
import type { Api, EventOf, InputOf, OperationName, OutputOf, TopicName } from "./api.ts";

export interface Me {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly apis: Record<string, { readonly operations: string[]; readonly topics: string[] }>;
}

export class BbError extends Error {
  override readonly name: string;
  readonly status: number;
  readonly from: "platform" | "app";
  constructor(name: string, message: string, status: number, from: "platform" | "app") {
    super(message);
    this.name = name;
    this.status = status;
    this.from = from;
  }
}

/** How long a call may wait for its answer, unless the call says otherwise. */
export const callTimeoutMs = 30_000;

export interface CallOptions {
  /**
   * How long to wait for the answer, in milliseconds (default 30 s; `Infinity` for no limit).
   * Past it the call fails with `Unavailable`, as when the platform cannot be reached.
   */
  timeoutMs?: number;
}

export interface Client<A extends Api> {
  call<K extends OperationName<A>>(
    operation: K,
    input: InputOf<A, K>,
    options?: CallOptions,
  ): Promise<OutputOf<A, K>>;
  /**
   * Subscribes to a topic (with its key, if it is keyed). Resolves once the platform has the
   * subscription, so reading the current state after it misses nothing. Resolves to a function
   * that unsubscribes.
   */
  subscribe<T extends TopicName<A>>(
    topic: T,
    key: string | undefined,
    handler: (event: EventOf<A, T>) => void,
    options?: {
      /**
       * Events were missed (the platform restarted, the backend that serves the topic started
       * again, or the frame was away too long): read the current state again. It runs once the
       * subscription is back, so the read misses nothing.
       */
      onGone?: () => void;
      /**
       * The platform now refuses this subscription for good, or the backend ended it (access to
       * this key was taken away); it has ended, and nothing more arrives on it.
       */
      onRefused?: (error: BbError) => void;
    },
  ): Promise<() => void>;
  /**
   * Follows the backend that serves this API, as the platform tells it on the frame's event
   * connection (open while the frame has a subscription): `stopped` while it is not running
   * (its calls are refused `BackendUnavailable`), `running` once the platform routes calls to it
   * again. Called at once with what is known (`running` until told otherwise), then on each
   * change. When it is back after a start of its own, every subscription to its topics is also
   * told `onGone`. Returns a function that stops it.
   */
  onBackend(listener: (state: BackendState) => void): () => void;
}

/** Whether the backend that serves an API is running (`Client.onBackend`). */
export type BackendState = "running" | "stopped";

/** An app's raw routes, called with the frame token (docs/protocol/3-live.md). */
export interface Raw {
  /**
   * A request to `/<prefix>/<rest>` of the app's raw routes, with the token. A path the browser
   * would read as somewhere else is refused (`InvalidInput`), and a redirect is not followed:
   * the answer is the redirect itself (in a browser, a response of type `opaqueredirect`).
   */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** A WebSocket to the route, with the token as a subprotocol; its path is checked as `fetch`'s. */
  socket(path: string): Promise<WebSocket>;
}

export interface Session {
  readonly me: Me;
  readonly app: { readonly id: string; readonly name: string };
  /** The workspace this app was opened in. */
  readonly home: string;
  readonly workspaces: ReadonlyArray<Workspace>;
  /** Where the app should start, from the shell's address: path, query and fragment. */
  readonly path: string;
  /** A client for one API, in the home workspace unless another is named. */
  api<A extends Api>(name: A["name"], options?: { workspace?: string }): Client<A>;
  /** Raw routes of an app (this one unless another is named), in the home workspace. */
  raw(appId?: string): Raw;
  /**
   * Tells the shell the app's route changed (`/path`, with a `?query` and `#fragment` if it has
   * them), so the address bar shows it.
   */
  navigate(path: string, options?: { replace?: boolean }): void;
  /** Runs `listener` when the person goes back or forward. Returns a function that stops it. */
  onNavigate(listener: (path: string) => void): () => void;
  setTitle(title: string): void;
  /**
   * Follows the frame's link to the platform: `connecting` while its event connection first
   * opens, `live` while it is open (or none is needed), `reconnecting` after it dropped, and
   * `signed-out` once the person is signed out (the shell then shows sign-in in place of the
   * frame). Called at once with the current state. Returns a function that stops it.
   */
  onState(listener: (state: ConnectionState) => void): () => void;
}

export type ConnectionState = "connecting" | "live" | "reconnecting" | "signed-out";

type Message = { bb: 1; type: string; [key: string]: unknown };

const failure = async (response: Response) => {
  const body = await response.json().catch(() => undefined);
  const error = body?.error ?? {};
  return new BbError(
    String(error.name ?? "Failed"),
    String(error.message ?? "Something went wrong."),
    response.status,
    error.from === "app" ? "app" : "platform",
  );
};

/** How long to wait for the shell to answer a token request, and how many times to ask. */
const tokenAskMs = 5000;
const tokenAsks = 3;

const unavailable = () =>
  new BbError("Unavailable", "The platform cannot be reached right now.", 503, "platform");

export const connect = (): Promise<Session> =>
  new Promise((resolve) => {
    // The shell gets one `ready` with a port; everything after goes over that port, which only
    // this document holds (docs/protocol/4-frames.md).
    const channel = new MessageChannel();
    const shell = channel.port1;
    const post = (message: Record<string, unknown>) => shell.postMessage({ bb: 1, ...message });
    const navigateListeners = new Set<(path: string) => void>();
    /** Who waits for a token from the shell; every answer settles all of them. */
    let tokenWaiters: Array<{
      resolve: (token: string | undefined) => void;
      reject: (error: BbError) => void;
    }> = [];
    let askAgain: ReturnType<typeof setTimeout> | undefined;
    let state: ConnectionState = "live";
    const stateListeners = new Set<(state: ConnectionState) => void>();
    const setState = (next: ConnectionState) => {
      if (state === next || state === "signed-out") return;
      state = next;
      for (const listener of stateListeners) run(() => listener(next));
    };
    /** Set once the session is made: ends the event connection for good. */
    let endEvents = () => undefined as void;
    /** Tells the event connection the platform answered (`events`' `heard`). */
    let platformAnswered = () => undefined as void;
    let token = "";
    let expiresAt = 0;

    shell.onmessage = (event) => {
      const message = event.data as Message;
      if (typeof message !== "object" || message === null || message.bb !== 1) return;
      if (message.type === "init") {
        token = String(message["token"]);
        expiresAt = Number(message["expiresAt"]);
        resolve(session(message));
      } else if (
        message.type === "token" ||
        message.type === "signed-out" ||
        message.type === "token-unavailable"
      ) {
        if (message.type === "token") {
          token = String(message["token"]);
          expiresAt = Number(message["expiresAt"]);
        }
        clearTimeout(askAgain);
        const waiters = tokenWaiters;
        tokenWaiters = [];
        for (const waiter of waiters) {
          if (message.type === "token") waiter.resolve(token);
          else if (message.type === "signed-out") waiter.resolve(undefined);
          else waiter.reject(unavailable());
        }
        if (message.type === "signed-out") {
          // Told before the shell replaces the frame; the shell waits for this answer.
          endEvents();
          setState("signed-out");
          post({ type: "signed-out-seen" });
        }
      } else if (message.type === "navigate") {
        for (const listener of navigateListeners) listener(String(message["path"]));
      }
    };

    /**
     * Asks the shell for a token, and asks again every few seconds while no answer comes; after
     * the last ask, whoever waits is told the platform is unavailable.
     */
    const ask = (left: number) => {
      post({ type: "token" });
      clearTimeout(askAgain);
      askAgain = setTimeout(() => {
        if (tokenWaiters.length === 0) return;
        if (left > 0) return ask(left - 1);
        const waiters = tokenWaiters;
        tokenWaiters = [];
        for (const waiter of waiters) waiter.reject(unavailable());
      }, tokenAskMs);
    };

    /**
     * A new token from the shell; undefined when the person is signed out. Fails when the
     * platform cannot be reached (the shell says so, or does not answer).
     */
    const newToken = () =>
      new Promise<string | undefined>((resolve, reject) => {
        tokenWaiters.push({ resolve, reject });
        if (tokenWaiters.length === 1) ask(tokenAsks - 1);
      });

    const currentToken = async () => {
      if (expiresAt - Date.now() / 1000 < 60) return newToken();
      return token;
    };

    /**
     * A request with the token, asked again once with a new token if it answers 401. One that
     * cannot reach the platform at all is `Unavailable`; an answer is the platform's.
     */
    const authorized = async (url: string, init: RequestInit = {}) => {
      const send = async (bearer: string | undefined) => {
        if (bearer === undefined) {
          throw new BbError("Unauthenticated", "You are signed out.", 401, "platform");
        }
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${bearer}`);
        try {
          const response = await fetch(url, { ...init, headers });
          // The platform is there: an event connection waiting to try again tries now.
          platformAnswered();
          return response;
        } catch (error) {
          // The caller's own abort stays an abort; anything else never reached the platform.
          if (init.signal?.aborted) throw error;
          throw unavailable();
        }
      };
      const response = await send(await currentToken());
      return response.status === 401 ? send(await newToken()) : response;
    };

    const session = (init: Message): Session => {
      const home = String(init["home"]);
      const live = events(home, authorized, newToken, setState);
      endEvents = live.end;
      platformAnswered = live.heard;
      return {
        me: init["me"] as Me,
        app: init["app"] as Session["app"],
        home,
        workspaces: init["workspaces"] as Workspace[],
        path: String(init["path"] ?? "/"),
        api: <A extends Api>(name: string, options: { workspace?: string } = {}): Client<A> => ({
          call: async (operation, input, callOptions = {}) => {
            const workspace = options.workspace ?? home;
            const limit = callOptions.timeoutMs ?? callTimeoutMs;
            // A call that gets no answer (a connection left half open, say) does not wait for
            // ever: past its limit it is Unavailable, and what it was waiting on is stopped.
            const abort = new AbortController();
            const late = new Promise<never>((_, reject) => {
              abort.signal.addEventListener("abort", () =>
                reject(
                  new BbError(
                    "Unavailable",
                    `No answer came from the platform in ${limit / 1000} seconds.`,
                    503,
                    "platform",
                  ),
                ),
              );
            });
            late.catch(() => undefined);
            const timer = Number.isFinite(limit)
              ? setTimeout(() => abort.abort(), limit)
              : undefined;
            const answer = async () => {
              const response = await authorized(
                `/api/w/${encodeURIComponent(workspace)}/${name}/${operation}`,
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(input),
                  signal: abort.signal,
                },
              );
              if (response.ok) return response.json();
              throw await failure(response);
            };
            try {
              return await Promise.race([answer(), late]);
            } finally {
              clearTimeout(timer);
            }
          },
          subscribe: (topic, key, handler, options = {}) =>
            live.subscribe(
              `${name}/${topic}${key === undefined ? "" : `/${key}`}`,
              handler as (event: unknown) => void,
              options,
            ),
          onBackend: (listener) => live.onBackend(name, listener),
        }),
        raw: (appId = (init["app"] as Session["app"]).id) => {
          const base = `/api/w/${encodeURIComponent(home)}/raw/${appId}`;
          /**
           * The address of `path` under this app's raw routes, as the browser will read it. The
           * token goes only there: a path that the browser would read as somewhere else (`..`,
           * `%2e%2e`, `\`, `//`, no leading `/`) is refused before anything is sent.
           */
          const address = (path: string) => {
            const given = base + path;
            const url = new URL(given, location.href);
            if (
              !path.startsWith("/") ||
              /\/\/|\\/.test(path.split(/[?#]/)[0]!) ||
              url.origin !== new URL(location.href).origin ||
              url.pathname !== given.split(/[?#]/)[0] ||
              !url.pathname.startsWith(`${base}/`)
            ) {
              throw new BbError(
                "InvalidInput",
                `${JSON.stringify(path)} is not a path under the raw routes of ${appId}.`,
                400,
                "platform",
              );
            }
            return url;
          };
          return {
            // A redirect is handed back, not followed: it would carry the token with it.
            fetch: async (path, request = {}) =>
              authorized(address(path).href, { ...request, redirect: "manual" }),
            socket: async (path) => {
              const url = address(path);
              const bearer = await currentToken();
              url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
              return new WebSocket(url, ["bb.v1", `bb.token.${bearer}`]);
            },
          };
        },
        navigate: (path, options = {}) =>
          post({ type: "navigate", path, replace: options.replace === true }),
        onNavigate: (listener) => {
          navigateListeners.add(listener);
          return () => navigateListeners.delete(listener);
        },
        setTitle: (title) => post({ type: "title", title }),
        onState: (listener) => {
          stateListeners.add(listener);
          run(() => listener(state));
          return () => stateListeners.delete(listener);
        },
      };
    };

    window.parent.postMessage({ bb: 1, type: "ready" }, "*", [channel.port2]);
  });

interface Subscription {
  readonly address: string;
  readonly handler: (event: unknown) => void;
  readonly onGone: (() => void) | undefined;
  readonly onRefused: ((error: BbError) => void) | undefined;
  /** The last position seen, to resume from after a reconnect. */
  position: string | undefined;
  /** Once the platform has had it: resumed on every new connection from then on. */
  established: boolean;
  /**
   * Set by `PositionGone`: what happened since the last position is lost, so the frontend must
   * read again. Kept across failed attempts; cleared only once a subscribe has succeeded and
   * `onGone` has been called.
   */
  mustRead: boolean;
  /** Events held back while subscribing again after `PositionGone`, delivered after `onGone`. */
  held: unknown[] | undefined;
  /** Failed attempts to make it again in a row, for its own wait before the next. */
  failures: number;
  /** The next attempt on the same connection, while one is waiting. */
  retry: ReturnType<typeof setTimeout> | undefined;
}

/** What an attempt to subscribe gives when there is nothing more for it to do. */
const done = Symbol("done");

/**
 * The wait before the next attempt to open the event connection, or to make a subscription
 * again: 1 s, then 2 s, then 3 s each time. Short, so that a frame hears again within a few
 * seconds of the platform coming back; and a call that reaches the platform meanwhile cuts the
 * connection's wait short (`heard`).
 */
export const retryMs = (attempt: number) => Math.min(1000 * 2 ** attempt, 3_000);

/** Runs a frontend's callback; what it throws is logged, and the connection carries on. */
const run = (callback: () => void) => {
  try {
    callback();
  } catch (error) {
    console.error(error);
  }
};

/**
 * Whether the platform refuses a subscription for good (a missing permission, a topic that is
 * not there), rather than for now (signed out, a lost connection, a backend restarting).
 */
const refusedForGood = (error: unknown): error is BbError =>
  error instanceof BbError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 408, 410, 429].includes(error.status) &&
  error.name !== "UnknownConnection";

/**
 * The frame's one event connection, opened when a subscription needs it. One loop opens it,
 * and opens it again whenever it ends, waiting longer after each failed attempt, for as long as
 * there is a subscription; it stops when the person is signed out.
 */
const events = (
  workspace: string,
  authorized: (url: string, init?: RequestInit) => Promise<Response>,
  newToken: () => Promise<string | undefined>,
  setState: (state: ConnectionState) => void,
) => {
  const subscriptions = new Map<string, Subscription>();
  const base = `/api/w/${encodeURIComponent(workspace)}`;
  let signedOut = false;
  /** The open connection's id, once its `open` event has arrived. */
  let current: string | undefined;
  /** Ends the current attempt, so that the loop opens a new connection. */
  let cut: (() => void) | undefined;
  /** Who waits for the next connection to open. */
  let waiting: Array<{ resolve: (id: string) => void; reject: (error: unknown) => void }> = [];
  let running = false;
  /** Cuts the wait before the next attempt short. */
  let wake: (() => void) | undefined;
  /** What the platform last said of the backend serving each API, and the start it named. */
  const backends = new Map<string, { state: BackendState; start: string | undefined }>();
  const backendListeners = new Map<string, Set<(state: BackendState) => void>>();
  /** The platform's word on one backend: listeners told of a change, readers of a new start. */
  const backendSaid = (api: string, state: BackendState, start: string | undefined) => {
    const before = backends.get(api);
    backends.set(api, { state, start: state === "running" ? start : before?.start });
    if (state === "running" && before?.start !== undefined && before.start !== start) {
      // A start of its own: what it had not published yet is lost.
      for (const subscription of subscriptions.values()) {
        if (!subscription.address.startsWith(`${api}/`)) continue;
        if (!subscription.established || subscription.mustRead) continue;
        if (subscription.onGone !== undefined) run(subscription.onGone);
      }
    }
    if ((before?.state ?? "running") === state) return;
    for (const listener of backendListeners.get(api) ?? []) run(() => listener(state));
  };
  /** An attempt to open the connection failed since the last one opened. */
  let unreached = false;

  const post = (action: "subscribe" | "unsubscribe", body: Record<string, unknown>) =>
    authorized(`${base}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const signedOutError = () =>
    new BbError("Unauthenticated", "You are signed out.", 401, "platform");

  /** Stops a subscription's wait to be tried again, if it is waiting. */
  const stopRetry = (subscription: Subscription) => {
    clearTimeout(subscription.retry);
    subscription.retry = undefined;
  };

  /**
   * Subscribes on connection `id`. On `PositionGone` it subscribes again from now first, and
   * only then calls `onGone`, so that what the frontend reads there misses nothing; events that
   * arrive in between are delivered after `onGone`.
   *
   * An answer that comes once connection `id` is no longer the open one changes nothing: the
   * subscription is the next connection's to make (`open` resumes one the platform has had; a
   * first one is made here, on the next connection).
   */
  const add = async (id: string, subscription: Subscription): Promise<void> => {
    const { address } = subscription;
    /**
     * Whether it is still the frontend's subscription to the address: not ended by the backend,
     * taken back or replaced while the platform was being asked. If not, nothing more of it
     * happens here, and what the platform made after all is taken back.
     */
    const wanted = () => subscriptions.get(address) === subscription;
    /** Events held back by this attempt, while it subscribes again after `PositionGone`. */
    let held: unknown[] | undefined;
    const letGo = () => {
      if (subscription.held === held) subscription.held = undefined;
    };
    const retire = (response: Response | undefined) => {
      letGo();
      if (response?.ok === true && !subscriptions.has(address)) {
        void post("unsubscribe", { connection: id, topic: address }).catch(() => undefined);
      }
    };
    /** Connection `id` ended before the answer came. */
    const handOff = async (): Promise<void> => {
      letGo();
      if (subscription.established) return;
      return add(await connection(), subscription);
    };
    /**
     * Asks the platform. When no answer comes at all, it is over here (`done`) if the
     * subscription is no longer wanted or its connection has ended; otherwise the error is thrown.
     */
    const ask = async (from: string | undefined): Promise<Response | typeof done> => {
      try {
        return await post("subscribe", {
          connection: id,
          topic: address,
          ...(from === undefined ? {} : { from }),
        });
      } catch (error) {
        letGo();
        if (!wanted()) return done;
        if (current !== id) {
          await handOff();
          return done;
        }
        throw error;
      }
    };
    // After `PositionGone`, even one whose fresh subscribe then failed, only a fresh one will do.
    let response = subscription.mustRead ? undefined : await ask(subscription.position);
    if (response === done) return;
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    if (response?.status === 410) {
      subscription.mustRead = true;
      subscription.position = undefined;
    }
    if (response === undefined || subscription.mustRead) {
      held = [];
      subscription.held = held;
      response = await ask(undefined);
      if (response === done) return;
    }
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    if (!response.ok) {
      letGo();
      throw await failure(response);
    }
    const { position } = (await response.json()) as { position: string };
    if (!wanted()) return retire(response);
    if (current !== id) return handOff();
    subscription.failures = 0;
    subscription.position ??= position;
    subscription.established = true;
    if (subscription.mustRead) {
      const arrived = held ?? [];
      letGo();
      subscription.mustRead = false;
      if (subscription.onGone !== undefined) run(subscription.onGone);
      for (const event of arrived) run(() => subscription.handler(event));
    }
  };

  /** Subscribes again on a new connection, from the last position seen. */
  const resume = async (id: string, subscription: Subscription) => {
    try {
      await add(id, subscription);
    } catch (error) {
      if (subscriptions.get(subscription.address) !== subscription) return;
      if (refusedForGood(error)) {
        subscriptions.delete(subscription.address);
        const onRefused = subscription.onRefused;
        if (onRefused !== undefined) run(() => onRefused(error));
      } else if (
        error instanceof BbError &&
        (error.name === "UnknownConnection" || error.status === 401)
      ) {
        // The connection itself is gone, or the sign-in is (refused even with a new token): a
        // new connection resumes everything, or finds out the person is signed out.
        if (current === id) cut?.();
      } else if (current === id) {
        // Refused for now (its backend is down, say): this one alone is tried again on the
        // same connection, waiting longer each time; the others carry on as they are.
        stopRetry(subscription);
        subscription.retry = setTimeout(
          () => {
            subscription.retry = undefined;
            if (subscriptions.get(subscription.address) === subscription && current === id) {
              void resume(id, subscription);
            }
          },
          retryMs(subscription.failures++),
        );
      }
    }
  };

  /** One connection, from opening to its end. */
  const attempt = async (): Promise<{ opened: boolean; closed: boolean; error: unknown }> => {
    let opened = false;
    let closed = false;
    const abort = new AbortController();
    cut = () => abort.abort();
    let reader: ReadableStreamDefaultReader<string> | undefined;
    try {
      const response = await authorized(`${base}/events`, {
        method: "POST",
        signal: abort.signal,
      });
      if (!response.ok || response.body === null) throw await failure(response);
      reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffered += value;
        let end: number;
        while ((end = buffered.indexOf("\n\n")) >= 0) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data: "))
            .map((line) => line.slice(6))
            .join("\n");
          if (data === "") continue; // a keep-alive
          const message = JSON.parse(data);
          if (message.type === "open") {
            opened = true;
            setState("live");
            current = String(message.connection);
            if (unreached) {
              // The platform could not be reached since the last connection: it may have
              // started again, and kept nothing of before. Asked from an old position it would
              // refuse it (`PositionGone`, a failed request in the browser's console), so every
              // subscription is made afresh, and read again (`onGone`). The starts its backends
              // are named by are new too: that is not a second reason to read.
              unreached = false;
              for (const known of backends.values()) known.start = undefined;
              for (const subscription of subscriptions.values()) {
                if (!subscription.established) continue;
                subscription.mustRead = true;
                subscription.position = undefined;
              }
            }
            const waiters = waiting;
            waiting = [];
            for (const waiter of waiters) waiter.resolve(current);
            for (const subscription of subscriptions.values()) {
              stopRetry(subscription);
              if (subscription.established) void resume(current, subscription);
            }
          } else if (message.type === "backend" && typeof message.api === "string") {
            backendSaid(
              message.api,
              message.state === "stopped" ? "stopped" : "running",
              typeof message.start === "string" ? message.start : undefined,
            );
          } else if (message.type === "closed") {
            // Access was taken away; the shell is asked once the connection has ended.
            closed = true;
          } else if (message.type === "ended" && typeof message.topic === "string") {
            // The backend ended this one subscription (access to it was taken away): it is
            // over, and the rest carry on.
            const subscription = subscriptions.get(message.topic);
            if (subscription === undefined) continue;
            subscriptions.delete(message.topic);
            stopRetry(subscription);
            const error = new BbError(
              String(message.error?.name ?? "Forbidden"),
              String(message.error?.message ?? "Your access to this has ended."),
              403,
              "platform",
            );
            if (subscription.onRefused !== undefined) run(() => subscription.onRefused!(error));
          } else if (typeof message.topic === "string") {
            const subscription = subscriptions.get(message.topic);
            if (subscription === undefined) continue;
            subscription.position = message.position;
            if (subscription.held !== undefined) subscription.held.push(message.event);
            else run(() => subscription.handler(message.event));
          }
        }
      }
      return {
        opened,
        closed,
        error: new BbError("Failed", "The event connection closed.", 0, "platform"),
      };
    } catch (error) {
      // Refused even with a new token from the shell: this sign-in is over.
      if (error instanceof BbError && error.status === 401) signedOut = true;
      return { opened, closed, error };
    } finally {
      current = undefined;
      cut = undefined;
      // What waited to be tried again on this connection is the next one's to resume.
      for (const subscription of subscriptions.values()) stopRetry(subscription);
      abort.abort();
      void reader?.cancel().catch(() => undefined);
    }
  };

  const loop = async () => {
    running = true;
    let failures = 0;
    let first = true;
    while (!signedOut && (subscriptions.size > 0 || waiting.length > 0)) {
      setState(first ? "connecting" : "reconnecting");
      first = false;
      const { opened, closed, error } = await attempt();
      if (closed) {
        // Ask the shell, which shows sign-in if access is gone; if it cannot say, carry on.
        try {
          signedOut = (await newToken()) === undefined;
        } catch {
          // Unavailable: the next attempt finds out.
        }
      }
      if (opened) failures = 0;
      else {
        unreached = true;
        // Whoever waited for this attempt is told; the loop carries on for the others.
        const waiters = waiting;
        waiting = [];
        for (const waiter of waiters) waiter.reject(error);
      }
      if (signedOut || (subscriptions.size === 0 && waiting.length === 0)) break;
      setState(opened || failures > 0 ? "reconnecting" : "connecting");
      await new Promise<void>((done) => {
        const timer = setTimeout(done, retryMs(failures++));
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      wake = undefined;
    }
    running = false;
    // Nothing left to connect for: nothing is pending.
    setState(signedOut ? "signed-out" : "live");
    const waiters = waiting;
    waiting = [];
    for (const waiter of waiters) waiter.reject(signedOutError());
  };

  /** The open connection's id, opening one if there is none. */
  const connection = (): Promise<string> => {
    if (current !== undefined) return Promise.resolve(current);
    if (signedOut) return Promise.reject(signedOutError());
    const opened = new Promise<string>((resolve, reject) => waiting.push({ resolve, reject }));
    if (!running) void loop();
    else wake?.();
    return opened;
  };

  return {
    /** The platform answered a request: a connection waiting to try again tries now. */
    heard: () => wake?.(),
    onBackend: (api: string, listener: (state: BackendState) => void) => {
      let listeners = backendListeners.get(api);
      if (listeners === undefined) backendListeners.set(api, (listeners = new Set()));
      const one = (state: BackendState) => listener(state);
      listeners.add(one);
      run(() => listener(backends.get(api)?.state ?? "running"));
      return () => void listeners.delete(one);
    },
    /** The person is signed out: no more attempts. */
    end: () => {
      signedOut = true;
      for (const subscription of subscriptions.values()) stopRetry(subscription);
      cut?.();
      wake?.();
    },
    subscribe: async (
      address: string,
      handler: (event: unknown) => void,
      options: { onGone?: () => void; onRefused?: (error: BbError) => void },
    ) => {
      const subscription: Subscription = {
        address,
        handler,
        onGone: options.onGone,
        onRefused: options.onRefused,
        position: undefined,
        established: false,
        mustRead: false,
        held: undefined,
        failures: 0,
        retry: undefined,
      };
      subscriptions.set(address, subscription);
      try {
        await add(await connection(), subscription);
      } catch (error) {
        if (subscriptions.get(address) === subscription) subscriptions.delete(address);
        throw error;
      }
      return () => {
        if (subscriptions.get(address) !== subscription) return;
        subscriptions.delete(address);
        stopRetry(subscription);
        if (current !== undefined) {
          void post("unsubscribe", { connection: current, topic: address }).catch(() => undefined);
        }
      };
    },
  };
};
