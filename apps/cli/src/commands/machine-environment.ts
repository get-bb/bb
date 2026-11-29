import { outputJson } from "../command-result.js";
import type { Command } from "commander";
import type { MachineEnvironmentList } from "@bb/server-contract";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { resolveProjectTarget } from "./project-resolution.js";

function printEnvironment(
  result: MachineEnvironmentList,
  options: { json?: boolean },
): void {
  if (outputJson(options, result)) return;
  console.log(
    `Built-in GitHub: ${result.builtInGit.status} — ${result.builtInGit.statusMessage}`,
  );
  for (const row of result.variables)
    console.log(
      `${row.name}=${row.secret ? "[secret]" : row.value}${row.note ? ` (${row.note})` : ""}`,
    );
}

async function readValue(): Promise<string> {
  if (process.stdin.isTTY)
    throw new Error(
      "Pipe the value to stdin; environment values are never accepted in command arguments.",
    );
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > 65536)
      throw new Error("Environment value exceeds 65536 bytes.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/u, "");
}

export function registerMachineEnvironmentCommands(
  machine: Command,
  getUrl: () => string,
): void {
  const env = machine
    .command("env")
    .description("Configure global or project machine environment variables");
  env
    .command("list")
    .option(
      "--project <id-or-name>",
      "Show this project's overrides and inherited global variables (ID or unambiguous name)",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (options: { project?: string; json?: boolean }) => {
        const serverUrl = getUrl();
        const sdk = createCliBbSdk(serverUrl);
        const projectId = await resolveProjectTarget({
          flagName: "--project flag",
          serverUrl,
          value: options.project,
        });
        const result = projectId
          ? await sdk.projects.machineEnvironment({
              projectId,
            })
          : {
              ...(await sdk.system.machineEnvironment()),
              inheritedVariables: [],
            };
        printEnvironment(result, options);
        if (!options.json && projectId) {
          for (const row of result.inheritedVariables) {
            const overridden = result.variables.some(
              (variable) => variable.name === row.name,
            );
            console.log(
              `${row.name}=[secret] (Global${overridden ? "; overridden by project" : "; inherited"})`,
            );
          }
        }
      }),
    );
  env
    .command("set <NAME>")
    .description("Read a value from stdin; remove one trailing newline")
    .option(
      "--project <id-or-name>",
      "Set an override for this project (ID or unambiguous name)",
    )
    .option("--note <text>", "Describe this variable")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          name: string,
          options: { project?: string; note?: string; json?: boolean },
        ) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          const projectId = await resolveProjectTarget({
            flagName: "--project flag",
            serverUrl,
            value: options.project,
          });
          const input = {
            name,
            value: await readValue(),
            note: options.note ?? null,
          };
          printEnvironment(
            projectId
              ? await sdk.projects.setMachineEnvironmentVariable({
                  ...input,
                  projectId,
                })
              : await sdk.system.setMachineEnvironmentVariable(input),
            options,
          );
        },
      ),
    );
  env
    .command("unset <NAME>")
    .option(
      "--project <id-or-name>",
      "Remove this project's override and restore inheritance (ID or unambiguous name)",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (name: string, options: { project?: string; json?: boolean }) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          const projectId = await resolveProjectTarget({
            flagName: "--project flag",
            serverUrl,
            value: options.project,
          });
          printEnvironment(
            projectId
              ? await sdk.projects.deleteMachineEnvironmentVariable({
                  projectId,
                  name,
                })
              : await sdk.system.deleteMachineEnvironmentVariable({ name }),
            options,
          );
        },
      ),
    );
}
