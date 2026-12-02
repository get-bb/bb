import { Command } from "commander";
import { describe, expect, it } from "vitest";
import {
  CORE_COMMAND_GROUPS,
  type CommandGroupDeps,
} from "../command-groups.js";
import { jaCommandDescriptions } from "./catalog.js";
import { jaStrings } from "./ja-strings.js";

function collectStrings(root: Command): {
  descriptions: Set<string>;
  options: Set<string>;
  arguments: Set<string>;
} {
  const descriptions = new Set<string>();
  const options = new Set<string>();
  const arguments_ = new Set<string>();
  const walk = (command: Command): void => {
    const description = command.description();
    if (description.length > 0) descriptions.add(description);
    for (const option of command.options) {
      if (option.description !== undefined && option.description.length > 0) {
        options.add(option.description);
      }
    }
    for (const argument of command.registeredArguments) {
      if (
        argument.description !== undefined &&
        argument.description.length > 0
      ) {
        arguments_.add(argument.description);
      }
    }
    for (const child of command.commands) walk(child);
  };
  walk(root);
  return { descriptions, options, arguments: arguments_ };
}

const japanese = (text: string): string | undefined =>
  jaCommandDescriptions[text] ?? jaStrings[text];

describe("Japanese CLI description coverage", () => {
  it("translates every command, subcommand, option, and argument description", async () => {
    const program = new Command();
    const deps: CommandGroupDeps = {
      getUrl: () => "http://localhost",
      getContext: () => ({ serverUrl: "http://localhost" }),
    };
    for (const group of CORE_COMMAND_GROUPS) {
      const register = await group.load();
      register(program, deps);
    }

    const strings = collectStrings(program);
    const missing: string[] = [];
    const untranslated: string[] = [];
    for (const text of [
      ...strings.descriptions,
      ...strings.options,
      ...strings.arguments,
    ]) {
      const translated = japanese(text);
      if (translated === undefined) missing.push(text);
      else if (translated === text) untranslated.push(text);
    }

    expect(missing, "descriptions missing from the ja dictionaries").toEqual(
      [],
    );
    expect(untranslated, "dictionary entries identical to English").toEqual([]);
  }, 30_000);
});
