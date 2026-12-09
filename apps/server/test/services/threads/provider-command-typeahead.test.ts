import type { HostProviderCommand } from "@bb/host-daemon-contract";
import { describe, expect, it } from "vitest";
import { buildCommandListResponse } from "../../../src/services/threads/provider-command-typeahead.js";

function skill(
  name: string,
  overrides: Partial<HostProviderCommand> = {},
): HostProviderCommand {
  return {
    name,
    source: "skill",
    origin: overrides.origin ?? "user",
    description: overrides.description ?? null,
    argumentHint: overrides.argumentHint ?? null,
    userInvocable: overrides.userInvocable ?? true,
  };
}

describe("buildCommandListResponse", () => {
  it("adds the provider's live commands that the scan does not offer", () => {
    const response = buildCommandListResponse({
      commands: [skill("grilling")],
      liveCommands: [
        { name: "grilling", description: "Live copy of a scanned skill" },
        {
          name: "simplify",
          description: "Simplify the changed code",
          inputHint: "[<target>]",
        },
        { name: "clear", description: "Provider clear" },
      ],
      includeBuiltinCompact: false,
      skillCatalog: [],
    });

    expect(
      response.commands.map((command) => [
        command.name,
        command.description,
        command.submitOnSelect,
      ]),
    ).toEqual([
      ["grilling", null, false],
      ["clear", "Start fresh context in this thread", true],
      ["simplify", "Simplify the changed code", false],
    ]);
    expect(
      response.commands.find((command) => command.name === "simplify"),
    ).toMatchObject({ source: "command", argumentHint: "[<target>]" });
  });

  it("keeps canonical built-ins when project commands collide", () => {
    const response = buildCommandListResponse({
      commands: [
        {
          name: "clear",
          source: "command",
          origin: "project",
          description: "Project clear command",
          argumentHint: null,
          userInvocable: true,
        },
        {
          name: "compact",
          source: "command",
          origin: "project",
          description: "Project compact command",
          argumentHint: "<target>",
          userInvocable: true,
        },
      ],
      liveCommands: [],
      includeBuiltinCompact: true,
      skillCatalog: [],
    });

    expect(response.commands).toEqual([
      {
        name: "clear",
        source: "command",
        origin: "builtin",
        description: "Start fresh context in this thread",
        argumentHint: null,
        submitOnSelect: true,
      },
      {
        name: "compact",
        source: "command",
        origin: "builtin",
        description: "Compact context",
        argumentHint: null,
        submitOnSelect: true,
      },
    ]);
  });

  it("keeps the first user-origin skill when global roots provide the same name", () => {
    const response = buildCommandListResponse({
      commands: [
        skill("bb-cli", { description: "Data-dir override" }),
        skill("bb-cli", { description: "Built-in default" }),
      ],
      liveCommands: [],
      includeBuiltinCompact: true,
      skillCatalog: [],
    });

    expect(
      response.commands.filter((command) => command.name === "bb-cli"),
    ).toEqual([
      {
        name: "bb-cli",
        source: "skill",
        origin: "user",
        description: "Data-dir override",
        argumentHint: null,
        submitOnSelect: false,
      },
    ]);
  });
});
