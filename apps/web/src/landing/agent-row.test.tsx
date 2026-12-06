import { describe, expect, it } from "vitest";
import { moreRegistryAgents } from "./landing-visuals";

describe("AgentRow", () => {
  it("counts registry agents the marks don't already show", () => {
    expect(
      moreRegistryAgents(["claude-acp", "opencode-v2", "goose", "kiro"]),
    ).toBe(2);
    expect(moreRegistryAgents(null)).toBeNull();
  });
});
