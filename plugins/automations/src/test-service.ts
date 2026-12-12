import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { createAutomationService } from "./service.js";

type Options = Parameters<typeof createAutomationService>[0];
export function createTestService(
  args: Omit<Options, "projects"> & {
    bb: { sdk: { projects: Pick<PluginBbSdk["projects"], "get" | "list"> } };
  },
) {
  const { projects } = args.bb.sdk;
  return createAutomationService({
    ...args,
    projects: {
      list: (options) => projects.list(options),
      byId: (projectId) => ({
        get: (options) => projects.get({ ...options, projectId }),
      }),
    },
  });
}
