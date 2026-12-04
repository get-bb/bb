import type { Op } from "./contract.ts";
import { API_PREFIX, errorFromResponse, OPS_PREFIX } from "./http.ts";
import type { Door, In, Out } from "./kernel.ts";

/** Header naming the door a call came through, for the audit log. The gateway trusts only known values. */
export const DOOR_HEADER = "x-docode-door";
/** Header naming the app plugin a call was made by. The app's word, not proof. */
export const APP_PLUGIN_HEADER = "x-docode-app-plugin";

export interface OpClientOptions {
  /** The server's address. Empty for the page's own origin. */
  baseUrl?: string;
  door?: Door;
  fetch?: typeof fetch;
  /** Added to every request: a session cookie or a token, where the platform does not add one. */
  headers?: () => Record<string, string>;
}

export interface OpClient {
  call<O extends Op>(
    op: O,
    input: In<O>,
    options?: OpCallOptions,
  ): Promise<Out<O>>;
}

export interface OpCallOptions {
  signal?: AbortSignal;
  plugin?: string;
}

/** The address and request an operation is called with: its REST door when it has one. */
export function opRequest(
  op: Op,
  input: unknown,
): { method: string; path: string; body?: string } {
  const door = op.doors.http;
  if (door === undefined) {
    return {
      method: "POST",
      path: `${OPS_PREFIX}${op.name}`,
      body: JSON.stringify(input ?? {}),
    };
  }
  const rest: Record<string, unknown> = {
    ...(input as Record<string, unknown> | undefined),
  };
  const path = door.path
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (!segment.startsWith(":")) return segment;
      const name = segment.slice(1);
      const value = rest[name];
      delete rest[name];
      return encodeURIComponent(String(value));
    })
    .join("/");
  if (door.method === "GET" || door.method === "DELETE") {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(rest)) {
      if (value === undefined || value === null) continue;
      query.set(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    const search = query.size === 0 ? "" : `?${query}`;
    return { method: door.method, path: `${API_PREFIX}/${path}${search}` };
  }
  return {
    method: door.method,
    path: `${API_PREFIX}/${path}`,
    body: JSON.stringify(rest),
  };
}

/**
 * One function for every operation, for callers outside the server: the app, the CLI and other
 * programs. There is no second client library to keep in step with the server.
 */
export function createOpClient(options: OpClientOptions = {}): OpClient {
  const send = options.fetch ?? ((input, init) => fetch(input, init));
  return {
    // Typed here, not left to the context: the TypeScript 7.1 dev build tsrs is pinned to reports a
    // destructured parameter with a default as implicitly `any` (oxc-project/tsrs#664).
    async call(op, input, { signal, plugin }: OpCallOptions = {}) {
      const { method, path, body } = opRequest(op, input);
      // `credentials` is the browser's: it sends the session cookie. Other runtimes ignore it.
      const init = {
        method,
        credentials: "include",
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(options.door === undefined
            ? {}
            : { [DOOR_HEADER]: options.door }),
          ...(plugin === undefined ? {} : { [APP_PLUGIN_HEADER]: plugin }),
          ...options.headers?.(),
        },
        ...(body === undefined ? {} : { body }),
        ...(signal === undefined ? {} : { signal }),
      } as RequestInit;
      const response = await send(`${options.baseUrl ?? ""}${path}`, init);
      if (!response.ok) throw await errorFromResponse(response);
      if (response.status === 204) return null as never;
      return (await response.json()) as never;
    },
  };
}
