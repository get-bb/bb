import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import {
  CORE_COMMAND_GROUPS,
  type CommandGroupDeps,
} from "../command-groups.js";

const COMMAND_INDEX_PATH = fileURLToPath(
  new URL(
    "../../../../plugins/bb-guide/skills/bb-cli/references/command-index.md",
    import.meta.url,
  ),
);

function commandPaths(command: Command, prefix: string[] = []): string[] {
  const visible = new Set(command.createHelp().visibleCommands(command));
  return command.commands
    .filter((child) => visible.has(child))
    .flatMap((child) => {
      const path = [...prefix, child.name()];
      const aliases = child
        .aliases()
        .map((alias) => [...prefix, alias].join(" "));
      return [path.join(" "), ...aliases, ...commandPaths(child, path)];
    });
}

describe("bb-cli skill command index", () => {
  it("lists every core command path", async () => {
    const program = new Command();
    const deps: CommandGroupDeps = {
      getUrl: () => "http://localhost",
      getContext: () => ({ serverUrl: "http://localhost" }),
    };
    for (const group of CORE_COMMAND_GROUPS) {
      const register = await group.load();
      register(program, deps);
    }

    const index = readFileSync(COMMAND_INDEX_PATH, "utf8");
    const documented = new Set(
      [...index.matchAll(/^- `bb ([^`]+)`$/gm)].map((match) => match[1]),
    );
    expect(documented).toEqual(new Set(commandPaths(program)));
  }, 30_000);
});
