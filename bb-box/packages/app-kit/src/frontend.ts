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
 * WebKit. Tell the shell with `navigate`, and follow `onNavigate` for back and forward; `open`
 * asks the shell to show another app at an address of its own.
 *
 * The shell says whether it draws itself light or dark: `onTheme`, which @bb-box/ui's provider
 * follows (app-kit/react's `useTheme`).
 */
import type {
  Api,
  EventOf,
  InputOf,
  OperationName,
  OutputOf,
  TopicName,
} from "./api.ts";
import {
  type BackendState,
  BbError,
  type ConnectionState,
  events,
  failure,
  run,
} from "./live.ts";

export {
  type BackendState,
  BbError,
  type ConnectionState,
  retryMs,
} from "./live.ts";

export interface Me {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: "owner" | "member";
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly apis: Record<
    string,
    { readonly operations: string[]; readonly topics: string[] }
  >;
}

/** How long a call may wait for its answer, unless the call says otherwise. */
export const callTimeoutMs = 30_000;

export interface CallOptions {
  /**
   * How long to wait for the answer, in milliseconds (default 30 s; `Infinity` for no limit).
   * Past it the call fails with `Unavailable`, as when the platform cannot be reached.
   */
  timeoutMs?: number;
  /**
   * Calls it off: the call rejects with the signal's reason (an `AbortError` unless the caller
   * gave another), never `Unavailable`, and nothing more is asked for it.
   */
  signal?: AbortSignal;
  /**
   * Sends it with the browser's `keepalive`, so that it still leaves if the page goes now (on
   * `pagehide`, or the frame removed). A browser takes about 64 KB of such bodies in flight at
   * once; a call it refuses is sent once more without it.
   */
  keepalive?: boolean;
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

/** How the shell draws itself now, and so how a page in its frame should. */
export type Theme = "light" | "dark";

/**
 * The theme the shell put on the frame's address (`?bb-theme=`, docs/protocol/4-frames.md,
 * "Light and dark"): how the shell drew itself when it loaded the frame, for a page to be drawn
 * in before `connect` has answered. Undefined outside a frame. A page's first paint wants it
 * before any module has run: the starter's `index.html` reads it in a script of its own.
 */
export const addressTheme = (): Theme | undefined => {
  const theme = new URLSearchParams(globalThis.location?.search ?? "").get(
    "bb-theme",
  );
  return theme === "light" || theme === "dark" ? theme : undefined;
};

export interface Session {
  readonly me: Me;
  readonly app: { readonly id: string; readonly name: string };
  /** The workspace this app was opened in. */
  readonly home: string;
  /**
   * Every workspace, with the operations and topics of each API the app may use there: from
   * `init`, and kept current as the workspace's apps change (an `apis` message).
   */
  readonly workspaces: ReadonlyArray<Workspace>;
  /**
   * Follows `workspaces`: called each time the shell says the workspace's apps changed (one
   * installed, replaced or removed), with the list as it is now. Returns a function that stops it.
   */
  onApis(listener: (workspaces: ReadonlyArray<Workspace>) => void): () => void;
  /** Where the app should start, from the shell's address: path, query and fragment. */
  readonly path: string;
  /** A client for one API, in the home workspace unless another is named. */
  api<A extends Api>(
    name: A["name"],
    options?: { workspace?: string },
  ): Client<A>;
  /** Raw routes of an app (this one unless another is named), in the home workspace. */
  raw(appId?: string): Raw;
  /**
   * Tells the shell the app's route changed (`/path`, with a `?query` and `#fragment` if it has
   * them), so the address bar shows it.
   */
  navigate(path: string, options?: { replace?: boolean }): void;
  /** Runs `listener` when the person goes back or forward. Returns a function that stops it. */
  onNavigate(listener: (path: string) => void): () => void;
  /**
   * Asks the shell to show an app (another, or this one) at its own address (`/path`, with a
   * `?query` and `#fragment` if it has them; `/` if none is given), as a click on its link
   * would. Resolves once the shell has done it; rejects with `NotFound` for an app this
   * workspace does not run, and `InvalidInput` for an address the shell would not keep.
   */
  open(appId: string, path?: string): Promise<void>;
  /** How the shell draws itself now: light or dark. */
  readonly theme: Theme;
  /**
   * Follows the shell's light or dark: called at once with how it draws itself now, then each
   * time that changes. Returns a function that stops it.
   */
  onTheme(listener: (theme: Theme) => void): () => void;
  setTitle(title: string): void;
  /**
   * Follows the frame's link to the platform: `connecting` while its event connection first
   * opens, `live` while it is open (or none is needed), `reconnecting` after it dropped, and
   * `signed-out` once the person is signed out (the shell then shows sign-in in place of the
   * frame). Called at once with the current state. Returns a function that stops it.
   */
  onState(listener: (state: ConnectionState) => void): () => void;
  /**
   * Everyone in the home workspace now, in the order they joined (docs/protocol/4-frames.md,
   * "The members"). Rejects with a `BbError` as a call does.
   */
  members(): Promise<Me[]>;
}

type Message = { bb: 1; type: string; [key: string]: unknown };

/** How long to wait for the shell to answer a token request, and how many times to ask. */
const tokenAskMs = 5000;
const tokenAsks = 3;

const unavailable = () =>
  new BbError(
    "Unavailable",
    "The platform cannot be reached right now.",
    503,
    "platform",
  );

/**
 * The element a frame is in, `window.frameElement`, is null in an app's frame, whose origin is
 * never its parent's (the shell sandboxes it without `allow-same-origin`). WebKit says so with a
 * security error in the console at every read, and Astryx's dialogs and menus read it to give
 * focus back; so here it is null without asking the browser.
 */
const quietFrameElement = () => {
  if (typeof window === "undefined") return;
  try {
    Object.defineProperty(window, "frameElement", {
      configurable: true,
      get: () => null,
    });
  } catch {
    // Kept as the browser has it.
  }
};

export const connect = (): Promise<Session> =>
  new Promise((resolve) => {
    quietFrameElement();
    // The shell gets one `ready` with a port; everything after goes over that port, which only
    // this document holds (docs/protocol/4-frames.md).
    const channel = new MessageChannel();
    const shell = channel.port1;
    const post = (message: Record<string, unknown>) =>
      shell.postMessage({ bb: 1, ...message });
    // Keys inside an opaque frame never bubble to its shell. Use the document's own port.
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "k"
        ) {
          event.preventDefault();
          event.stopImmediatePropagation();
          post({ type: "search" });
        }
      },
      true,
    );
    const navigateListeners = new Set<(path: string) => void>();
    // Until `init`: the theme the shell put on the frame's address (addressTheme).
    let theme: Theme = addressTheme() ?? "light";
    const themeListeners = new Set<(theme: Theme) => void>();
    let workspaces: ReadonlyArray<Workspace> = [];
    const apisListeners = new Set<
      (workspaces: ReadonlyArray<Workspace>) => void
    >();
    /** The `open`s the shell has not answered yet, by the number each was asked with. */
    const opening = new Map<
      number,
      { resolve: () => void; reject: (error: BbError) => void }
    >();
    let opens = 0;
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
      if (typeof message !== "object" || message === null || message.bb !== 1)
        return;
      if (message.type === "init") {
        token = String(message["token"]);
        expiresAt = Number(message["expiresAt"]);
        if (message["theme"] === "dark") theme = "dark";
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
        for (const listener of navigateListeners)
          listener(String(message["path"]));
      } else if (message.type === "apis") {
        if (!Array.isArray(message["workspaces"])) return;
        workspaces = message["workspaces"] as Workspace[];
        for (const listener of apisListeners) run(() => listener(workspaces));
      } else if (message.type === "theme") {
        const next: Theme = message["theme"] === "dark" ? "dark" : "light";
        if (next === theme) return;
        theme = next;
        for (const listener of themeListeners) run(() => listener(next));
      } else if (message.type === "open") {
        const asked = opening.get(Number(message["ask"]));
        if (asked === undefined) return;
        opening.delete(Number(message["ask"]));
        const refusal = message["refusal"] as
          | { name?: unknown; message?: unknown }
          | undefined;
        if (refusal === undefined) asked.resolve();
        else {
          const name = String(refusal.name);
          asked.reject(
            new BbError(
              name,
              String(refusal.message),
              name === "NotFound" ? 404 : 400,
              "platform",
            ),
          );
        }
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

    /**
     * The token to send with, a new one when it has under a minute left. A keepalive request
     * takes the one it has until it has expired: it may be made as the page goes (`pagehide`),
     * when asking the shell would not come back in time.
     */
    const currentToken = async (keepalive = false) => {
      const left = expiresAt - Date.now() / 1000;
      if (left < (keepalive ? 0 : 60)) return newToken();
      return token;
    };

    /**
     * A request with the token, asked again once with a new token if it answers 401. One that
     * cannot reach the platform at all is `Unavailable`; an answer is the platform's. Once its
     * signal has called it off, nothing more is asked for it.
     */
    const authorized = async (url: string, init: RequestInit = {}) => {
      const reach = async (request: RequestInit) => {
        try {
          return await fetch(url, request);
        } catch (error) {
          // The caller's own abort stays an abort.
          if (init.signal?.aborted) throw error;
          // A browser refuses a keepalive request over its limit (about 64 KB of bodies in
          // flight) with the TypeError of a network failure: sent once more without keepalive.
          if (request.keepalive && error instanceof TypeError) {
            return reach({ ...request, keepalive: false });
          }
          // Anything else never reached the platform.
          throw unavailable();
        }
      };
      const send = async (bearer: string | undefined) => {
        if (bearer === undefined) {
          throw new BbError(
            "Unauthenticated",
            "You are signed out.",
            401,
            "platform",
          );
        }
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${bearer}`);
        const response = await reach({ ...init, headers });
        // The platform is there: an event connection waiting to try again tries now.
        platformAnswered();
        return response;
      };
      const response = await send(await currentToken(init.keepalive));
      if (response.status !== 401) return response;
      // Called off meanwhile: no new token is asked for. (A request made with a signal already
      // aborted is not sent: fetch rejects with its reason.)
      init.signal?.throwIfAborted();
      return send(await newToken());
    };

    const session = (init: Message): Session => {
      const home = String(init["home"]);
      workspaces = init["workspaces"] as Workspace[];
      const live = events(home, authorized, newToken, setState);
      endEvents = live.end;
      platformAnswered = live.heard;
      return {
        me: init["me"] as Me,
        app: init["app"] as Session["app"],
        home,
        get workspaces() {
          return workspaces;
        },
        onApis: (listener) => {
          apisListeners.add(listener);
          return () => apisListeners.delete(listener);
        },
        path: String(init["path"] ?? "/"),
        api: <A extends Api>(
          name: string,
          options: { workspace?: string } = {},
        ): Client<A> => ({
          call: async (operation, input, callOptions = {}) => {
            const workspace = options.workspace ?? home;
            const limit = callOptions.timeoutMs ?? callTimeoutMs;
            const { signal: caller, keepalive = false } = callOptions;
            caller?.throwIfAborted();
            // A call that gets no answer (a connection left half open, say) does not wait for
            // ever: past its limit it is Unavailable, and what it was waiting on is stopped. One
            // its caller calls off rejects with the caller's reason.
            const abort = new AbortController();
            const late = new Promise<never>((_, reject) => {
              abort.signal.addEventListener("abort", () =>
                reject(
                  caller?.aborted
                    ? caller.reason
                    : new BbError(
                        "Unavailable",
                        `No answer came from the platform in ${limit / 1000} seconds.`,
                        503,
                        "platform",
                      ),
                ),
              );
            });
            late.catch(() => undefined);
            const callOff = () => abort.abort(caller?.reason);
            caller?.addEventListener("abort", callOff);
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
                  keepalive,
                },
              );
              if (response.ok) return response.json();
              throw await failure(response);
            };
            try {
              return await Promise.race([answer(), late]);
            } finally {
              clearTimeout(timer);
              caller?.removeEventListener("abort", callOff);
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
              authorized(address(path).href, {
                ...request,
                redirect: "manual",
              }),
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
        open: (appId, path = "/") =>
          new Promise<void>((resolve, reject) => {
            const ask = ++opens;
            opening.set(ask, { resolve, reject });
            post({ type: "open", app: appId, path, ask });
          }),
        get theme() {
          return theme;
        },
        onTheme: (listener) => {
          themeListeners.add(listener);
          run(() => listener(theme));
          return () => themeListeners.delete(listener);
        },
        setTitle: (title) => post({ type: "title", title }),
        onState: (listener) => {
          stateListeners.add(listener);
          run(() => listener(state));
          return () => stateListeners.delete(listener);
        },
        members: async () => {
          const response = await authorized(
            `/api/w/${encodeURIComponent(home)}/members`,
            {
              signal: AbortSignal.timeout(callTimeoutMs),
            },
          ).catch((error: unknown) => {
            throw error instanceof BbError ? error : unavailable();
          });
          if (!response.ok) throw await failure(response);
          return ((await response.json()) as { members: Me[] }).members;
        },
      };
    };

    window.parent.postMessage({ bb: 1, type: "ready" }, "*", [channel.port2]);
  });
