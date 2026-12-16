import {
  PluginCliError,
  cliCommand,
  defineCli,
  type PluginCli,
} from "@get-bb/plugin-sdk";
import {
  MAX_SELECTED_HOSTS,
  type KeepAwakeConfiguration,
} from "./preferences.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export function registerKeepAwakeCli(
  cli: PluginCli,
  read: () => KeepAwakeConfiguration,
  saveConfiguration: (next: KeepAwakeConfiguration) => Promise<void>,
) {
  async function setEnabled(
    enabled: boolean,
    json: boolean,
  ): Promise<{ exitCode: number; stdout: string }> {
    await saveConfiguration({ ...read(), enabled });
    const configuration = read();
    return {
      exitCode: 0,
      stdout: json
        ? JSON.stringify(configuration)
        : `Keep Awake ${configuration.enabled ? "enabled" : "disabled"}`,
    };
  }

  cli.register(
    defineCli({
      name: "keep-awake",
      summary: "Configure idle-sleep prevention",
      description:
        "Keep Awake keeps every selected macOS or Windows host from idle-sleeping while bb runs.",
      commands: {
        status: cliCommand({
          summary: "Show whether Keep Awake is enabled and which hosts it uses",
          options: { json: JSON_OPTION },
          run(input) {
            const configuration = read();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(configuration)
                : `${configuration.enabled ? "Enabled" : "Disabled"}\nHosts: ${
                    configuration.selection.mode === "all"
                      ? "all"
                      : configuration.selection.hostIds.join(", ")
                  }`,
            };
          },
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
                ...read(),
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
                ...read(),
                selection: { mode: "selected", hostIds: requested },
              });
            }
            const { selection } = read();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(selection)
                : selection.mode === "all"
                  ? "All hosts"
                  : selection.hostIds.join("\n"),
            };
          },
        }),
      },
    }),
  );
}
