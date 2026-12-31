import {
  socketRpcConcurrency,
  socketRpcLimit,
  socketRpcReplyLimit,
  socketRpcRequest,
} from "@bb/server-contract";
import { decodeSocketPayload } from "./decode-payload.js";

interface Socket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export function createSocketRpc(
  until: number,
  enabled: () => boolean,
  dispatch: (
    path: string,
    body: string,
    signal: AbortSignal,
  ) => Promise<Response>,
) {
  const lifetime = new AbortController();
  const deadline = performance.now() + Math.min(30000, until - Date.now());
  let lastId = 0;
  let active = 0;
  let retired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    clearTimeout(timer);
    lifetime.abort();
  }
  function stop(socket: Socket) {
    if (lifetime.signal.aborted) return;
    dispose();
    socket.close(1000, "rpc-closed");
  }
  function remaining() {
    return Math.min(deadline - performance.now(), until - Date.now());
  }
  async function receive(socket: Socket, raw: unknown) {
    if (lifetime.signal.aborted) return;
    const text = decodeSocketPayload(raw);
    if (Buffer.byteLength(text) > socketRpcLimit) return stop(socket);
    const parsed = socketRpcRequest.safeParse(JSON.parse(text));
    if (!parsed.success || parsed.data.id <= lastId) return stop(socket);
    const { id, pluginId, method, body } = parsed.data;
    lastId = id;
    if (
      retired ||
      remaining() <= 0 ||
      active >= socketRpcConcurrency ||
      !enabled()
    ) {
      socket.send(JSON.stringify({ id, notDispatched: true }));
      return;
    }
    active++;
    try {
      const response = await dispatch(
        "/api/v1/plugins/" +
          encodeURIComponent(pluginId) +
          "/rpc/" +
          encodeURIComponent(method),
        body,
        lifetime.signal,
      );
      if (
        !response.headers.get("content-type")?.startsWith("application/json") ||
        response.headers.has("set-cookie")
      ) {
        await response.body?.cancel();
        throw new Error("Unexpected RPC response");
      }
      const reply = JSON.stringify({
        id,
        status: response.status,
        body: await response.text(),
      });
      if (Buffer.byteLength(reply) > socketRpcReplyLimit)
        throw new Error("RPC response too large");
      if (!lifetime.signal.aborted) socket.send(reply);
    } catch {
      if (!lifetime.signal.aborted)
        socket.send(
          JSON.stringify({
            id,
            status: 502,
            body: JSON.stringify({
              ok: false,
              error: {
                code: "transport_error",
                message:
                  "Plugin response unavailable. Check the result before retrying.",
              },
            }),
          }),
        );
    } finally {
      active--;
      if (retired && active === 0) stop(socket);
    }
  }
  return {
    open(socket: Socket) {
      const leaseMs = remaining();
      if (!Number.isFinite(leaseMs) || leaseMs <= 0 || !enabled())
        return stop(socket);
      timer = setTimeout(() => {
        retired = true;
        if (active === 0) stop(socket);
        else timer = setTimeout(() => stop(socket), 120000);
      }, leaseMs + 2000);
      socket.send(JSON.stringify({ ready: true, leaseMs }));
    },
    message(socket: Socket, raw: unknown) {
      void receive(socket, raw).catch(() => stop(socket));
    },
    dispose,
  };
}
