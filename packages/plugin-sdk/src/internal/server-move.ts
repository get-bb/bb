import type { ServerMove } from "./graph-types.js";
import { resourceId, type ResolveSdk } from "./resources.js";

export function serverMoveService(sdk: ResolveSdk): ServerMove {
  const api = () => sdk().experimental_server;
  return {
    cancelMove: async (...args) => api().cancelMove(...args),
    checkMove: async (...args) => api().checkMove(...args),
    export: async (...args) => api().export(...args),
    moveStatus: async (...args) => api().moveStatus(...args),
    retrySweepFailures: async (...args) => api().retrySweepFailures(...args),
    startMove: async (...args) => api().startMove(...args),
    sweepFailures: async (...args) => api().sweepFailures(...args),
    async deleteOldCopy(id) {
      const hostId = resourceId(id);
      return sdk().hosts.experimental_deleteOldServerCopy({ hostId });
    },
  };
}
