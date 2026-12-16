import { describeService } from "@get-bb/plugin";
import {
  Environments,
  Files,
  fileInput,
  fileContent,
} from "@get-bb/plugin/workspace";
import { Providers, modelCatalog, modelQuery } from "@get-bb/plugin/providers";
import type { PluginBbSdk, BbPluginApi } from "@get-bb/plugin-sdk";
import type { ServiceCaller } from "@bb/plugin-runtime";
import * as v from "valibot";
import { builtinProjectWorkspace } from "./builtin-project-workspace.js";
import { builtinQueue } from "./builtin-queue.js";
import { builtinThreadActions } from "./builtin-thread-actions.js";
import { builtinThreadPanels } from "./builtin-thread-panels.js";
import { builtinThreadWork } from "./builtin-thread-work.js";
import { builtinThreadDelivery } from "./builtin-thread-delivery.js";
import { builtinThreadCreation } from "./builtin-thread-creation.js";
import { builtinThreadEvents } from "./builtin-thread-events.js";
import { builtinThreadTimeline } from "./builtin-thread-timeline.js";
import { builtinEnvironmentWorkspace } from "./builtin-environment-workspace.js";
import { builtinEnvironmentLifecycle } from "./builtin-environment-lifecycle.js";
import { builtinHostTools } from "./builtin-host-tools.js";
import { builtinProviderDirectory } from "./builtin-provider-directory.js";
import { builtinMachines } from "./builtin-machines.js";
import { builtinCustomization } from "./builtin-customization.js";
import { builtinPreferences } from "./builtin-preferences.js";
import { builtinActivity } from "./builtin-activity.js";
import { builtinReleases } from "./builtin-releases.js";
import { builtinAppUpdates } from "./builtin-app-updates.js";
import { builtinCliMaintenance } from "./builtin-cli-maintenance.js";
import { builtinProviderMaintenance } from "./builtin-provider-maintenance.js";
import { builtinKeyboard } from "./builtin-keyboard.js";
import {
  builtinInfrastructure,
  type Infrastructure,
} from "./builtin-infrastructure.js";
import { builtinHostWorkspace } from "./builtin-host-workspace.js";
import { builtinLocations } from "./builtin-locations.js";
import { builtinThreadDirectory } from "./builtin-thread-directory.js";
import { builtinThreadTree } from "./builtin-thread-tree.js";
import { builtinHistory } from "./builtin-history.js";
import { builtinProjects } from "./builtin-projects.js";
import { builtinFiles } from "./builtin-files.js";
import { builtinInteractions } from "./builtin-interactions.js";
import { builtinTerminals } from "./builtin-terminals.js";
import { builtinSkills } from "./builtin-skills.js";
import { builtinSource, takeReadSignal } from "./builtin-service-sources.js";

type Workspace = Pick<
  PluginBbSdk,
  | "theme"
  | "guide"
  | "system"
  | "status"
  | "threadSections"
  | "experimental_promptHistory"
  | "projects"
  | "hosts"
  | "environments"
  | "files"
  | "providers"
  | "skills"
  | "terminals"
  | "threads"
>;
const id = v.pipe(v.string(), v.nonEmpty());
const fileTarget = v.strictTuple([id, fileInput]);
const modelTarget = v.strictTuple([id, modelQuery]);

export function builtinWorkspace(
  forPlugin: (id: string) =>
    | (Infrastructure & {
        sdk: Workspace;
        ui: Pick<BbPluginApi["ui"], "requestInput">;
      })
    | undefined,
) {
  function active(caller: ServiceCaller) {
    caller.signal.throwIfAborted();
    if (!caller.committed || "userId" in caller)
      throw Error("Workspace operations require an active plugin");
    const api = forPlugin(caller.pluginId);
    if (!api) throw Error("Missing installed workspace caller");
    return api;
  }
  const operations = (caller: ServiceCaller) => active(caller).sdk;
  const location = Environments.members.location;
  const list = Providers.members.list;
  return [
    ...builtinInteractions(
      (caller) => operations(caller).threads.interactions,
      (caller) => {
        const { ui } = active(caller);
        return {
          ui,
          current: () =>
            caller.pluginId !== undefined &&
            forPlugin(caller.pluginId)?.ui === ui,
        };
      },
    ),
    ...builtinQueue((caller) => operations(caller).threads),
    ...builtinThreadActions((caller) => operations(caller).threads),
    ...builtinThreadPanels((caller) => operations(caller).threads),
    ...builtinThreadWork((caller) => operations(caller).threads),
    ...builtinThreadDelivery((caller) => operations(caller).threads),
    builtinThreadCreation((caller) => operations(caller).threads),
    ...builtinThreadEvents((caller) => operations(caller).threads),
    ...builtinThreadTimeline((caller) => operations(caller).threads),
    ...builtinEnvironmentWorkspace((caller) => operations(caller).environments),
    ...builtinEnvironmentLifecycle((caller) => operations(caller).environments),
    ...builtinHostTools((caller) => operations(caller).hosts),
    ...builtinProviderDirectory((caller) => operations(caller).providers),
    ...builtinMachines((caller) => operations(caller).hosts),
    ...builtinCustomization(operations),
    ...builtinPreferences((caller) => operations(caller).system.uiPreferences),
    ...builtinActivity(operations),
    builtinReleases((caller) => operations(caller).system),
    ...builtinAppUpdates((caller) => operations(caller).system),
    ...builtinCliMaintenance((caller) => operations(caller).system),
    ...builtinProviderMaintenance((caller) => operations(caller).system),
    ...builtinKeyboard((caller) => operations(caller).system),
    ...builtinInfrastructure(active),
    ...builtinHostWorkspace((caller) => operations(caller).hosts),
    ...builtinLocations(operations),
    ...builtinThreadDirectory(operations),
    ...builtinThreadTree((caller) => operations(caller).threads),
    ...builtinHistory(operations),
    ...builtinProjectWorkspace(operations),
    ...builtinProjects((caller) => operations(caller).projects),
    ...builtinFiles((caller) => operations(caller).files),
    builtinTerminals((caller) => operations(caller).terminals),
    ...builtinSkills((caller) => operations(caller).skills),
    builtinSource(describeService(Environments), {
      async location(caller, ...args) {
        const [environmentId] = v.parse(v.strictTuple([location.id]), args);
        const env = await operations(caller).environments.get({
          environmentId,
          signal: caller.signal,
        });
        return v.parse(location.output, env);
      },
    }),
    builtinSource(describeService(Files), {
      async read(caller, ...args) {
        const [hostId, input] = v.parse(fileTarget, args);
        const file = await operations(caller).files.read({
          hostId,
          ...input,
          signal: caller.signal,
        });
        return v.parse(fileContent, file);
      },
    }),
    builtinSource(describeService(Providers), {
      async list(caller, ...args) {
        const [environmentId] = v.parse(v.strictTuple([list.id]), args);
        const rows = await operations(caller).providers.list({
          environmentId,
          signal: caller.signal,
        });
        return v.parse(list.output, rows);
      },
      async models(caller, ...args) {
        const signal = takeReadSignal(caller, args, 2);
        const [providerId, input] = v.parse(modelTarget, args);
        const catalog = await operations(caller).providers.models({
          providerId,
          ...input,
          signal,
        });
        signal.throwIfAborted();
        return v.parse(modelCatalog, catalog);
      },
    }),
  ];
}
