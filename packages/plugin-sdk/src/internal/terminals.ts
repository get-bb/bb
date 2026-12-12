import type { Terminals, Terminal } from "../terminals.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function terminalService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): Terminals {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().terminals;
  }
  function byId(id: string): Terminal {
    const terminalId = resourceId(id);
    return {
      id,
      async get(options) {
        return api().get({ ...read(options), terminalId });
      },
      async rename(title) {
        return api().rename({ terminalId, title });
      },
      async input(options) {
        return api().input({ ...options, terminalId });
      },
      async resize(options) {
        return api().resize({ ...options, terminalId });
      },
      async output(options) {
        return api().output({ ...read(options), terminalId });
      },
      async restart() {
        return api().restart({ terminalId });
      },
      async close(options) {
        return api().close({ ...options, terminalId });
      },
    };
  }
  return {
    byId,
    async create(options) {
      const initial = await api().create(options);
      return { ...byId(initial.id), initial };
    },
    async list(options) {
      return api().list(read(options));
    },
  };
}
