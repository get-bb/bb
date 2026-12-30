import {
  socketReadPath,
  socketReadConcurrency,
  socketReadLimit,
  socketReadMethods,
  socketReadResponse,
} from "@bb/server-contract";

export function createReadPilot(connect: () => WebSocket) {
  let connection: WebSocket | undefined;
  let ready = false;
  let retryAt = 0;
  let nextId = 0;
  const pending = new Map<number, (result: Response | undefined) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function end(socket: WebSocket) {
    if (socket !== connection) return;
    connection = undefined;
    ready = false;
    clearTimeout(timer);
    retryAt = performance.now() + 5_000 + Math.random() * 5_000;
    for (const resolve of pending.values()) resolve(undefined);
    socket.close();
  }
  function start() {
    const socket = connect();
    connection = socket;
    timer = setTimeout(() => end(socket), 3000);
    socket.onclose = socket.onerror = () => end(socket);
    socket.onmessage = (event) => {
      if (socket !== connection) return;
      try {
        if (typeof event.data !== "string" || event.data.length > 65_536)
          return end(socket);
        const frame = socketReadResponse.parse(JSON.parse(event.data));
        if ("ready" in frame) {
          if (ready) return end(socket);
          clearTimeout(timer);
          ready = true;
          timer = setTimeout(() => end(socket), 30_000);
          return;
        }
        pending.get(frame.id)?.(
          new Response(frame.body, {
            status: frame.status,
            headers: { "content-type": "application/json" },
          }),
        );
      } catch {
        end(socket);
      }
    };
  }
  return {
    close() {
      if (connection) end(connection);
    },
    async read(
      pluginId: string,
      method: string,
      body: string,
      signal?: AbortSignal,
    ): Promise<Response | undefined> {
      if (
        signal?.aborted ||
        body.length > socketReadLimit ||
        !socketReadMethods.safeParse(method).success ||
        !method.startsWith("svc." + pluginId + ".") ||
        pending.size >= socketReadConcurrency
      )
        return;
      if (!connection) {
        if (performance.now() >= retryAt) {
          try {
            start();
          } catch {
            retryAt = performance.now() + 30_000;
          }
        }
        return;
      }
      const socket = connection;
      if (
        !ready ||
        socket.readyState !== 1 ||
        socket.bufferedAmount > socketReadLimit
      )
        return;
      const id = ++nextId;
      const text = JSON.stringify({ id, method, body });
      if (new TextEncoder().encode(text).length > socketReadLimit) return;
      return new Promise((resolve) => {
        const timeout = setTimeout(() => end(socket), 5000);
        const abort = () => finish(undefined);
        const finish = (value: Response | undefined) => {
          pending.delete(id);
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          resolve(value);
        };
        pending.set(id, finish);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          socket.send(text);
        } catch {
          end(socket);
        }
      });
    },
  };
}

let pilot: ReturnType<typeof createReadPilot> | undefined;
export function trySocketRead(
  pluginId: string,
  method: string,
  body: string,
  signal?: AbortSignal,
) {
  if (
    (pluginId !== "bb--git" && pluginId !== "connect") ||
    typeof window === "undefined" ||
    window.location.protocol !== "https:" ||
    window.bbDesktop
  )
    return;
  try {
    if (window.sessionStorage.getItem("bb.connect.ws-read-pilot") !== "1") {
      pilot?.close();
      return;
    }
  } catch {
    return;
  }
  if (!pilot) {
    pilot = createReadPilot(
      () => new WebSocket("wss://" + window.location.host + socketReadPath),
    );
    window.addEventListener("pagehide", pilot.close);
  }
  return pilot.read(pluginId, method, body, signal);
}
