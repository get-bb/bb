import type { Terminals } from "../terminals.js";
import {
  legacyHandles,
  resourceId,
  scopedRequest,
  type ResolveSdk,
} from "./resources.js";
export function terminalService(
  resolve: ResolveSdk,
  signal: AbortSignal,
  direct: boolean,
): Terminals {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().terminals;
  }
  const methods: Omit<Terminals, "create" | "list"> = {
    async get(id, options) {
      const terminalId = resourceId(id);
      return api().get({ ...read(options), terminalId });
    },
    async rename(id, title) {
      const terminalId = resourceId(id);
      return api().rename({ terminalId, title });
    },
    async input(id, options) {
      const terminalId = resourceId(id);
      return api().input({ ...options, terminalId });
    },
    async resize(id, options) {
      const terminalId = resourceId(id);
      return api().resize({ ...options, terminalId });
    },
    async output(id, options) {
      const terminalId = resourceId(id);
      return api().output({ ...read(options), terminalId });
    },
    async restart(id) {
      const terminalId = resourceId(id);
      return api().restart({ terminalId });
    },
    async close(id, options) {
      const terminalId = resourceId(id);
      return api().close({ ...options, terminalId });
    },
  };
  const operations = legacyHandles(methods);
  return {
    ...(direct ? methods : operations),
    async create(options) {
      const initial = await api().create(options);
      return direct
        ? { id: resourceId(initial.id), initial }
        : { ...operations.byId(initial.id), initial };
    },
    async list(options) {
      return api().list(read(options));
    },
  };
}
