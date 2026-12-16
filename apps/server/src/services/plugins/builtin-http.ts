import { z } from "zod";
import { adoptHttpRouteResponse } from "@get-bb/plugin-sdk/internal/host-policy";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type {
  HttpHandler,
  SocketHandler,
  SocketEvents,
  SocketPeer,
} from "@get-bb/plugin/http";

type Routes = BbPluginApi["http"];
const options = z.strictObject({
  auth: z.enum(["local", "token", "none"]).optional(),
});
const routes = z.tuple([
  z.string(),
  z.string(),
  z.custom<HttpHandler>((value) => typeof value === "function"),
  options.extend({ oauthScope: z.string().optional() }).optional(),
]);
const sockets = z.tuple([
  z.string(),
  z.custom<SocketHandler>((value) => typeof value === "function"),
  options.optional(),
]);

export function registerRoute(
  http: Routes,
  lifetime: AbortSignal,
  args: unknown[],
) {
  const [method, path, handle, opts] = routes.parse(args);
  http.route(
    method,
    path,
    async (context) => {
      const request = context.req.raw;
      const signal = AbortSignal.any([lifetime, request.signal]);
      signal.throwIfAborted();
      const response = adoptHttpRouteResponse(
        await handle({
          request,
          caller: http.experimental_caller(context),
          signal,
        }),
      );
      if (signal.aborted) {
        if (response.body)
          void response.body.cancel(signal.reason).catch(() => {});
        return new Response(null, { status: 503 });
      }
      if (!response.body) return response;
      return new Response(
        response.body.pipeThrough(new TransformStream(), { signal }),
        {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        },
      );
    },
    { auth: opts?.auth, experimental_oauthScope: opts?.oauthScope },
  );
}

function scopedEvents(
  events: SocketEvents,
  lifetime: AbortSignal,
): SocketEvents {
  if (!events || typeof events !== "object" || Array.isArray(events))
    throw Error("Expected WebSocket callbacks");
  for (const key of ["onOpen", "onMessage", "onClose", "onError"] as const) {
    if (events[key] !== undefined && typeof events[key] !== "function")
      throw Error("Expected WebSocket callback " + key);
  }
  let peer: SocketPeer | undefined;
  function expose(socket: SocketPeer) {
    return (peer ??= Object.freeze({
      send(data: string | Uint8Array) {
        lifetime.throwIfAborted();
        socket.send(data);
      },
      close(code?: number, reason?: string) {
        lifetime.throwIfAborted();
        socket.close(code, reason);
      },
      get readyState() {
        return socket.readyState;
      },
    }));
  }
  return {
    onOpen(socket) {
      if (!lifetime.aborted) return events.onOpen?.(expose(socket));
    },
    onMessage(socket, data) {
      if (!lifetime.aborted) return events.onMessage?.(expose(socket), data);
    },
    onClose(socket, event) {
      return events.onClose?.(expose(socket), event);
    },
    onError(socket, error) {
      if (!lifetime.aborted) events.onError?.(expose(socket), error);
    },
  };
}

export function registerSocket(
  http: Routes,
  signal: AbortSignal,
  args: unknown[],
) {
  const [path, handler, opts] = sockets.parse(args);
  http.experimental_websocket(
    path,
    (context) => {
      signal.throwIfAborted();
      return scopedEvents(handler({ ...context, signal }), signal);
    },
    opts,
  );
}
