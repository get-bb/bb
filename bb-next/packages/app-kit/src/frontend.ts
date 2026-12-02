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
 * platform or the app named it.
 *
 * All subscriptions share the frame's one event connection. If it drops, it is opened again and
 * every subscription resumes from the last position it saw; when that is no longer kept, the
 * subscription's `onGone` runs so the frontend can read the current state again.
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

export interface Client<A extends Api> {
  call<K extends OperationName<A>>(operation: K, input: InputOf<A, K>): Promise<OutputOf<A, K>>;
  /**
   * Subscribes to a topic (with its key, if it is keyed). Resolves once the platform has the
   * subscription, so reading the current state after it misses nothing. Resolves to a function
   * that unsubscribes.
   */
  subscribe<T extends TopicName<A>>(
    topic: T,
    key: string | undefined,
    handler: (event: EventOf<A, T>) => void,
    options?: { onGone?: () => void },
  ): Promise<() => void>;
}

/** An app's raw routes, called with the frame token (docs/protocol/3-live.md). */
export interface Raw {
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** A WebSocket to the route, with the token as a subprotocol. */
  socket(path: string): Promise<WebSocket>;
}

export interface Session {
  readonly me: Me;
  readonly app: { readonly id: string; readonly name: string };
  /** The workspace this app was opened in. */
  readonly home: string;
  readonly workspaces: ReadonlyArray<Workspace>;
  /** Where the app should start, from the shell's address. */
  readonly path: string;
  /** A client for one API, in the home workspace unless another is named. */
  api<A extends Api>(name: A["name"], options?: { workspace?: string }): Client<A>;
  /** Raw routes of an app (this one unless another is named), in the home workspace. */
  raw(appId?: string): Raw;
  /** Tells the shell the app's route changed, so the address bar shows it. */
  navigate(path: string, options?: { replace?: boolean }): void;
  /** Runs `listener` when the person goes back or forward. Returns a function that stops it. */
  onNavigate(listener: (path: string) => void): () => void;
  setTitle(title: string): void;
}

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

