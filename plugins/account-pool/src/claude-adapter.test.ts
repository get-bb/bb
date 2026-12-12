import { describe, expect, it } from "vitest";
import { createClaudeAdapter } from "./claude-adapter.js";

const adapter = createClaudeAdapter({
  refreshUrl: "https://example.test/refresh",
  usageUrl: "https://example.test/usage",
  profileUrl: "https://example.test/profile",
});

const account = {} as Parameters<typeof adapter.requestHeaders>[1];

describe("Claude request authentication", () => {
  it.each([
    {
      secret: { kind: "api-key", apiKey: "sk-ant-oat-setup-token" } as const,
      authorization: "Bearer sk-ant-oat-setup-token",
      apiKey: null,
    },
    {
      secret: { kind: "api-key", apiKey: "sk-ant-api-key" } as const,
      authorization: null,
      apiKey: "sk-ant-api-key",
    },
  ])("uses the expected header for an API-key account", ({ secret, authorization, apiKey }) => {
    const headers = adapter.requestHeaders(new Headers(), account, secret);

    expect(headers.get("authorization")).toBe(authorization);
    expect(headers.get("x-api-key")).toBe(apiKey);
  });
});
