import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Threads } from "../threads.js";
import { threads } from "../injection.js";

type Api = PluginBbSdk["threads"];
type Operations = Pick<Api, "retry" | "queue"> & {
  queuedMessages: Pick<Api["queuedMessages"], "send" | "delete">;
};

export function createProducts(resolve: () => { threads: Operations }) {
  const retry: Api["retry"] = (input) => resolve().threads.retry(input);
  const list: Api["queue"]["list"] = (input) =>
    resolve().threads.queue.list(input);
  const send: Operations["queuedMessages"]["send"] = (input) =>
    resolve().threads.queuedMessages.send(input);
  const cancel: Operations["queuedMessages"]["delete"] = (input) =>
    resolve().threads.queuedMessages.delete(input);

  function scope(signal: AbortSignal): Threads {
    return {
      async retry(threadId, options) {
        signal.throwIfAborted();
        return retry({ ...options, threadId });
      },
      queue: {
        async list(filters) {
          const request = filters?.signal
            ? AbortSignal.any([signal, filters.signal])
            : signal;
          request.throwIfAborted();
          return list({ ...filters, signal: request });
        },
        async send({ threadId, id }, mode = "auto") {
          signal.throwIfAborted();
          return send({ threadId, queuedMessageId: id, mode });
        },
        async cancel({ threadId, id }) {
          signal.throwIfAborted();
          return cancel({ threadId, queuedMessageId: id });
        },
      },
    };
  }

  return {
    stable: {
      threads: {
        retry,
        queue: { list },
        queuedMessages: { send, delete: cancel },
      },
    },
    bind(signal: AbortSignal) {
      return { [threads]: scope(signal) };
    },
  };
}
