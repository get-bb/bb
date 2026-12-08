import { describe, expect, it } from "vitest";
import {
  parseSessionOptionAssignments,
  parseSpawnSessionOptions,
} from "./session-state.js";

describe("thread session state output", () => {
  it("turns --set and --clear into a patch, reading true and false for a boolean option", () => {
    const options = [
      {
        type: "boolean" as const,
        id: "web",
        label: "Web search",
        description: null,
        category: null,
        value: false,
        pendingValue: null,
      },
    ];
    expect(
      parseSessionOptionAssignments({
        options,
        set: ["web=true", "mode=plan=strict"],
        clear: ["brave"],
      }),
    ).toEqual({ web: true, mode: "plan=strict", brave: null });
    expect(() =>
      parseSessionOptionAssignments({ options, set: ["web=yes"], clear: [] }),
    ).toThrow("takes true or false");
    expect(() =>
      parseSessionOptionAssignments({ options, set: ["=plan"], clear: [] }),
    ).toThrow("Expected <option-id>=<value>");
    expect(() =>
      parseSessionOptionAssignments({
        options,
        set: ["web=true"],
        clear: ["web"],
      }),
    ).toThrow("cannot be both set and cleared");
  });

  it("turns spawn --option assignments into choices, reading true and false as on and off", () => {
    expect(
      parseSpawnSessionOptions(["daybreak=true", "web=false", "mode=plan=x"]),
    ).toEqual({ daybreak: true, web: false, mode: "plan=x" });
    expect(parseSpawnSessionOptions([])).toEqual({});
    expect(() => parseSpawnSessionOptions(["daybreak"])).toThrow(
      "Expected <option-id>=<value>",
    );
    expect(() => parseSpawnSessionOptions(["mode="])).toThrow(
      "Expected <option-id>=<value>",
    );
  });
});
