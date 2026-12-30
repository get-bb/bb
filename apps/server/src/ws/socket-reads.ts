import {
  socketReadConcurrency,
  socketReadLimit,
  socketReadRequest,
} from "@bb/server-contract";
import { decodeSocketPayload } from "./decode-payload.js";

interface Socket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export function createSocketReads(
  until: number,
  dispatch: (
    path: string,
    body: string,
    signal: AbortSignal,
  ) => Promise<Response>,
) {
  const lifetime = new AbortController();
  let lastId = 0;
  let active = 0;
  const deadline = performance.now() + Math.min(30_000, until - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    clearTimeout(timer);
    lifetime.abort();
  }
  function stop(socket: Socket) {
    if (lifetime.signal.aborted) return;
    dispose();
    socket.close(1008, "use-http");
  }
  async function receive(socket: Socket, raw: unknown) {
    if (lifetime.signal.aborted) return;
    const text = decodeSocketPayload(raw);
    if (
      !Number.isFinite(deadline) ||
      performance.now() >= deadline ||
      Date.now() >= until ||
      active >= socketReadConcurrency ||
      Buffer.byteLength(text) > socketReadLimit
    )
      return stop(socket);
    const parsed = socketReadRequest.safeParse(JSON.parse(text));
    if (!parsed.success || parsed.data.id <= lastId) return stop(socket);
    const { id, method, body } = parsed.data;
    lastId = id;
    active++;
    try {
      const plugin = method === "svc.connect.status" ? "connect" : "bb--git";
      const response = await dispatch(
        "/api/v1/plugins/" + plugin + "/rpc/" + method,
        body,
        lifetime.signal,
      );
      if (
        !response.headers.get("content-type")?.startsWith("application/json") ||
        response.headers.has("set-cookie")
      ) {
        await response.body?.cancel();
        return stop(socket);
      }
      const reply = JSON.stringify({
        id,
        status: response.status,
        body: await response.text(),
      });
      if (lifetime.signal.aborted) return;
      if (
        Buffer.byteLength(reply) > 65_536 ||
        performance.now() >= deadline ||
        Date.now() >= until
      )
        return stop(socket);
      socket.send(reply);
    } finally {
      active--;
    }
  }
  return {
    open(socket: Socket) {
      if (!Number.isFinite(deadline) || deadline <= performance.now())
        return stop(socket);
      timer = setTimeout(() => stop(socket), deadline - performance.now());
      socket.send(JSON.stringify({ ready: true }));
    },
    message(socket: Socket, raw: unknown) {
      void receive(socket, raw).catch(() => stop(socket));
    },
    dispose,
  };
}
