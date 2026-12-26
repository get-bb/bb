import { expect, it } from "vitest";
import { createClaudeAdapter } from "./claude-adapter.js";

const adapter = createClaudeAdapter({
  refreshUrl: "https://example.invalid/refresh",
  usageUrl: "https://example.invalid/usage",
  profileUrl: "https://example.invalid/profile",
});

it.each([
  {
    name: "subscription token",
    apiKey: "sk-ant-oat01-test",
    expected: { authorization: "Bearer sk-ant-oat01-test" },
  },
  {
    name: "ordinary key",
    apiKey: "sk-ant-api03-test",
    expected: { "x-api-key": "sk-ant-api03-test" },
  },
])(
  "selects only the upstream header for a stored $name",
  ({ apiKey, expected }) => {
    const headers = adapter.requestHeaders(
      new Headers({
        authorization: "Bearer downstream",
        "x-api-key": "downstream",
      }),
      {
        id: "11111111-1111-4111-8111-111111111111",
        provider: "claude",
        kind: "api-key",
        label: "Test",
        email: null,
        accountUuid: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 0,
        createdAt: 0,
        lastUsedAt: null,
        lastUsedHostId: null,
      },
      { kind: "api-key", apiKey },
    );
    expect(Object.fromEntries(headers)).toEqual(expected);
  },
);
