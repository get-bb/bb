import { definePlugin, type Context } from "@get-bb/plugin-sdk/next";
import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import { keepAwake } from "./configuration.js";
import {
  CONFIGURATION_KEY,
  MAX_SELECTED_HOSTS,
  readConfiguration,
  normalizeConfiguration,
  type KeepAwakeConfiguration,
} from "./preferences.js";
import { createReconciler } from "./reconcile.js";
import { keepAwakeHostContract } from "./contract.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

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

  async function setEnabled(
    enabled: boolean,
    json: boolean,
  ): Promise<{ exitCode: number; stdout: string }> {
    await saveConfiguration({ ...configuration, enabled });
    return {
      exitCode: 0,
      stdout: json
        ? JSON.stringify(configuration)
        : `Keep Awake ${configuration.enabled ? "enabled" : "disabled"}`,
    };
  }

  ctx.cli.register(
    defineCli({
      name: "keep-awake",
      summary: "Configure idle-sleep prevention",
      description:
        "Keep Awake keeps every selected macOS or Windows host from idle-sleeping while bb runs.",
      commands: {
        status: cliCommand({
          summary: "Show whether Keep Awake is enabled and which hosts it uses",
          options: { json: JSON_OPTION },
          run: (input) => ({
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify(configuration)
              : `${configuration.enabled ? "Enabled" : "Disabled"}\nHosts: ${
                  configuration.selection.mode === "all"
                    ? "all"
                    : configuration.selection.hostIds.join(", ")
                }`,
          }),
        }),
        enable: cliCommand({
          summary: "Enable Keep Awake",
          options: { json: JSON_OPTION },
          run: (input) => setEnabled(true, input.options.json),
        }),
        disable: cliCommand({
          summary: "Disable Keep Awake",
          options: { json: JSON_OPTION },
          run: (input) => setEnabled(false, input.options.json),
        }),
        hosts: cliCommand({
          summary: "Show or replace the Keep Awake host selection",
          positionals: [
            {
              name: "host-id",
              description: `Host ids to keep awake, at most ${MAX_SELECTED_HOSTS}, or the single word "all"; omit every id to print the current selection`,
              variadic: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const requested = input.positionals["host-id"];
            if (requested[0] === "all") {
              if (requested.length !== 1) {
                throw new PluginCliError(
                  '"all" cannot be combined with individual host ids',
                  {
                    code: "invalid_host_selection",
                    hint: "Run `bb keep-awake hosts all`, or list only host ids.",
                  },
                );
              }
              await saveConfiguration({
                ...configuration,
                selection: { mode: "all" },
              });
            } else if (requested.length > 0) {
              if (requested.length > MAX_SELECTED_HOSTS) {
                throw new PluginCliError(
                  `Select at most ${MAX_SELECTED_HOSTS} hosts, or use "all"`,
                  { code: "invalid_host_selection" },
                );
              }
              if (requested.some((hostId) => hostId.length === 0)) {
                throw new PluginCliError("Host ids cannot be empty", {
                  code: "invalid_host_selection",
                });
              }
              await saveConfiguration({
                ...configuration,
                selection: { mode: "selected", hostIds: requested },
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(configuration.selection)
                : configuration.selection.mode === "all"
                  ? "All hosts"
                  : configuration.selection.hostIds.join("\n"),
            };
          },
        }),
      },
    }),
  );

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
