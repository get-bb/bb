import type { Files, HostFiles } from "../files.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function fileService(resolve: ResolveSdk, signal: AbortSignal): Files {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().files;
  }
  function bind(hostId: string | undefined): HostFiles {
    return {
      async read(options) {
        if (options.ref !== undefined && !options.rootPath)
          throw new TypeError("A revision requires rootPath");
        return api().read({ ...read(options), hostId });
      },
      async list(options) {
        return api().list({ ...read(options), hostId });
      },
      async listPaths(options) {
        return api().listPaths({ ...read(options), hostId });
      },
    };
  }
  return {
    onHost: (id) => bind(resourceId(id)),
    defaultHost: () => bind(undefined),
  };
}
