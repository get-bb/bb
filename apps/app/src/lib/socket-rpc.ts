import {
  socketRpcConcurrency,
  socketRpcLimit,
  socketRpcPath,
  socketRpcReplyLimit,
  socketRpcRequest,
  socketRpcResponse,
  type SystemConfigResponse,
} from "@bb/server-contract";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { appQueryClient } from "./app-query-client";
import { isMember } from "./membership";

const MAX_RETRY_DELAY_MS = 10 * 60_000;

function openChannel(
  socket: WebSocket,
  onReady: () => void,
  retire: (failed: boolean) => void,
) {
  let nextId = 0;
  let retired = false;
  let connected = false;
  let resolveReady: (value: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  const pending = new Map<
    number,
    (value: Response | Error | undefined) => void
  >();
  let timer = setTimeout(() => close(true), 1500);

  function retireChannel(failed: boolean) {
    if (retired) return;
    retired = true;
    clearTimeout(timer);
    resolveReady(false);
    retire(failed);
    if (pending.size === 0) socket.close();
  }

  function close(failed: boolean) {
    retireChannel(failed);
    for (const finish of pending.values()) {
      finish(
        new Error("Plugin connection lost. Check the result before retrying."),
      );
    }
  }
  socket.onclose = socket.onerror = () => close(true);
  socket.onmessage = (event) => {
    try {
      if (
        typeof event.data !== "string" ||
        event.data.length > socketRpcReplyLimit
      )
        return close(true);
      const frame = socketRpcResponse.parse(JSON.parse(event.data));
      if ("ready" in frame) {
        if (connected || retired) return close(true);
        connected = true;
        onReady();
        clearTimeout(timer);
        timer = setTimeout(
          () => retireChannel(false),
          Math.max(0, frame.leaseMs - 1000),
        );
        resolveReady(true);
        return;
      }
      const finish = pending.get(frame.id);
      if (!finish) return;
      if ("notDispatched" in frame) {
        finish(undefined);
        return;
      }
      finish(
        new Response(frame.body, {
          status: frame.status,
          headers: { "content-type": "application/json" },
        }),
      );
    } catch {
      close(true);
    }
  };
  return {
    retire: () => retireChannel(false),
    async call(
      pluginId: string,
      method: string,
      body: string,
      signal?: AbortSignal,
    ) {
      if (!connected && !(await ready)) return;
      if (
        retired ||
        signal?.aborted ||
        socket.readyState !== 1 ||
        socket.bufferedAmount > socketRpcLimit ||
        pending.size >= socketRpcConcurrency
      )
        return;
      const id = ++nextId;
      const text = JSON.stringify({ id, pluginId, method, body });
      if (new TextEncoder().encode(text).length > socketRpcLimit) return;
      return new Promise<Response | undefined>((resolve, reject) => {
        const abort = () => finish(new DOMException("Aborted", "AbortError"));
        const timeout = setTimeout(
          () =>
            finish(
              new Error(
                "Plugin response timed out. Check the result before retrying.",
              ),
            ),
          120000,
        );
        function finish(value: Response | Error | undefined) {
          if (!pending.delete(id)) return;
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          if (value instanceof Error) reject(value);
          else resolve(value);
          if (retired && pending.size === 0) socket.close();
        }
        pending.set(id, finish);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          socket.send(text);
        } catch {
          close(true);
        }
      });
    },
  };
}

export function createRpcTransport(connect: () => WebSocket) {
  let channel: ReturnType<typeof openChannel> | undefined;
  let retryAt = 0;
  let failures = 0;
  function backOff() {
    const delay = (15000 + Math.random() * 15000) * 2 ** failures;
    failures++;
    retryAt = performance.now() + Math.min(delay, MAX_RETRY_DELAY_MS);
  }
  return {
    retire() {
      channel?.retire();
    },
    call(pluginId: string, method: string, body: string, signal?: AbortSignal) {
      if (
        signal?.aborted ||
        performance.now() < retryAt ||
        !socketRpcRequest.safeParse({ id: 1, pluginId, method, body }).success
      )
        return;
      if (!channel) {
        try {
          channel = openChannel(
            connect(),
            () => {
              failures = 0;
            },
            (failed) => {
              channel = undefined;
              if (failed) backOff();
            },
          );
        } catch {
          backOff();
          return;
        }
      }
      return channel.call(pluginId, method, body, signal);
    },
  };
}

let transport: ReturnType<typeof createRpcTransport> | undefined;
export function trySocketRpc(
  pluginId: string,
  method: string,
  body: string,
  signal?: AbortSignal,
) {
  if (
    typeof window === "undefined" ||
    window.location.protocol !== "https:" ||
    isMember()
  )
    return;
  const config = appQueryClient.getQueryData<SystemConfigResponse>(
    systemConfigQueryKey(),
  );
  if (config?.experiments?.connectWebSockets !== true) {
    transport?.retire();
    return;
  }
  if (!transport) {
    transport = createRpcTransport(
      () => new WebSocket("wss://" + window.location.host + socketRpcPath),
    );
    window.addEventListener("pagehide", transport.retire);
  }
  return transport.call(pluginId, method, body, signal);
}
