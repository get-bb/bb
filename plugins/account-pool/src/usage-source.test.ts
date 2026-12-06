import { describe, expect, it } from "vitest";
import { accountPlan } from "./contracts.js";

describe("usage presentation labels", () => {
  it("names Claude plans after the Max and Ultra rename", () => {
    expect(
      accountPlan({
        subscriptionType: "max",
        rateLimitTier: "default_claude_max_20x",
      }),
    ).toEqual({ id: "ultra", label: "Ultra" });
    expect(
      accountPlan({
        subscriptionType: "max",
        rateLimitTier: "default_claude_max_5x",
      }),
    ).toEqual({ id: "max", label: "Max" });
    expect(
      accountPlan({ subscriptionType: "max", rateLimitTier: null }),
    ).toEqual({ id: "max", label: "Max" });
    expect(
      accountPlan({ subscriptionType: "pro", rateLimitTier: null }),
    ).toEqual({ id: "pro", label: "Pro" });
    expect(
      accountPlan({ subscriptionType: null, rateLimitTier: null }),
    ).toBeNull();
  });
});
