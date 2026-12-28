import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Projects, Environments, Hosts } from "../resources.js";
import { scoped } from "../service.js";

export type ResolveSdk = () => PluginBbSdk;
export function resourceId(id: string) {
  if (typeof id !== "string" || !id.trim())
    throw new TypeError("Expected a resource id");
  return id;
}
function bindMethods(methods: object, id: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(methods)) {
    const value: unknown = Reflect.get(methods, key);
    if (typeof value === "function")
      result[key] = (...args: unknown[]) =>
        Reflect.apply(value, undefined, [id, ...args]);
    else if (value && typeof value === "object")
      result[key] = bindMethods(value, id);
  }
  return result;
}

export function legacyHandles<T extends object>(operations: T) {
  return {
    ...operations,
    byId(id: string) {
      return { id: resourceId(id), ...bindMethods(operations, id) };
    },
  };
}

export function scopedRequest(lifetime: AbortSignal) {
  return <T extends { signal?: AbortSignal } | undefined>(options: T) => ({
    ...options,
    signal: scoped(lifetime, options),
  });
}

export function listen<T>(
  lifetime: AbortSignal,
  options: { signal?: AbortSignal } | undefined,
  listener: (event: T) => void,
  start: (notify: (event: T) => void) => () => void,
) {
  const signal = scoped(lifetime, options);
  let active = true;
  const release = start((event) => {
    if (active && !signal.aborted) listener(event);
  });
  function stop() {
    if (!active) return;
    active = false;
    signal.removeEventListener("abort", stop);
    release();
  }
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return stop;
}
export function hostResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
  direct: boolean,
): Hosts {
  const read = scopedRequest(lifetime);
  function sdk() {
    lifetime.throwIfAborted();
    return resolve();
  }
  function api() {
    return sdk().hosts;
  }
  const operations: Omit<
    Hosts,
    "list" | "listProviders" | "create" | "createJoinCode" | "onChange"
  > = {
    async get(id, options) {
      const hostId = resourceId(id);
      return api().get({ ...read(options), hostId });
    },
    async update(id, options) {
      const hostId = resourceId(id);
      return api().update({ ...options, hostId });
    },
    async delete(id, options) {
      const hostId = resourceId(id);
      return api().delete({ ...options, hostId });
    },
    async suspend(id) {
      const hostId = resourceId(id);
      return api().experimental_suspend({ hostId });
    },
    async resume(id) {
      const hostId = resourceId(id);
      return api().experimental_resume({ hostId });
    },
    async reconnect(id, options) {
      const hostId = resourceId(id);
      return api().experimental_reconnect({ ...read(options), hostId });
    },
    async reconcile(id) {
      const hostId = resourceId(id);
      return api().experimental_reconcile({ hostId });
    },
    async retryCleanup(id) {
      const hostId = resourceId(id);
      return api().experimental_retryCleanup({ hostId });
    },
    async retryUpdate(id) {
      const hostId = resourceId(id);
      return api().retryUpdate({ hostId });
    },
    async enrollmentCommand(id, options) {
      const hostId = resourceId(id);
      return api().experimental_getEnrollmentCommand({
        ...read(options),
        hostId,
      });
    },
    async directory(id, options) {
      const hostId = resourceId(id);
      return api().directory({ ...read(options), hostId });
    },
    async discoverRepos(id, options) {
      const hostId = resourceId(id);
      return api().experimental_discoverRepos({ ...read(options), hostId });
    },
    async pathsExist(id, options) {
      const hostId = resourceId(id);
      return api().pathsExist({ ...read(options), hostId });
    },
    async cloneDefaultPath(id, options) {
      const hostId = resourceId(id);
      return api().cloneDefaultPath({ ...read(options), hostId });
    },
    providerCli: {
      async status(id, options) {
        const hostId = resourceId(id);
        return api().providerCliStatus({ ...read(options), hostId });
      },
      async install(id, options) {
        const hostId = resourceId(id);
        return api().installProviderCli({ ...read(options), hostId });
      },
      async start(id, options) {
        const hostId = resourceId(id);
        return api().experimental_startProviderCliInstall({
          ...read(options),
          hostId,
        });
      },
      jobs: {
        async list(id, options) {
          const hostId = resourceId(id);
          return api().experimental_providerCliInstallJobs.list({
            ...read(options),
            hostId,
          });
        },
        async get(id, options) {
          const hostId = resourceId(id);
          return api().experimental_providerCliInstallJobs.get({
            ...read(options),
            hostId,
          });
        },
        async wait(id, options) {
          const hostId = resourceId(id);
          return api().experimental_providerCliInstallJobs.wait({
            ...read(options),
            hostId,
          });
        },
      },
    },
  };
  return {
    ...(direct ? operations : legacyHandles(operations)),
    async list(options) {
      return api().list(read(options));
    },
    async listProviders(options) {
      return api().experimental_listProviders(read(options));
    },
    async create(options) {
      return api().experimental_create(read(options));
    },
    async createJoinCode() {
      return api().createJoinCode();
    },
    onChange(listener, options) {
      return listen(lifetime, options, listener, (notify) => {
        const client = sdk();
        const changed = client.subscribe({
          event: "host:changed",
          ...(options?.hostId === undefined
            ? {}
            : { hostId: resourceId(options.hostId) }),
          callback: notify,
        });
        try {
          const connected = client.subscribe({
            event: "realtime:connection",
            callback(event) {
              if (event.state === "connected" && event.reconnected)
                notify({ type: "reconnected" });
            },
          });
          return () => {
            try {
              connected();
            } finally {
              changed();
            }
          };
        } catch (error) {
          changed();
          throw error;
        }
      });
    },
  };
}

