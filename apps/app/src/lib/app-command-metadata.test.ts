import { expect, it } from "vitest";
import { APP_COMMAND_IDS } from "@bb/domain";
import { APP_COMMAND_GROUPS } from "./app-command-metadata";

it("has settings metadata for every command", () => {
  expect(
    APP_COMMAND_GROUPS.flatMap((group) =>
      group.commands.map((metadata) => metadata.command),
    ).sort(),
  ).toEqual([...APP_COMMAND_IDS].sort());
});
