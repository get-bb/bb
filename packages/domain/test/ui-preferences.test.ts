import { describe, expect, it } from "vitest";

import { parseUiPreferenceValue } from "../src/ui-preferences.js";

describe("the pick of a terminal", () => {
  it.each([
    ["__builtin__", "bb--terminals/terminal"],
    ["__automatic__", "__automatic__"],
    ["neon/neon", "neon/neon"],
  ])("reads a saved %s as %s", (saved, expected) => {
    expect(parseUiPreferenceValue("terminal.provider", saved)).toEqual({
      success: true,
      value: expected,
    });
  });
});