export const connect = (): Promise<Session> =>
  new Promise((resolve) => {
    // The shell gets one `ready` with a port; everything after goes over that port, which only
    // this document holds (docs/protocol/4-frames.md).
    const channel = new MessageChannel();
    const shell = channel.port1;
    const post = (message: Record<string, unknown>) => shell.postMessage({ bb: 1, ...message });
    const navigateListeners = new Set<(path: string) => void>();
    let tokenWaiters: Array<(token: string | undefined) => void> = [];
    let token = "";
    let expiresAt = 0;

    shell.onmessage = (event) => {
      const message = event.data as Message;
      if (typeof message !== "object" || message === null || message.bb !== 1) return;
      if (message.type === "init") {
        token = String(message["token"]);
        expiresAt = Number(message["expiresAt"]);
        resolve(session(message));
      } else if (message.type === "token" || message.type === "signed-out") {
        if (message.type === "token") {
          token = String(message["token"]);
          expiresAt = Number(message["expiresAt"]);
        }
        const waiters = tokenWaiters;
        tokenWaiters = [];
        for (const waiter of waiters) waiter(message.type === "token" ? token : undefined);
      } else if (message.type === "navigate") {
        for (const listener of navigateListeners) listener(String(message["path"]));
      }
    };

    /** A new token from the shell; undefined when the person is signed out. */
    const newToken = () =>
      new Promise<string | undefined>((done) => {
        tokenWaiters.push(done);
        if (tokenWaiters.length === 1) post({ type: "token" });
      });

    const currentToken = async () => {
      if (expiresAt - Date.now() / 1000 < 60) return newToken();
      return token;
    };

    /** A request with the token, asked again once with a new token if it answers 401. */
    const authorized = async (url: string, init: RequestInit = {}) => {
      const send = async (bearer: string | undefined) => {
        if (bearer === undefined) {
          throw new BbError("Unauthenticated", "You are signed out.", 401, "platform");
        }
        const headers = new Headers(init.headers);
        headers.set("authorization", `Bearer ${bearer}`);
        return fetch(url, { ...init, headers });
      };
      const response = await send(await currentToken());
      return response.status === 401 ? send(await newToken()) : response;
    };

    const session = (init: Message): Session => {
      const home = String(init["home"]);
      const live = events(home, authorized, newToken);
      return {
        me: init["me"] as Me,
        app: init["app"] as Session["app"],
        home,
        workspaces: init["workspaces"] as Workspace[],
        path: String(init["path"] ?? "/"),
        api: <A extends Api>(name: string, options: { workspace?: string } = {}): Client<A> => ({
          call: async (operation, input) => {
            const workspace = options.workspace ?? home;
            const response = await authorized(
              `/api/w/${encodeURIComponent(workspace)}/${name}/${operation}`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(input),
              },
            );
            if (response.ok) return response.json();
            throw await failure(response);
          },
          subscribe: (topic, key, handler, options = {}) =>
            live.subscribe(
              `${name}/${topic}${key === undefined ? "" : `/${key}`}`,
              handler as (event: unknown) => void,
              options.onGone,
            ),
        }),
        raw: (appId = (init["app"] as Session["app"]).id) => {
          const base = `/api/w/${encodeURIComponent(home)}/raw/${appId}`;
          return {
            fetch: (path, request) => authorized(base + path, request),
            socket: async (path) => {
              const bearer = await currentToken();
              const url = new URL(base + path, location.href);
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
      };
    };

    window.parent.postMessage({ bb: 1, type: "ready" }, "*", [channel.port2]);
  });

interface Subscription {
  readonly handler: (event: unknown) => void;
  readonly onGone: (() => void) | undefined;
  /** The last position seen, to resume from after a reconnect. */
  position: string | undefined;
}

/** The frame's one event connection, opened when the first subscription needs it. */
const events = (
  workspace: string,
  authorized: (url: string, init?: RequestInit) => Promise<Response>,
  newToken: () => Promise<string | undefined>,
) => {
  const subscriptions = new Map<string, Subscription>();
  let connection: Promise<string> | undefined;
  let signedOut = false;
  const base = `/api/w/${encodeURIComponent(workspace)}`;

  const post = (action: "subscribe" | "unsubscribe", body: Record<string, unknown>) =>
    authorized(`${base}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  /** Subscribes on the current connection; on `PositionGone`, from now, after `onGone`. */
  const add = async (id: string, address: string, subscription: Subscription) => {
    let response = await post("subscribe", {
      connection: id,
      topic: address,
      ...(subscription.position === undefined ? {} : { from: subscription.position }),
    });
    if (response.status === 410) {
      subscription.position = undefined;
      subscription.onGone?.();
      response = await post("subscribe", { connection: id, topic: address });
    }
    if (!response.ok) throw await failure(response);
    const { position } = (await response.json()) as { position: string };
    subscription.position ??= position;
  };

  const open = (): Promise<string> =>
    new Promise((resolve, reject) => {
      let opened = false;
      const reconnect = () => {
        connection = undefined;
        if (signedOut || subscriptions.size === 0) return;
        setTimeout(() => {
          const next = ensure();
          next.then(
            (id) => {
              for (const [address, subscription] of subscriptions) {
                void add(id, address, subscription).catch(() => undefined);
              }
            },
            () => undefined,
          );
        }, 1000);
      };
      void (async () => {
        try {
          const response = await authorized(`${base}/events`, { method: "POST" });
          if (!response.ok || response.body === null) throw await failure(response);
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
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
                resolve(message.connection);
              } else if (message.type === "closed") {
                // Access was taken away: ask the shell, which shows sign-in if so.
                signedOut = (await newToken()) === undefined;
              } else if (typeof message.topic === "string") {
                const subscription = subscriptions.get(message.topic);
                if (subscription === undefined) continue;
                subscription.position = message.position;
                subscription.handler(message.event);
              }
            }
          }
          if (!opened) reject(new BbError("Failed", "The event connection closed.", 0, "platform"));
          reconnect();
        } catch (error) {
          if (!opened) reject(error);
          else reconnect();
        }
      })();
    });

  const ensure = () =>
    (connection ??= open().catch((error: unknown) => {
      connection = undefined;
      throw error;
    }));

  return {
    subscribe: async (
      address: string,
      handler: (event: unknown) => void,
      onGone: (() => void) | undefined,
    ) => {
      const subscription: Subscription = { handler, onGone, position: undefined };
      subscriptions.set(address, subscription);
      try {
        await add(await ensure(), address, subscription);
      } catch (error) {
        subscriptions.delete(address);
        throw error;
      }
      return () => {
        if (subscriptions.get(address) !== subscription) return;
        subscriptions.delete(address);
        void ensure().then((id) => post("unsubscribe", { connection: id, topic: address }));
      };
    },
  };
};
