/**
 * app-kit for a frontend in a frame (docs/protocol/4-frames.md):
 *
 *   const bb = await connect()
 *   const hello = bb.api<HelloApi>("app.bb.hello")
 *   const { name } = await hello.call("whoami", {})
 *
 * `connect` tells the shell the app is ready and waits for `init`. Calls go to the server the
 * frame was loaded from, carry the frame token, ask the shell for a new token when it is within a
 * minute of expiring or a call answers `Unauthenticated`, and fail with a `BbError` named as the
 * platform or the app named it.
 *
 * A frame keeps its route in memory: `history.pushState` is refused in a sandboxed document by
 * WebKit. Tell the shell with `navigate`, and follow `onNavigate` for back and forward.
 */
import type { Api, InputOf, OperationName, OutputOf } from "./api.ts";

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
  /** Tells the shell the app's route changed, so the address bar shows it. */
  navigate(path: string, options?: { replace?: boolean }): void;
  /** Runs `listener` when the person goes back or forward. Returns a function that stops it. */
  onNavigate(listener: (path: string) => void): () => void;
  setTitle(title: string): void;
}

type Message = { bb: 1; type: string; [key: string]: unknown };

export const connect = (): Promise<Session> =>
  new Promise((resolve) => {
    const shell = window.parent;
    const post = (message: Record<string, unknown>) =>
      shell.postMessage({ bb: 1, ...message }, "*");
    const navigateListeners = new Set<(path: string) => void>();
    let tokenWaiters: Array<(token: string | undefined) => void> = [];
    let token = "";
    let expiresAt = 0;

    window.addEventListener("message", (event) => {
      if (event.source !== shell) return;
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
    });

    const newToken = () =>
      new Promise<string | undefined>((done) => {
        tokenWaiters.push(done);
        if (tokenWaiters.length === 1) post({ type: "token" });
      });

    const currentToken = async () => {
      if (expiresAt - Date.now() / 1000 < 60) return newToken();
      return token;
    };

    const session = (init: Message): Session => ({
      me: init["me"] as Me,
      app: init["app"] as Session["app"],
      home: String(init["home"]),
      workspaces: init["workspaces"] as Workspace[],
      path: String(init["path"] ?? "/"),
      api: <A extends Api>(name: string, options: { workspace?: string } = {}): Client<A> => ({
        call: async (operation, input) => {
          const workspace = options.workspace ?? String(init["home"]);
          const send = async (bearer: string | undefined) => {
            if (bearer === undefined) {
              throw new BbError("Unauthenticated", "You are signed out.", 401, "platform");
            }
            return fetch(`/api/w/${encodeURIComponent(workspace)}/${name}/${operation}`, {
              method: "POST",
              headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
              body: JSON.stringify(input),
            });
          };
          let response = await send(await currentToken());
          if (response.status === 401) response = await send(await newToken());
          const body = await response.json().catch(() => undefined);
          if (response.ok) return body;
          const error = body?.error ?? {};
          throw new BbError(
            String(error.name ?? "Failed"),
            String(error.message ?? "Something went wrong."),
            response.status,
            error.from === "app" ? "app" : "platform",
          );
        },
      }),
      navigate: (path, options = {}) =>
        post({ type: "navigate", path, replace: options.replace === true }),
      onNavigate: (listener) => {
        navigateListeners.add(listener);
        return () => navigateListeners.delete(listener);
      },
      setTitle: (title) => post({ type: "title", title }),
    });

    post({ type: "ready" });
  });
