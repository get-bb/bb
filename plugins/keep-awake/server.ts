import { definePlugin, type Context } from "@get-bb/plugin-sdk/next";
import { registerKeepAwakeCli } from "./cli.js";
import { keepAwake } from "./configuration.js";
import {
  CONFIGURATION_KEY,
  readConfiguration,
  normalizeConfiguration,
  type KeepAwakeConfiguration,
} from "./preferences.js";
import { createReconciler } from "./reconcile.js";
import { keepAwakeHostContract } from "./contract.js";

const inject = ["background", "cli", "hosts", "logger", "storage"] as const;
export default definePlugin({ inject, apply: keepAwakePlugin });

async function keepAwakePlugin(ctx: Context<typeof inject>): Promise<void> {
  const host = ctx.remote.host(keepAwakeHostContract);

  let configuration = readConfiguration(
    await ctx.storage.kv.get<unknown>(CONFIGURATION_KEY),
  );
  const {
    requestReconcile,
    workerExited,
    run: reconcile,
  } = createReconciler({
    configuration: () => configuration,
    hosts: (signal) => ctx.hosts.list({ signal }),
    apply: (hostId, enabled, signal) =>
      host.setEnabled({ enabled }, { hostId, signal }),
    warn: (message) => ctx.logger.warn(message),
  });

  async function readHostConfiguration() {
    const availableHosts = await ctx.hosts.list();
    return {
      ...configuration,
      hosts: availableHosts.map(({ id, name, status }) => ({
        id,
        name,
        status,
      })),
    };
  }

  async function saveConfiguration(
    next: KeepAwakeConfiguration,
  ): Promise<void> {
    const normalized = normalizeConfiguration(next);
    await ctx.storage.kv.set(CONFIGURATION_KEY, normalized);
    configuration = normalized;
    publication.refresh("getConfiguration");
    requestReconcile();
  }

  const publication = ctx.provide(keepAwake, {
    getConfiguration: { read: readHostConfiguration },
    async setConfiguration(next) {
      await saveConfiguration(next);
      return readHostConfiguration();
    },
  });

  registerKeepAwakeCli(ctx.cli, () => configuration, saveConfiguration);

  ctx.effect(() => host.onWorkerExit(({ hostId }) => workerExited(hostId)));

  ctx.background.service("desired-state-reconciler", async (run) => {
    run.effect(() =>
      ctx.on("host/changed", (event) => {
        publication.refresh("getConfiguration");
        if (
          event.type === "reconnected" ||
          event.changes.includes("host-connected")
        )
          requestReconcile();
      }),
    );
    await reconcile(run.signal);
  });
}