export function environmentResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
  direct: boolean,
): Environments {
  const read = scopedRequest(lifetime);
  function api() {
    lifetime.throwIfAborted();
    return resolve().environments;
  }
  const operations: Omit<
    Environments,
    "list" | "listProviders" | "create" | "onChange"
  > = {
    async get(id, options) {
      const environmentId = resourceId(id);
      return api().get({ ...read(options), environmentId });
    },
    async update(id, options) {
      const environmentId = resourceId(id);
      return api().update({ ...options, environmentId });
    },
    async repos(id, options) {
      const environmentId = resourceId(id);
      return api().experimental_repos({ ...read(options), environmentId });
    },
    async paths(id, options) {
      const environmentId = resourceId(id);
      return api().paths({ ...read(options), environmentId });
    },
    async commit(id) {
      const environmentId = resourceId(id);
      return api().commit({ environmentId });
    },
    async archiveThreads(id) {
      const environmentId = resourceId(id);
      return api().archiveThreads({ environmentId });
    },
    async cleanup(id, options) {
      const environmentId = resourceId(id);
      return api().experimental_cleanup({ ...options, environmentId });
    },
    async delete(id) {
      const environmentId = resourceId(id);
      return api().delete({ environmentId });
    },
  };
  return {
    ...(direct ? operations : legacyHandles(operations)),
    onChange(listener, options) {
      return listen(lifetime, options, listener, (callback) =>
        resolve().subscribe({
          event: "environment:changed",
          ...(options?.environmentId === undefined
            ? {}
            : { environmentId: resourceId(options.environmentId) }),
          callback,
        }),
      );
    },
    async list(options) {
      return api().list(read(options));
    },
    async listProviders(options) {
      return api().listProviders(read(options));
    },
    async create(options) {
      if (options.hold !== "user" && options.hold !== "plugin")
        throw new TypeError("Expected a user or plugin hold");
      return api().experimental_create(read(options));
    },
  };
}

