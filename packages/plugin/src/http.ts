import { defineService, local } from "./contract.js";

export type HttpAuth = "local" | "token" | "none";
export type HttpCaller =
  | { kind: "machine"; hostId: string | null }
  | { kind: "owner"; serverHostId: string | null }
  | { kind: "other" };
export interface HttpCall {
  readonly request: Request;
  readonly caller: HttpCaller;
  readonly signal: AbortSignal;
}
export type HttpHandler = (call: HttpCall) => Response | Promise<Response>;

export interface SocketPeer {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly readyState: number;
}
export interface SocketEvents {
  onOpen?(peer: SocketPeer): void | Promise<void>;
  onMessage?(peer: SocketPeer, data: string | Uint8Array): void | Promise<void>;
  onClose?(
    peer: SocketPeer,
    event: { code: number; reason: string },
  ): void | Promise<void>;
  onError?(peer: SocketPeer, error: Error): void;
}
export type SocketHandler = (call: {
  request: Request;
  url: URL;
  headers: Headers;
  signal: AbortSignal;
}) => SocketEvents;
export const Http = defineService("plugin/http", {
  route:
    local<
      (
        method: string,
        path: string,
        handler: HttpHandler,
        options?: { auth?: HttpAuth; oauthScope?: string },
      ) => void
    >(),
  websocket:
    local<
      (
        path: string,
        handler: SocketHandler,
        options?: { auth?: HttpAuth },
      ) => void
    >(),
});
