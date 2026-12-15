import { describe, expect, it } from "vitest";
import { accountPlan } from "./contracts.js";
import { accountKey } from "./usage-source.js";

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

describe("usage account keys", () => {
  const codex = (email: string | null) => ({
    provider: "codex" as const,
    codexAccountId: "workspace-1",
    accountUuid: null,
    email,
  });

  it("keeps distinct users of one ChatGPT workspace apart", () => {
    expect(accountKey(codex("a@example.com"))).not.toBe(
      accountKey(codex("b@example.com")),
    );
  });

  it("matches the host Codex login key for the same user", () => {
    expect(accountKey(codex("A@Example.com"))).toBe(
      "openai:chatgpt:workspace-1:a@example.com",
    );
  });

  it("falls back to the workspace when the email is unknown", () => {
    expect(accountKey(codex(null))).toBe("openai:chatgpt:workspace-1");
  });
});
