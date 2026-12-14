import {
  systemSettingsService,
  platformService,
  aiServiceClient,
  machineEnvironmentService,
} from "./next-system.js";
import type { Sidebar, Dialogs } from "../sidebar.js";
import { publisher } from "./channels.js";
import { listen, resourceId, scopedRequest } from "./resources.js";
import { mentionService, interactionService } from "./interactions.js";
import { preferenceService, systemService } from "./system.js";
import { terminalService } from "./terminals.js";
import { fileService } from "./files.js";
import { workspaceService } from "./workspace.js";
import { providerService } from "./providers.js";
import { agentService } from "./agents.js";
import type {
  BbPluginApi,
  PluginBbSdk,
  PluginThreadEventHandler,
} from "@get-bb/plugin-sdk";
import type {
  CreatedThread,
  Thread,
  ThreadInput,
  Threads,
} from "../threads.js";
import {
  projectResources,
  environmentResources,
  hostResources,
} from "./resources.js";
import {
  preferences,
  system,
  terminals,
  files,
  workspace,
  providers,
  agents,
  threads,
  projects,
  environments,
  hosts,
} from "../injection.js";
import { scoped } from "../service.js";

type Api = PluginBbSdk["threads"];
type Handlers = PluginThreadEventHandler<"experimental_thread.events">[];
type Read = { signal?: AbortSignal };

function parts(input: ThreadInput) {
  return typeof input === "string"
    ? [{ type: "text" as const, text: input, mentions: [] }]
    : input;
}

function follow(
  api: () => Api,
  handlers: Handlers,
  threadId: string,
  lifetime: AbortSignal,
  options?: Read & { afterSeq?: number },
): ReturnType<Thread["events"]["follow"]> {
  return {
    [Symbol.asyncIterator]() {
      const done = new AbortController();
      const signal = AbortSignal.any([
        lifetime,
        done.signal,
        ...(options?.signal ? [options.signal] : []),
      ]);
      async function* read() {
        let afterSeq = options?.afterSeq;
        for (;;) {
          signal.throwIfAborted();
          let wake: () => void = () => {};
          const changed = new Promise<void>((resolve) => {
            wake = resolve;
          });
          const listener: Handlers[number] = ({ thread }) => {
            if (thread.id === threadId) wake();
          };
          handlers.push(listener);
          signal.addEventListener("abort", wake, { once: true });
          let page;
          try {
            page = await api().events.list({
              threadId,
              order: "asc",
              limit: 100,
              signal,
              ...(afterSeq === undefined ? {} : { afterSeq }),
            });
            if (!page.length) await changed;
          } finally {
            signal.removeEventListener("abort", wake);
            const index = handlers.indexOf(listener);
            if (index >= 0) handlers.splice(index, 1);
          }
          for (const event of page) {
            signal.throwIfAborted();
            if (afterSeq !== undefined && event.seq <= afterSeq)
              throw new Error("Thread events did not advance");
            afterSeq = event.seq;
            yield event;
          }
        }
      }
      const iterator = read();
      return {
        async next() {
          try {
            return await iterator.next();
          } catch (error) {
            if (done.signal.aborted) return { done: true, value: undefined };
            throw error;
          }
        },
        return() {
          done.abort();
          return iterator.return(undefined);
        },
      };
    },
  };
}

