import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { createAutomationService } from "./service.js";

type Options = Parameters<typeof createAutomationService>[0];
export function createTestService(
  args: Omit<Options, "projects" | "providers" | "system"> & {
    bb: {
      sdk: {
        providers: Options["providers"];
        system: Options["system"];
        projects: Pick<PluginBbSdk["projects"], "get" | "list">;
      };
    };
  },
) {
  const { projects } = args.bb.sdk;
  return createAutomationService({
    ...args,
    system: args.bb.sdk.system,
    providers: args.bb.sdk.providers,
    projects: {
      list: (options) => projects.list(options),
      byId: (projectId) => ({
        get: (options) => projects.get({ ...options, projectId }),
      }),
    },
  });
}
