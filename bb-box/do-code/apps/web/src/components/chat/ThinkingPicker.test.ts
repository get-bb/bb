import { describe, expect, it } from "vite-plus/test";

import { nextThinking, thinkingMenuGroup } from "./ThinkingPicker";

describe("nextThinking", () => {
  // Checked against the former getReasoningTraitStep, 108 cases, before it went.
  it("steps through the model's levels from the current one, wrapping round", () => {
    const levels = ["low", "medium", "high"] as const;
    expect(nextThinking(levels, "medium", "medium", 1)).toBe("high");
    expect(nextThinking(levels, "high", "medium", 1)).toBe("low");
    expect(nextThinking(levels, "low", "medium", -1)).toBe("high");
    expect(nextThinking(levels, "medium", "medium", -1)).toBe("low");
  });

  it("steps from the default where the current level is not the model's", () => {
    expect(
      nextThinking(["low", "medium", "high"], undefined, "medium", 1),
    ).toBe("high");
    expect(
      nextThinking(["low", "medium", "high"], undefined, undefined, 1),
    ).toBe("low");
  });

  it("has nothing to step to with fewer than two levels", () => {
    expect(nextThinking([], undefined, undefined, 1)).toBeNull();
    expect(nextThinking(["high"], "high", "high", 1)).toBeNull();
  });
});

describe("thinkingMenuGroup", () => {
  it("offers the model's levels by name, the default marked, the current one chosen", () => {
    const changes: string[] = [];
    const group = thinkingMenuGroup({
      levels: ["high", "xhigh", "max"],
      thinking: "xhigh",
      defaultThinking: "high",
      onChange: (level) => changes.push(level),
    });
    expect(group.kind).toBe("choice");
    if (group.kind !== "choice") return;
    expect(group).toMatchObject({
      id: "reasoningEffort",
      title: "Reasoning effort",
      label: "Reasoning effort",
      value: "xhigh",
    });
    expect(
      group.options.map((option) => [
        option.value,
        option.label,
        "endContent" in option,
      ]),
    ).toEqual([
      ["high", "High", true],
      ["xhigh", "Extra high", false],
      ["max", "max", false],
    ]);
    group.onChange("max");
    group.onChange("nonsense");
    expect(changes).toEqual(["max"]);
  });
});