export function createProducts(
  sdk: () => PluginBbSdk,
  handlers: Handlers,
  registrars: Pick<
    BbPluginApi,
    "agents" | "providers" | "ui" | "realtime" | "experimental_hooks"
  >,
) {
  const resolve = () => sdk().threads;
  function scope(lifetime: AbortSignal, current: () => boolean): Threads {
    function api() {
      lifetime.throwIfAborted();
      return resolve();
    }
    function read<T extends Read | undefined>(options: T) {
      return { ...options, signal: scoped(lifetime, options) };
    }
    const queue: Threads["queue"] = {
      async recheck() {
        lifetime.throwIfAborted();
        if (!current()) throw Error("Queue owner is not active");
        await registrars.experimental_hooks.recheck("message.dispatch");
      },
      async list(options) {
        return api().queue.list(read(options));
      },
      async send({ threadId, id }, mode = "auto") {
        return api().queuedMessages.send({
          threadId,
          queuedMessageId: id,
          mode,
        });
      },
      async cancel({ threadId, id }) {
        return api().queuedMessages.delete({ threadId, queuedMessageId: id });
      },
    };
    const relationships: Threads["relationships"] = {
      async ancestors(options) {
        return api().experimental_listAncestors(read(options));
      },
      async descendants(options) {
        return api().experimental_listDescendants(read(options));
      },
      async cascade(options) {
        return api().experimental_listCascade(read(options));
      },
    };
    async function retry(
      threadId: string,
      options?: Parameters<Thread["retry"]>[0],
    ) {
      return api().retry({ ...options, threadId });
    }
    function created(initial: CreatedThread["initial"]): CreatedThread {
      lifetime.throwIfAborted();
      return { ...byId(initial.id), initial };
    }
    function byId(threadId: string): Thread {
      if (typeof threadId !== "string" || !threadId.trim())
        throw new TypeError("Expected a thread id");
      function request<T extends Read | undefined>(options: T) {
        return { ...read(options), threadId };
      }
      const target = (queuedMessageId: string) => ({
        threadId,
        queuedMessageId,
      });
      return {
        id: threadId,
        async get(options) {
          return api().get(request(options));
        },
        async update(patch) {
          return api().update({ ...patch, threadId });
        },
        async fork(options) {
          return created(
            await api().fork({ ...options, sourceThreadId: threadId }),
          );
        },
        async delete(options) {
          return api().delete({ ...options, threadId });
        },
        async send(input, options) {
          return api().send({
            ...options,
            threadId,
            input: parts(input),
            mode: options?.mode ?? "auto",
          });
        },
        async stop(options) {
          return api().stop(request(options));
        },
        retry: (options) => retry(threadId, options),
        async wait(options) {
          return api().wait(request(options));
        },
        async output(options) {
          return (await api().output(request(options))).output;
        },
        async archive(options) {
          return api().archive(request(options));
        },
        async unarchive(options) {
          return api().unarchive(request(options));
        },
        async pin(options) {
          return api().pin(request(options));
        },
        async unpin(options) {
          return api().unpin(request(options));
        },
        async reorderPinned(options) {
          return api().reorderPinned({ ...options, threadId });
        },
        async markRead(options) {
          return api().markRead(request(options));
        },
        async markUnread(options) {
          return api().markUnread(request(options));
        },
        async compact(options) {
          return api().compact(request(options));
        },
        async clearContext(options) {
          return api().clearContext(request(options));
        },
        async clearGoal(options) {
          return api().clearGoal(request(options));
        },
        async cancelPlan(options) {
          return api().cancelPlan(request(options));
        },
        async context(options) {
          return api().context(request(options));
        },
        async headState(options) {
          return api().experimental_headState(request(options));
        },
        async regenerateTitle(options) {
          return api().experimental_regenerateTitle(request(options));
        },
        async export(options) {
          return api().experimental_export(request(options));
        },
        async defaultExecutionOptions(options) {
          return api().defaultExecutionOptions(request(options));
        },
        async promptHistory(options) {
          return api().promptHistory(request(options));
        },
        messages: {
          async get(seq, options) {
            return api().message({ ...request(options), seq });
          },
          async edit(operationId, input, options) {
            return api().editMessage({
              ...options,
              threadId,
              operationId,
              input: parts(input),
            });
          },
        },
        metadata: {
          async get(options) {
            return api().getPluginMetadata(request(options));
          },
          async update(patch) {
            return api().updatePluginMetadata(request(patch));
          },
        },
        queue: {
          async list(options) {
            return api().queuedMessages.list(request(options));
          },
          async add(input, options) {
            return api().queuedMessages.create({
              ...options,
              threadId,
              input: parts(input),
            });
          },
          async update(id, patch) {
            return api().queuedMessages.update({ ...patch, ...target(id) });
          },
          send: (id, mode) => queue.send({ threadId, id }, mode),
          cancel: (id) => queue.cancel({ threadId, id }),
          async holdForEdit(id) {
            return api().queuedMessages.experimental_holdForEdit(target(id));
          },
          async releaseEditHold(id) {
            return api().queuedMessages.experimental_releaseEditHold(
              target(id),
            );
          },
          async reorder(id, options) {
            return api().queuedMessages.reorder({ ...options, ...target(id) });
          },
          async setGroupBoundary(options) {
            return api().queuedMessages.setGroupBoundary({
              ...options,
              threadId,
            });
          },
        },
        interactions: {
          async list(options) {
            return api().interactions.list(request(options));
          },
          async get(interactionId, options) {
            return api().interactions.get({
              ...request(options),
              interactionId,
            });
          },
          async respond(interactionId, value) {
            return api().interactions.respond({
              threadId,
              interactionId,
              value,
            });
          },
          async resolve(interactionId, resolution) {
            return api().interactions.resolve({
              threadId,
              interactionId,
              resolution,
            });
          },
          async cancel(interactionId) {
            return api().interactions.cancel({ threadId, interactionId });
          },
        },
        events: {
          async list(options) {
            return api().events.list(request(options));
          },
          async wait(type, options) {
            return api().events.wait({
              ...request(options),
              type,
              waitMs: options?.waitMs ?? 30000,
            });
          },
          follow: (options) =>
            follow(api, handlers, threadId, lifetime, options),
        },
        timeline: {
          async list(options) {
            return api().timeline(request(options));
          },
          async outline(options) {
            return api().conversationOutline(request(options));
          },
          async turnSummary(options) {
            return api().timelineTurnSummaryDetails(request(options));
          },
        },
        storage: {
          async location(options) {
            return api().storageLocation(request(options));
          },
          async files(options) {
            return api().storageFiles(request(options));
          },
          async paths(options) {
            return api().storagePaths(request(options));
          },
        },
        tasks: {
          async list(options) {
            return api().experimental_backgroundTasks.list(request(options));
          },
          async stop(itemId) {
            return api().experimental_backgroundTasks.stop({
              threadId,
              itemId,
            });
          },
        },
        environments: {
          async list(options) {
            return api().experimental_environments.list(request(options));
          },
          async attach(environmentId) {
            return api().experimental_environments.attach({
              threadId,
              environmentId,
            });
          },
          async detach(environmentId) {
            return api().experimental_environments.detach({
              threadId,
              environmentId,
            });
          },
          async restore(options) {
            return api().restoreEnvironment(request(options));
          },
        },
        relationships: {
          async childSummary(options) {
            return api().childSummary(request(options));
          },
          ancestors: (options) =>
            relationships.ancestors({ ...options, threadIds: [threadId] }),
          descendants: (options) =>
            relationships.descendants({ ...options, threadIds: [threadId] }),
        },
      };
    }
    return {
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
      byId,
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
        async list(options) {
          return api().experimental_listPluginMetadata(read(options));
        },
      },
      relationships,
      retry,
      queue,
    };
  }
  return {
    bind(signal: AbortSignal, current: () => boolean) {
      return {
        "@bb/realtime": {
          publish: publisher(registrars.realtime, signal),
          onConnection(listener, options) {
            return listen(signal, options, listener, (callback) =>
              sdk().subscribe({ event: "realtime:connection", callback }),
            );
          },
        } satisfies import("./legacy-realtime.js").Realtime,
        "@bb/sidebar": {
          async bootstrap(options) {
            const request = scopedRequest(signal)(options);
            return sdk().projects.sidebarBootstrap(request);
          },
          async page(options) {
            const request = scopedRequest(signal)(options);
            return sdk().threads.sidebarPage(request);
          },
        } satisfies Sidebar,
        "@bb/dialogs": {
          async pickFolder(input) {
            const request = scopedRequest(signal)(input);
            return sdk().hosts.pickFolder(request);
          },
        } satisfies Dialogs,
        "@bb/mentions": mentionService(registrars.ui, signal),
        "@bb/interactions": interactionService(registrars.ui, signal),
        [preferences]: preferenceService(sdk, signal),
        "@bb/systemSettings": systemSettingsService(sdk, signal),
        "@bb/platform": platformService(sdk, signal),
        "@bb/aiServices": aiServiceClient(sdk, signal),
        "@bb/machineEnvironment": machineEnvironmentService(sdk, signal),
        [system]: systemService(sdk, signal),
        [terminals]: terminalService(sdk, signal),
        [files]: fileService(sdk, signal),
        [workspace]: workspaceService(sdk, signal),
        [providers]: providerService(registrars.providers, sdk, signal),
        [agents]: agentService(registrars.agents, signal),
        [threads]: scope(signal, current),
        [environments]: environmentResources(sdk, signal),
        [projects]: projectResources(sdk, signal),
        [hosts]: hostResources(sdk, signal),
      };
    },
  };
}
