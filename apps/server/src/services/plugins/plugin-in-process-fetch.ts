import { AsyncLocalStorage } from "node:async_hooks";
import { STATUS_CODES } from "node:http";
import type { FetchImplementation } from "@bb/sdk";
import {
  eventLoopTurnIsSpent,
  waitForUnspentEventLoopTurn,
} from "../system/event-loop-turn.js";

const STREAMING_PATH_PATTERN =
  /^\/api\/v1\/(?:server\/export$|threads\/[^/]+\/export$|projects\/[^/]+\/attachments\/content$|(?:projects|environments)\/[^/]+\/(?:hosts\/[^/]+\/)?files\/|plugins\/[^/]+\/http(?:\/|$))/u;

const LOOPBACK_PEER = {
  incoming: {
    socket: { remoteAddress: "127.0.0.1", remoteFamily: "IPv4", remotePort: 0 },
  },
};

export interface InProcessFetchArgs {
  baseUrl: string;
  handle: (request: Request, env: object) => Response | Promise<Response>;
  isListening: () => boolean;
}

function inProcessUrl(
  origin: string,
  input: Parameters<FetchImplementation>[0],
  init: RequestInit | undefined,
): URL | null {
  if (input instanceof Request) return null;
  const body = init?.body ?? null;
  if (body !== null && typeof body !== "string") return null;
  const url = new URL(input);
  return url.origin === origin &&
    url.pathname.startsWith("/api/v1/") &&
    !STREAMING_PATH_PATTERN.test(url.pathname)
    ? url
    : null;
}

async function received(
  response: Response,
  signal: AbortSignal,
): Promise<Response> {
  const { body, headers, status } = response;
  const init = {
    headers,
    status,
    statusText: response.statusText || STATUS_CODES[status] || "",
  };
  if (body === null) return new Response(null, init);
  return new Response(
    headers.has("content-length")
      ? await response.arrayBuffer()
      : body.pipeThrough(new TransformStream(), { signal }),
    init,
  );
}

export function createInProcessFetch(
  args: InProcessFetchArgs,
): FetchImplementation {
  const { origin } = new URL(args.baseUrl);
  const runInServer = AsyncLocalStorage.snapshot();

  return async (input, init) => {
    const url = args.isListening() ? inProcessUrl(origin, input, init) : null;
    if (url === null) return fetch(input, init);
    const caller = init?.signal ?? null;
    caller?.throwIfAborted();
    const connection = new AbortController();
    const request = new Request(url, { ...init, signal: connection.signal });

    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => {
        reject(caller?.reason);
        runInServer(() =>
          connection.abort(new Error("Client connection prematurely closed.")),
        );
      };
      caller?.addEventListener("abort", onAbort, { once: true });
      void runInServer(async () => {
        await (eventLoopTurnIsSpent() ? waitForUnspentEventLoopTurn() : null);
        if (connection.signal.aborted) return;
        const response = await received(
          await args.handle(request, LOOPBACK_PEER),
          connection.signal,
        );
        if (response.headers.has("content-length") || response.body === null)
          caller?.removeEventListener("abort", onAbort);
        if (connection.signal.aborted) await response.body?.cancel();
        resolve(response);
      }).catch(() => {
        caller?.removeEventListener("abort", onAbort);
        resolve(
          new Response(null, { status: 500, statusText: STATUS_CODES[500] }),
        );
      });
    });
  };
}
