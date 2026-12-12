import type { Workspace } from "../workspace.js";
import { resourceId, scopedRequest, type ResolveSdk } from "./resources.js";
export function workspaceService(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
): Workspace {
  const read = scopedRequest(lifetime);
  function api() {
    lifetime.throwIfAborted();
    return resolve().threads;
  }
  return {
    thread(id) {
      const threadId = resourceId(id);
      return {
        id,
        async open(options) {
          return api().open({
            threadId,
            split: options?.split,
            file: options?.file ?? null,
          });
        },
        async pane(action) {
          return api().paneAction({ threadId, action });
        },
        tabs: {
          async get(options) {
            return api().tabs.get({ ...read(options), threadId });
          },
          async update(changes) {
            return api().tabs.update({ ...changes, threadId });
          },
        },
      };
    },
  };
}
