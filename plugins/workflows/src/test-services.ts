import { Environments, Files, Providers, Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { type createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { migrations } from "./data.js";
import type { createWorkflowService } from "./service.js";

type Context = Parameters<typeof createWorkflowService>[0];

export async function testServices(
  bb: ReturnType<typeof createFakePluginHost>["bb"],
  overrides: Partial<Context> = {},
): Promise<{ context: Context; db: ReturnType<typeof bb.storage.database> }> {
  let context!: Context;
  await startPlugin(
    definePlugin({
      inject: [Environments, Files, Providers, Threads],
      apply({ environments, files, log, pluginId, providers, threads }) {
        context = {
          environments,
          files,
          log,
          pluginId,
          providers,
          threads,
          readDecision: async () => "absent",
          refresh: () => {},
          ...overrides,
        };
      },
    }),
    { bb },
  );
  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  return { context, db };
}
