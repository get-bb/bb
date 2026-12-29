import {
  systemSettingsService,
  platformService,
  aiServiceClient,
  machineEnvironmentService,
} from "./system-services.js";
import type { Sidebar, Dialogs } from "../sidebar.js";
import { publisher } from "./channels.js";
import { listen, resourceId, scopedRequest } from "./resources.js";
import { mentionService, interactionService } from "./interactions.js";
import { preferenceService, systemService } from "./system.js";
import { terminalService } from "./terminals.js";
import { fileService } from "./files.js";
import { workspaceService } from "./workspace.js";
import { httpService, serverService } from "./server-services.js";
import { providerService } from "./providers.js";
import { agentService } from "./agents.js";
import type {
  BbPluginApi,
  PluginBbSdk,
  PluginThreadEventHandler,
} from "@get-bb/plugin-sdk";
import type { Threads } from "../threads.js";
import { threadService } from "./threads.js";
import {
  projectResources,
  environmentResources,
  hostResources,
} from "./resources.js";
import { scoped } from "../service.js";

type Api = PluginBbSdk["threads"];
type Handlers = PluginThreadEventHandler<"experimental_thread.events">[];
type Read = { signal?: AbortSignal };

function follow(
  api: () => Api,
  handlers: Handlers,
  threadId: string,
  lifetime: AbortSignal,
  options?: Read & { afterSeq?: number },
): ReturnType<Threads["events"]["follow"]> {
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

export type Products = ReturnType<ReturnType<typeof createProducts>["bind"]>;
export function createProducts(
  sdk: () => PluginBbSdk,
  handlers: Handlers,
  registrars: Pick<
    BbPluginApi,
    | "agents"
    | "providers"
    | "ui"
    | "realtime"
    | "experimental_hooks"
    | "experimental_environments"
    | "experimental_machines"
    | "http"
    | "server"
  >,
) {
  return {
    bind(signal: AbortSignal, current: () => boolean) {
      return {
        "@bb/environmentProviders": {
          register(declaration) {
            signal.throwIfAborted();
            registrars.experimental_environments.register(declaration);
          },
          async recheck() {
            signal.throwIfAborted();
            await registrars.experimental_environments.recheck();
          },
        } satisfies BbPluginApi["experimental_environments"],
        "@bb/machineProviders": {
          register(declaration) {
            signal.throwIfAborted();
            registrars.experimental_machines.register(declaration);
          },
          async getResource(hostId) {
            signal.throwIfAborted();
            const resource = await registrars.experimental_machines.getResource(
              resourceId(hostId),
            );
            signal.throwIfAborted();
            return resource;
          },
          async bootstrap(request) {
            const lifetime = scoped(signal, request);
            const result = await registrars.experimental_machines.bootstrap({
              ...request,
              signal: lifetime,
            });
            lifetime.throwIfAborted();
            return result;
          },
        } satisfies BbPluginApi["experimental_machines"],
        "@bb/http": httpService(registrars.http, signal),
        "@bb/server": serverService(registrars.server, signal),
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
        "@bb/preferences": preferenceService(sdk, signal),
        "@bb/systemSettings": systemSettingsService(sdk, signal),
        "@bb/platform": platformService(sdk, signal),
        "@bb/aiServices": aiServiceClient(sdk, signal),
        "@bb/machineEnvironment": machineEnvironmentService(sdk, signal),
        "@bb/system": systemService(sdk, signal),
        "@bb/terminals": terminalService(sdk, signal),
        "@bb/files": fileService(sdk, signal),
        "@bb/workspace": workspaceService(sdk, signal),
        "@bb/providers": providerService(registrars.providers, sdk, signal),
        "@bb/agents": agentService(registrars.agents, signal),
        "@bb/threads": threadService(sdk, signal, {
          follow: (api, ...args) => follow(api, handlers, ...args),
          async recheck() {
            if (!current()) throw Error("Queue owner is not active");
            await registrars.experimental_hooks.recheck("message.dispatch");
          },
        }),
        "@bb/environments": environmentResources(sdk, signal),
        "@bb/projects": projectResources(sdk, signal),
        "@bb/hosts": hostResources(sdk, signal),
      };
    },
  };
}
