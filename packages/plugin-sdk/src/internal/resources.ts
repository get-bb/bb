import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { Projects, Environments, Hosts } from "../resources.js";
import { scoped } from "../service.js";

export type ResolveSdk = () => PluginBbSdk;
export function resourceId(id: string) {
  if (typeof id !== "string" || !id.trim())
    throw new TypeError("Expected a resource id");
  return id;
}
export function scopedRequest(lifetime: AbortSignal) {
  return <T extends { signal?: AbortSignal } | undefined>(options: T) => ({
    ...options,
    signal: scoped(lifetime, options),
  });
}

export function hostResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
): Hosts {
  const read = scopedRequest(lifetime);
  function sdk() {
    lifetime.throwIfAborted();
    return resolve();
  }
  function api() {
    return sdk().hosts;
  }
  return {
    async list(options) {
      return api().list(read(options));
    },
    async listProviders(options) {
      return api().experimental_listProviders(read(options));
    },
    async create(options) {
      return api().experimental_create(read(options));
    },
    onChange(listener) {
      const client = sdk();
      let active = true;
      const changed = client.subscribe({
        event: "host:changed",
        callback(event) {
          if (active && !lifetime.aborted) listener(event);
        },
      });
      let connected: (() => void) | undefined;
      function stop() {
        if (!active) return;
        active = false;
        lifetime.removeEventListener("abort", stop);
        try {
          connected?.();
        } finally {
          changed();
        }
      }
      try {
        connected = client.subscribe({
          event: "realtime:connection",
          callback(event) {
            if (
              active &&
              !lifetime.aborted &&
              event.state === "connected" &&
              event.reconnected
            )
              listener({ type: "reconnected" });
          },
        });
        if (lifetime.aborted) stop();
        else lifetime.addEventListener("abort", stop, { once: true });
        return stop;
      } catch (error) {
        stop();
        throw error;
      }
    },
    byId(id) {
      const hostId = resourceId(id);
      const bound = { hostId };
      return {
        id,
        async get(options) {
          return api().get({ ...read(options), hostId });
        },
        async update(options) {
          return api().update({ ...options, hostId });
        },
        async delete(options) {
          return api().delete({ ...options, hostId });
        },
        async suspend() {
          return api().experimental_suspend(bound);
        },
        async resume() {
          return api().experimental_resume(bound);
        },
        async reconnect(options) {
          return api().experimental_reconnect({ ...read(options), hostId });
        },
        async reconcile() {
          return api().experimental_reconcile(bound);
        },
        async retryCleanup() {
          return api().experimental_retryCleanup(bound);
        },
        async retryUpdate() {
          return api().retryUpdate(bound);
        },
        async enrollmentCommand(options) {
          return api().experimental_getEnrollmentCommand({
            ...read(options),
            hostId,
          });
        },
        async directory(options) {
          return api().directory({ ...read(options), hostId });
        },
        async discoverRepos(options) {
          return api().experimental_discoverRepos({ ...read(options), hostId });
        },
        async pathsExist(options) {
          return api().pathsExist({ ...read(options), hostId });
        },
        async cloneDefaultPath(options) {
          return api().cloneDefaultPath({ ...read(options), hostId });
        },
        providerCli: {
          async status(options) {
            return api().providerCliStatus({ ...read(options), hostId });
          },
          async install(options) {
            return api().installProviderCli({ ...read(options), hostId });
          },
          async start(options) {
            return api().experimental_startProviderCliInstall({
              ...read(options),
              hostId,
            });
          },
          jobs: {
            async list(options) {
              return api().experimental_providerCliInstallJobs.list({
                ...read(options),
                hostId,
              });
            },
            async get(options) {
              return api().experimental_providerCliInstallJobs.get({
                ...read(options),
                hostId,
              });
            },
            async wait(options) {
              return api().experimental_providerCliInstallJobs.wait({
                ...read(options),
                hostId,
              });
            },
          },
        },
      };
    },
  };
}

export function environmentResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
): Environments {
  const read = scopedRequest(lifetime);
  function api() {
    lifetime.throwIfAborted();
    return resolve().environments;
  }
  return {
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
    byId(id) {
      const environmentId = resourceId(id);
      return {
        id,
        async get(options) {
          return api().get({ ...read(options), environmentId });
        },
        async update(options) {
          return api().update({ ...options, environmentId });
        },
        async repos(options) {
          return api().experimental_repos({ ...read(options), environmentId });
        },
        async paths(options) {
          return api().paths({ ...read(options), environmentId });
        },
        async commit() {
          return api().commit({ environmentId });
        },
        async archiveThreads() {
          return api().archiveThreads({ environmentId });
        },
        async cleanup(options) {
          return api().experimental_cleanup({ ...options, environmentId });
        },
        async delete() {
          return api().delete({ environmentId });
        },
      };
    },
  };
}

export function projectResources(
  resolve: ResolveSdk,
  lifetime: AbortSignal,
): Projects {
  const read = scopedRequest(lifetime);
  function api() {
    lifetime.throwIfAborted();
    return resolve().projects;
  }
  return {
    async list(options) {
      return api().list(read(options));
    },
    async create(options) {
      return api().create(options);
    },
    byId(id) {
      const projectId = resourceId(id);
      return {
        id,
        async get(options) {
          return api().get({ ...read(options), projectId });
        },
        async update(options) {
          return api().update({ ...options, projectId });
        },
        async delete() {
          return api().delete({ projectId });
        },
        async reorder(options) {
          return api().reorder({ ...options, projectId });
        },
        async branches(options) {
          return api().branches({ ...read(options), projectId });
        },
        async commands(options) {
          return api().commands({ ...read(options), projectId });
        },
        async defaultExecutionOptions(options) {
          return api().defaultExecutionOptions({ ...read(options), projectId });
        },
        async newThreadExecution(options) {
          return api().newThreadExecution({ ...read(options), projectId });
        },
        async files(options) {
          return api().files({ ...read(options), projectId });
        },
        async fileContent(options) {
          return api().fileContent({ ...read(options), projectId });
        },
        async paths(options) {
          return api().paths({ ...read(options), projectId });
        },
        async promptHistory(options) {
          return api().promptHistory({ ...read(options), projectId });
        },
        attachments: {
          async copy(options) {
            return api().attachments.copy({ ...options, projectId });
          },
          async read(options) {
            return api().attachments.read({ ...read(options), projectId });
          },
          async upload(options) {
            return api().attachments.upload({ ...options, projectId });
          },
        },
        sources: {
          async add(options) {
            return api().sources.add({ ...options, projectId });
          },
          async delete(options) {
            return api().sources.delete({ ...options, projectId });
          },
          async update(options) {
            return api().sources.update({ ...options, projectId });
          },
          folders: {
            async add(options) {
              return api().sources.experimental_folders.add({
                ...options,
                projectId,
              });
            },
            async list(options) {
              return api().sources.experimental_folders.list({
                ...read(options),
                projectId,
              });
            },
            async remove(options) {
              return api().sources.experimental_folders.remove({
                ...options,
                projectId,
              });
            },
            async update(options) {
              return api().sources.experimental_folders.update({
                ...options,
                projectId,
              });
            },
          },
        },
        machineEnvironment: {
          async list() {
            return api().machineEnvironment({ projectId });
          },
          async replace(options) {
            return api().replaceMachineEnvironment({ ...options, projectId });
          },
          async set(options) {
            return api().setMachineEnvironmentVariable({
              ...options,
              projectId,
            });
          },
          async delete(options) {
            return api().deleteMachineEnvironmentVariable({
              ...options,
              projectId,
            });
          },
        },
      };
    },
  };
}
