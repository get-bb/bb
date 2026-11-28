import { Server as HttpServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { createNodeWebSocket } from "@hono/node-ws";
import type { ServerLogger } from "../types.js";

type NodeWebSocket = ReturnType<typeof createNodeWebSocket>;

export function guardWebSocketUpgrade(args: {
  injectWebSocket: NodeWebSocket["injectWebSocket"];
  logger: Pick<ServerLogger, "debug">;
  wss: NodeWebSocket["wss"];
}): NodeWebSocket["injectWebSocket"] {
  const preUpgradeGuards = new WeakMap<
    IncomingMessage,
    {
      onClose: () => void;
      onError: (error: Error) => void;
      socket: Duplex;
    }
  >();
  args.wss.on("connection", (_ws, request) => {
    const guard = preUpgradeGuards.get(request);
    if (guard === undefined) return;
    preUpgradeGuards.delete(request);
    guard.socket.off("error", guard.onError);
    guard.socket.off("close", guard.onClose);
  });
  return (server) => {
    if (server instanceof HttpServer) {
      server.on("upgrade", (request: IncomingMessage, socket: Duplex) => {
        if (socket.listenerCount("error") > 0) return;
        const path = request.url?.split("?", 1)[0];
        const onError = (error: Error): void => {
          args.logger.debug(
            { err: error, path },
            "WebSocket upgrade socket errored before handshake completed",
          );
          socket.destroy();
        };
        const onClose = (): void => {
          preUpgradeGuards.delete(request);
          socket.off("error", onError);
        };
        preUpgradeGuards.set(request, { onClose, onError, socket });
        socket.on("error", onError);
        socket.once("close", onClose);
      });
    }
    args.injectWebSocket(server);
  };
}
