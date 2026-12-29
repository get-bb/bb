import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type {
  MachineEnvironment,
  Platform,
  SystemSettings,
} from "../system-services.js";
import type { System } from "../system.js";
import {
  machineEnvironmentService,
  platformService,
  systemSettingsService,
} from "./system-services.js";
import { listen, scopedRequest, type ResolveSdk } from "./resources.js";

type Status = PluginBbSdk["status"]["get"];
export interface MoreOfSystem extends Platform {
  /** What bb is working on: a project, a thread, and the threads it started. */
  status(options?: Parameters<Status>[0]): ReturnType<Status>;
  readonly settings: SystemSettings;
  /** Environment variables that every machine gets. */
  readonly machineEnvironment: Omit<MachineEnvironment, "remove"> & {
    delete: MachineEnvironment["remove"];
  };
}
export function moreOfSystem(
  resolve: ResolveSdk,
  signal: AbortSignal,
): MoreOfSystem {
  const { remove, ...variables } = machineEnvironmentService(resolve, signal);
  return {
    ...platformService(resolve, signal),
    async status(options) {
      signal.throwIfAborted();
      return resolve().status.get(options);
    },
    settings: systemSettingsService(resolve, signal),
    machineEnvironment: { ...variables, delete: remove },
  };
}
export function systemService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): System {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().system;
  }
  return {
    onChange(listener, options) {
      return listen(signal, options, listener, (callback) =>
        resolve().subscribe({ event: "system:changed", callback }),
      );
    },
    onPeopleChange(listener, options) {
      return listen(signal, options, listener, (callback) =>
        resolve().subscribe({ event: "people:changed", callback }),
      );
    },
    onConfigChange(listener, options) {
      return listen(signal, options, listener, (callback) =>
        resolve().subscribe({ event: "system:config-changed", callback }),
      );
    },
    async config(options) {
      return api().config(read(options));
    },
    async version(options) {
      return api().version(read(options));
    },
    async attention(options) {
      return api().attention(read(options));
    },
    async guide(chapter) {
      signal.throwIfAborted();
      return resolve().guide.render({ chapter });
    },
    async recordTelemetryEvent(event, options) {
      return api().experimental_recordTelemetryEvent(event, options);
    },
  };
}

export function preferenceService(
  resolve: ResolveSdk,
  signal: AbortSignal,
): import("../preferences.js").Preferences {
  const read = scopedRequest(signal);
  function api() {
    signal.throwIfAborted();
    return resolve().system.uiPreferences;
  }
  return {
    async list(options) {
      return api().list(read(options));
    },
    async set(input) {
      return api().set(input);
    },
    async reset(input) {
      return api().reset(input);
    },
  };
}
