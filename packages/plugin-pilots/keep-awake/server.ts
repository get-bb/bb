import { definePlugin } from "@get-bb/plugin/server";
import { Configuration, serverServices } from "./api.js";
import {
  readConfiguration,
  normalizeConfiguration,
  CONFIGURATION_KEY,
} from "../../../plugins/keep-awake/preferences.js";
import { registerKeepAwakeCli } from "../../../plugins/keep-awake/cli.js";
import { createReconciler } from "../../../plugins/keep-awake/reconcile.js";

export default definePlugin({
  ...serverServices,
  async apply(ctx) {
    let configuration = readConfiguration(
      await ctx.storageKv.get(CONFIGURATION_KEY),
    );
    const reconcile = createReconciler({
      configuration: () => configuration,
      hosts: () => ctx.hosts.list(),
      warn: ctx.log.warn,
      async apply(hostId, enabled, signal) {
        const expected = configuration;
        const actual = await ctx.keepAwakeMachine.inspect(hostId, { signal });
        if (
          expected !== configuration ||
          !actual.supported ||
          actual.requested === enabled
        )
          return actual;
        return ctx.keepAwakeMachine.setEnabled(hostId, { enabled }, { signal });
      },
    });
    const read = async () => ({
      hosts: await ctx.hosts.list(),
      ...configuration,
    });
    async function save(input: typeof configuration) {
      const next = normalizeConfiguration(input);
      await ctx.storageKv.set(CONFIGURATION_KEY, next);
      configuration = next;
      reconcile.requestReconcile();
      publication.refresh("getConfiguration");
    }
    registerKeepAwakeCli(ctx.cli, () => configuration, save);
    const publication = ctx.provide(Configuration, {
      getConfiguration: read,
      async setConfiguration(input) {
        await save(input);
        return read();
      },
    });
    ctx.on("keep-awake/machine/exited", ({ hostId }) =>
      reconcile.workerExited(hostId),
    );
    ctx.background.service("desired-state-reconciler", async (run) => {
      run.effect(() =>
        ctx.on("hosts/changed", ({ type }) => {
          publication.refresh("getConfiguration");
          if (type === "connected") reconcile.requestReconcile();
        }),
      );
      await reconcile.run(run.signal);
    });
  },
});