export function projectResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
  direct: boolean,
): Projects {
  const read = scopedRequest(lifetime);
  function api() {
    lifetime.throwIfAborted();
    return resolve().projects;
  }
  const operations: Omit<Projects, "list" | "create" | "onChange"> = {
    async get(id, options) {
      const projectId = resourceId(id);
      return api().get({ ...read(options), projectId });
    },
    async update(id, options) {
      const projectId = resourceId(id);
      return api().update({ ...options, projectId });
    },
    async delete(id) {
      const projectId = resourceId(id);
      return api().delete({ projectId });
    },
    async reorder(id, options) {
      const projectId = resourceId(id);
      return api().reorder({ ...options, projectId });
    },
    async branches(id, options) {
      const projectId = resourceId(id);
      return api().branches({ ...read(options), projectId });
    },
    async commands(id, options) {
      const projectId = resourceId(id);
      return api().commands({ ...read(options), projectId });
    },
    async defaultExecutionOptions(id, options) {
      const projectId = resourceId(id);
      return api().defaultExecutionOptions({ ...read(options), projectId });
    },
    async newThreadExecution(id, options) {
      const projectId = resourceId(id);
      return api().newThreadExecution({ ...read(options), projectId });
    },
    async files(id, options) {
      const projectId = resourceId(id);
      return api().files({ ...read(options), projectId });
    },
    async fileContent(id, options) {
      const projectId = resourceId(id);
      return api().fileContent({ ...read(options), projectId });
    },
    async paths(id, options) {
      const projectId = resourceId(id);
      return api().paths({ ...read(options), projectId });
    },
    async promptHistory(id, options) {
      const projectId = resourceId(id);
      return api().promptHistory({ ...read(options), projectId });
    },
    attachments: {
      async copy(id, options) {
        const projectId = resourceId(id);
        return api().attachments.copy({ ...options, projectId });
      },
      async read(id, options) {
        const projectId = resourceId(id);
        return api().attachments.read({ ...read(options), projectId });
      },
      async upload(id, options) {
        const projectId = resourceId(id);
        return api().attachments.upload({ ...options, projectId });
      },
    },
    sources: {
      async add(id, options) {
        const projectId = resourceId(id);
        return api().sources.add({ ...options, projectId });
      },
      async delete(id, options) {
        const projectId = resourceId(id);
        return api().sources.delete({ ...options, projectId });
      },
      async update(id, options) {
        const projectId = resourceId(id);
        return api().sources.update({ ...options, projectId });
      },
      folders: {
        async add(id, options) {
          const projectId = resourceId(id);
          return api().sources.experimental_folders.add({
            ...options,
            projectId,
          });
        },
        async list(id, options) {
          const projectId = resourceId(id);
          return api().sources.experimental_folders.list({
            ...read(options),
            projectId,
          });
        },
        async remove(id, options) {
          const projectId = resourceId(id);
          return api().sources.experimental_folders.remove({
            ...options,
            projectId,
          });
        },
        async update(id, options) {
          const projectId = resourceId(id);
          return api().sources.experimental_folders.update({
            ...options,
            projectId,
          });
        },
      },
    },
    machineEnvironment: {
      async list(id) {
        const projectId = resourceId(id);
        return api().machineEnvironment({ projectId });
      },
      async replace(id, options) {
        const projectId = resourceId(id);
        return api().replaceMachineEnvironment({ ...options, projectId });
      },
      async set(id, options) {
        const projectId = resourceId(id);
        return api().setMachineEnvironmentVariable({
          ...options,
          projectId,
        });
      },
      async delete(id, options) {
        const projectId = resourceId(id);
        return api().deleteMachineEnvironmentVariable({
          ...options,
          projectId,
        });
      },
    },
  };
  return {
    ...(direct ? operations : legacyHandles(operations)),
    onChange(listener, options) {
      return listen(lifetime, options, listener, (callback) =>
        resolve().subscribe({
          event: "project:changed",
          ...(options?.projectId === undefined
            ? {}
            : { projectId: resourceId(options.projectId) }),
          callback,
        }),
      );
    },
    async list(options) {
      return api().list(read(options));
    },
    async create(options) {
      return api().create(options);
    },
  };
}
