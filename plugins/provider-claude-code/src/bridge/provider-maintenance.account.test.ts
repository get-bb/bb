import type {
  AccountInfo,
  SDKControlGetUsageResponse,
} from "@anthropic-ai/claude-agent-sdk";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  account: {} as AccountInfo,
  usage: {} as Pick<
    SDKControlGetUsageResponse,
    "rate_limits_available" | "rate_limits"
  > | null,
  usageError: undefined as string | undefined,
  files: [] as string[],
}));

vi.mock("./initialization-probe.js", () => ({
  probeClaudeInitialization: () => Promise.resolve({ account: state.account }),
  probeClaudeUsage: () =>
    Promise.resolve({
      account: state.account,
      usage: state.usage,
      ...(state.usageError === undefined
        ? {}
        : { usageError: state.usageError }),
    }),
}));

vi.mock("node:fs/promises", () => ({
  default: {
    readFile: (file: string) => {
      state.files.push(file);
      return Promise.resolve(
        JSON.stringify({
          oauthAccount: {
            accountUuid: "4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
            organizationType: "claude_pro",
            organizationRateLimitTier: "default_claude_ai",
          },
        }),
      );
    },
  },
}));

vi.mock("@get-bb/plugin-sdk/provider-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@get-bb/plugin-sdk/provider-bridge")
  >()),
  experimental_resolveExecutablePath: () => Promise.resolve("/test/claude"),
  experimental_readCliVersion: () => Promise.resolve("2.1.317"),
}));

import {
  getClaudeProviderHealth,
  getClaudeProviderUsage,
} from "./provider-maintenance.js";

const signedIn: AccountInfo = {
  email: "claude@example.com",
  subscriptionType: "max",
  apiProvider: "firstParty",
};
const signedOut: AccountInfo = {
  tokenSource: "none",
  apiProvider: "firstParty",
};

beforeEach(() => {
  state.account = signedIn;
  state.usage = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 40, resets_at: "2026-11-05T20:00:00Z" },
      seven_day: null,
    },
  };
  state.usageError = undefined;
  state.files = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Claude Code account status", () => {
  it("reports the account Claude Code signs in with, keyed by the profile CLAUDE_CONFIG_DIR selects", async () => {
    const profile = path.resolve("/profiles/work");
    vi.stubEnv("CLAUDE_CONFIG_DIR", profile);

    expect(await getClaudeProviderUsage(process.env)).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountEmail: "claude@example.com",
        planLabel: "Pro",
        plan: { id: "pro", multiplier: null },
        windows: [
          {
            kind: "five-hour",
            label: "Current session",
            usedPercent: 40,
            resetsAt: "2026-11-05T20:00:00.000Z",
          },
        ],
        accountKey: "anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
      },
    });
    expect(state.files).toEqual([path.join(profile, ".claude.json")]);
  });

  it.each([true, false])(
    "reports usage as signed out when Claude Code has no usable login (rate limits available: %s)",
    async (rateLimitsAvailable) => {
      state.account = signedOut;
      state.usage = {
        rate_limits_available: rateLimitsAvailable,
        rate_limits: null,
      };

      expect(await getClaudeProviderUsage(process.env)).toEqual({
        supported: true,
        usage: { status: "unauthenticated" },
      });
    },
  );

  it.each([
    [
      "a long-lived OAuth token",
      {
        email: "claude@example.com",
        subscriptionType: "max",
        tokenSource: "CLAUDE_CODE_OAUTH_TOKEN",
        apiProvider: "firstParty",
      },
      { accountEmail: "claude@example.com", planLabel: "Max" },
    ],
    [
      "an API key",
      { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY" },
      { accountEmail: null, planLabel: null },
    ],
    [
      "a cloud provider",
      { apiProvider: "bedrock" },
      { accountEmail: null, planLabel: null },
    ],
  ] satisfies [
    string,
    AccountInfo,
    { accountEmail: string | null; planLabel: string | null },
  ][])(
    "does not ask to sign in when Claude Code is signed in with %s that cannot read plan usage",
    async (_case, account, accountFields) => {
      state.account = account;
      state.usage = { rate_limits_available: false, rate_limits: null };

      expect(await getClaudeProviderUsage(process.env)).toEqual({
        supported: true,
        usage: {
          status: "error",
          message:
            "Claude Code is signed in with an API key, a cloud provider or a `claude setup-token` token, which cannot read plan usage.",
          ...accountFields,
        },
      });
    },
  );

  it("reports health from the account Claude Code signs in with", async () => {
    expect(await getClaudeProviderHealth(process.env)).toMatchObject({
      health: {
        status: "ready",
        accountEmail: "claude@example.com",
        planLabel: "Pro",
      },
    });

    state.account = signedOut;
    expect(await getClaudeProviderHealth(process.env)).toMatchObject({
      health: { status: "unauthenticated", accountEmail: null },
    });
  });

  it("includes accountKey when rate_limits is null for a matching profile", async () => {
    state.usage = { rate_limits_available: true, rate_limits: null };

    expect(await getClaudeProviderUsage(process.env)).toEqual({
      supported: true,
      usage: {
        status: "error",
        message: "Claude Code could not read this account's plan usage.",
        accountEmail: "claude@example.com",
        planLabel: "Pro",
        accountKey: "anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
      },
    });
  });

  it("preserves accountKey when usage control RPC fails after initialization", async () => {
    state.usage = null;
    state.usageError = "Usage control request timed out.";

    expect(await getClaudeProviderUsage(process.env)).toEqual({
      supported: true,
      usage: {
        status: "error",
        message: "Usage control request timed out.",
        accountEmail: "claude@example.com",
        planLabel: "Pro",
        accountKey: "anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
      },
    });
  });

  it("omits accountKey when external endpoint overrides auth", async () => {
    state.usage = { rate_limits_available: true, rate_limits: null };
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://proxy.example.com");

    expect(await getClaudeProviderUsage(process.env)).toEqual({
      supported: true,
      usage: {
        status: "error",
        message: "Claude Code could not read this account's plan usage.",
        accountEmail: "claude@example.com",
        planLabel: "Pro",
        accountKey: null,
      },
    });
  });
});
