import type { BbPluginApi, PluginBbSdk } from "@get-bb/plugin-sdk";
import { createAutomationService } from "./service.js";

type Options = Parameters<typeof createAutomationService>[0];
export function createTestService(
  args: Omit<Options, "projects" | "providers" | "system" | "bb"> & {
    bb: {
      log: BbPluginApi["log"];
      realtime: BbPluginApi["realtime"];
      server: Pick<
        BbPluginApi["server"],
        "loopbackBaseUrl" | "experimental_dataDir"
      >;
      sdk: {
        threads: Pick<PluginBbSdk["threads"], "get">;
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
    bb: {
      projects: { get: (projectId) => projects.get({ projectId }) },
      threads: { get: (threadId) => args.bb.sdk.threads.get({ threadId }) },
      server: {
        loopbackBaseUrl: args.bb.server.loopbackBaseUrl,
        dataDir: args.bb.server.experimental_dataDir,
      },
      logger: args.bb.log,
      changed: (event) => args.bb.realtime.publish("automations", event),
    },
    system: args.bb.sdk.system,
    providers: args.bb.sdk.providers,
    projects: {
      list: (options) => projects.list(options),
      get: (projectId, options) => projects.get({ ...options, projectId }),
    },
  });
}
