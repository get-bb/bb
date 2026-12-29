import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type {
  CreatedThread,
  ThreadOperations,
  QueueTarget,
  QueueSendMode,
  ThreadInput,
  Threads,
} from "../threads.js";
import { scoped } from "../service.js";
import {
  legacyHandles,
  listen,
  resourceId,
  type ResolveSdk,
} from "./resources.js";

type Api = PluginBbSdk["threads"];
type Read = { signal?: AbortSignal };
type Follow = Threads["events"]["follow"];
export interface ThreadServerParts {
  recheck(): Promise<void>;
  follow(
    api: () => Api,
    threadId: string,
    lifetime: AbortSignal,
    options?: Parameters<Follow>[1],
  ): ReturnType<Follow>;
}

function parts(input: ThreadInput) {
  return typeof input === "string"
    ? [{ type: "text" as const, text: input, mentions: [] }]
    : input;
}

export function threadService(
  sdk: ResolveSdk,
  lifetime: AbortSignal,
  direct: boolean,
  server: ThreadServerParts,
): Threads {
  function api() {
    lifetime.throwIfAborted();
    return sdk().threads;
  }
  function read<T extends Read | undefined>(options: T) {
    return { ...options, signal: scoped(lifetime, options) };
  }
  function created(initial: CreatedThread["initial"]): CreatedThread {
    lifetime.throwIfAborted();
    return direct
      ? { id: resourceId(initial.id), initial }
      : { ...methods.byId(initial.id), initial };
  }
  function request<T extends Read | undefined>(threadId: string, options: T) {
    return { ...read(options), threadId: resourceId(threadId) };
  }
  function target(threadId: string, queuedMessageId: string) {
    return { threadId: resourceId(threadId), queuedMessageId };
  }
  async function sendQueued(
    row: string | QueueTarget,
    idOrMode?: string,
    mode: QueueSendMode = "auto",
  ) {
    if (typeof row === "string") {
      if (typeof idOrMode !== "string")
        throw TypeError("Expected a queued message id");
      return api().queuedMessages.send({ ...target(row, idOrMode), mode });
    }
    return api().queuedMessages.send({
      ...target(row.threadId, row.id),
      mode: (idOrMode as QueueSendMode | undefined) ?? "auto",
    });
  }
  async function cancelQueued(row: string | QueueTarget, id?: string) {
    if (typeof row === "string") {
      if (typeof id !== "string")
        throw TypeError("Expected a queued message id");
      return api().queuedMessages.delete(target(row, id));
    }
    return api().queuedMessages.delete(target(row.threadId, row.id));
  }
  const operations: ThreadOperations = {
    async get(threadId, options) {
      return api().get(request(threadId, options));
    },
    async update(threadId, patch) {
      return api().update({ ...patch, threadId: resourceId(threadId) });
    },
    async fork(threadId, options) {
      return created(
        await api().fork({
          ...options,
          sourceThreadId: resourceId(threadId),
        }),
      );
    },
    async delete(threadId, options) {
      return api().delete({ ...options, threadId: resourceId(threadId) });
    },
    async send(threadId, input, options) {
      return api().send({
        ...options,
        threadId: resourceId(threadId),
        input: parts(input),
        mode: options?.mode ?? "auto",
      });
    },
    async stop(threadId, options) {
      return api().stop(request(threadId, options));
    },
    async retry(threadId, options) {
      return api().retry({ ...options, threadId: resourceId(threadId) });
    },
    async wait(threadId, options) {
      return api().wait(request(threadId, options));
    },
    async output(threadId, options) {
      return (await api().output(request(threadId, options))).output;
    },
    async archive(threadId, options) {
      return api().archive(request(threadId, options));
    },
    async unarchive(threadId, options) {
      return api().unarchive(request(threadId, options));
    },
    async pin(threadId, options) {
      return api().pin(request(threadId, options));
    },
    async unpin(threadId, options) {
      return api().unpin(request(threadId, options));
    },
    async reorderPinned(threadId, options) {
      return api().reorderPinned({
        ...options,
        threadId: resourceId(threadId),
      });
    },
    async markRead(threadId, options) {
      return api().markRead(request(threadId, options));
    },
    async markUnread(threadId, options) {
      return api().markUnread(request(threadId, options));
    },
    async compact(threadId, options) {
      return api().compact(request(threadId, options));
    },
    async clearContext(threadId, options) {
      return api().clearContext(request(threadId, options));
    },
    async clearGoal(threadId, options) {
      return api().clearGoal(request(threadId, options));
    },
    async cancelPlan(threadId, options) {
      return api().cancelPlan(request(threadId, options));
    },
    async context(threadId, options) {
      return api().context(request(threadId, options));
    },
    async headState(threadId, options) {
      return api().experimental_headState(request(threadId, options));
    },
    async regenerateTitle(threadId, options) {
      return api().experimental_regenerateTitle(request(threadId, options));
    },
    async export(threadId, options) {
      return api().experimental_export(request(threadId, options));
    },
    async defaultExecutionOptions(threadId, options) {
      return api().defaultExecutionOptions(request(threadId, options));
    },
    async promptHistory(threadId, options) {
      return api().promptHistory(request(threadId, options));
    },
    messages: {
      async get(threadId, seq, options) {
        return api().message({ ...request(threadId, options), seq });
      },
      async edit(threadId, operationId, input, options) {
        return api().editMessage({
          ...options,
          threadId: resourceId(threadId),
          operationId,
          input: parts(input),
        });
      },
    },
    metadata: {
      async get(threadId, options) {
        return api().getPluginMetadata(request(threadId, options));
      },
      async update(threadId, patch) {
        return api().updatePluginMetadata(request(threadId, patch));
      },
    },
    queue: {
      async list(threadId, options) {
        return api().queuedMessages.list(request(threadId, options));
      },
      async add(threadId, input, options) {
        return api().queuedMessages.create({
          ...options,
          threadId: resourceId(threadId),
          input: parts(input),
        });
      },
      async update(threadId, id, patch) {
        return api().queuedMessages.update({
          ...patch,
          ...target(threadId, id),
        });
      },
      send: (threadId, id, mode) => sendQueued(threadId, id, mode),
      cancel: (threadId, id) => cancelQueued(threadId, id),
      async holdForEdit(threadId, id) {
        return api().queuedMessages.experimental_holdForEdit(
          target(threadId, id),
        );
      },
      async releaseEditHold(threadId, id) {
        return api().queuedMessages.experimental_releaseEditHold(
          target(threadId, id),
        );
      },
      async reorder(threadId, id, options) {
        return api().queuedMessages.reorder({
          ...options,
          ...target(threadId, id),
        });
      },
      async setGroupBoundary(threadId, options) {
        return api().queuedMessages.setGroupBoundary({
          ...options,
          threadId: resourceId(threadId),
        });
      },
    },
    interactions: {
      async list(threadId, options) {
        return api().interactions.list(request(threadId, options));
      },
      async get(threadId, interactionId, options) {
        return api().interactions.get({
          ...request(threadId, options),
          interactionId,
        });
      },
      async respond(threadId, interactionId, value) {
        return api().interactions.respond({
          threadId: resourceId(threadId),
          interactionId,
          value,
        });
      },
      async resolve(threadId, interactionId, resolution) {
        return api().interactions.resolve({
          threadId: resourceId(threadId),
          interactionId,
          resolution,
        });
      },
      async cancel(threadId, interactionId) {
        return api().interactions.cancel({
          threadId: resourceId(threadId),
          interactionId,
        });
      },
    },
    events: {
      async list(threadId, options) {
        return api().events.list(request(threadId, options));
      },
      async wait(threadId, type, options) {
        return api().events.wait({
          ...request(threadId, options),
          type,
          waitMs: options?.waitMs ?? 30000,
        });
      },
      follow: (threadId, options) =>
        server.follow(api, resourceId(threadId), lifetime, options),
    },
    timeline: {
      list: (async (
        threadId: string,
        options?: Omit<Parameters<Api["timeline"]>[0], "threadId">,
      ) =>
        api().timeline(
          request(threadId, options),
        )) as ThreadOperations["timeline"]["list"],
      async outline(threadId, options) {
        return api().conversationOutline(request(threadId, options));
      },
      turnSummary: (async (threadId, options) =>
        api().timelineTurnSummaryDetails(
          request(threadId, options),
        )) as ThreadOperations["timeline"]["turnSummary"],
    },
    storage: {
      async location(threadId, options) {
        return api().storageLocation(request(threadId, options));
      },
      async files(threadId, options) {
        return api().storageFiles(request(threadId, options));
      },
      async paths(threadId, options) {
        return api().storagePaths(request(threadId, options));
      },
    },
    tasks: {
      async list(threadId, options) {
        return api().experimental_backgroundTasks.list(
          request(threadId, options),
        );
      },
      async stop(threadId, itemId) {
        return api().experimental_backgroundTasks.stop({
          threadId: resourceId(threadId),
          itemId,
        });
      },
    },
    environments: {
      async list(threadId, options) {
        return api().experimental_environments.list(request(threadId, options));
      },
      async attach(threadId, environmentId) {
        return api().experimental_environments.attach({
          threadId: resourceId(threadId),
          environmentId,
        });
      },
      async detach(threadId, environmentId) {
        return api().experimental_environments.detach({
          threadId: resourceId(threadId),
          environmentId,
        });
      },
      async restore(threadId, options) {
        return api().restoreEnvironment(request(threadId, options));
      },
    },
    relationships: {
      async childSummary(threadId, options) {
        return api().childSummary(request(threadId, options));
      },
      ancestors: (threadId, options) =>
        api().experimental_listAncestors({
          ...read(options),
          threadIds: [resourceId(threadId)],
        }),
      descendants: (threadId, options) =>
        api().experimental_listDescendants({
          ...read(options),
          threadIds: [resourceId(threadId)],
        }),
    },
  };
  const methods = legacyHandles(operations);
  function listQueue(
    id: string,
    options?: Read,
  ): ReturnType<Api["queuedMessages"]["list"]>;
  function listQueue(
    options?: Parameters<Api["queue"]["list"]>[0],
  ): ReturnType<Api["queue"]["list"]>;
  async function listQueue(
    target?: string | Parameters<Api["queue"]["list"]>[0],
    options?: Read,
  ) {
    return typeof target === "string"
      ? operations.queue.list(target, options)
      : api().queue.list(read(target));
  }
  const queue: Threads["queue"] = {
    ...operations.queue,
    async recheck() {
      lifetime.throwIfAborted();
      await server.recheck();
    },
    list: listQueue,
    send: sendQueued,
    cancel: cancelQueued,
  };
  const relationships: Threads["relationships"] = {
    ...operations.relationships,
    async ancestors(
      target: string | Parameters<Api["experimental_listAncestors"]>[0],
      options?: Read,
    ) {
      return typeof target === "string"
        ? operations.relationships.ancestors(target, options)
        : api().experimental_listAncestors(read(target));
    },
    async descendants(
      target: string | Parameters<Api["experimental_listDescendants"]>[0],
      options?: Parameters<ThreadOperations["relationships"]["descendants"]>[1],
    ) {
      return typeof target === "string"
        ? operations.relationships.descendants(target, options)
        : api().experimental_listDescendants(read(target));
    },
    async cascade(options) {
      return api().experimental_listCascade(read(options));
    },
  };
  return {
    ...(direct ? operations : methods),
    onChange(listener, options) {
      return listen(lifetime, options, listener, (callback) =>
        sdk().subscribe({
          event: "thread:changed",
          ...(options?.threadId === undefined
            ? {}
            : { threadId: resourceId(options.threadId) }),
          callback,
        }),
      );
    },
    async spawn(options) {
      return created(await api().spawn(options));
    },
    async list(options) {
      return api().list(read(options));
    },
    async listRunning(options) {
      return api().listRunning(read(options));
    },
    async count(options) {
      return api().count(read(options));
    },
    async search(query, options) {
      return api().search({ ...read(options), query });
    },
    async resolveMentions(options) {
      return api().resolveMentions(read(options));
    },
    async import(options) {
      return api().experimental_import(read(options));
    },
    metadata: {
      ...operations.metadata,
      async list(options) {
        return api().experimental_listPluginMetadata(read(options));
      },
    },
    relationships,
    queue,
  };
}
