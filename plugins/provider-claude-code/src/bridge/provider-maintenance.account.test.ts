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
  >,
  files: [] as string[],
  error: null as Error | null,
}));

vi.mock("./initialization-probe.js", () => ({
  probeClaudeInitialization: () => Promise.resolve({ account: state.account }),
  probeClaudeUsage: () =>
    state.error
      ? Promise.reject(state.error)
      : Promise.resolve({ account: state.account, usage: state.usage }),
}));

vi.mock("node:fs", () => ({
  default: {
    readFileSync: (file: string) => {
      state.files.push(file);
      return JSON.stringify({
        oauthAccount: {
          accountUuid: "4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
          organizationType: "claude_pro",
          organizationRateLimitTier: "default_claude_ai",
        },
      });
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
  readClaudeUsageAccountKey,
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
  state.error = null;
  state.account = signedIn;
  state.usage = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 40, resets_at: "2026-11-05T20:00:00Z" },
      seven_day: null,
    },
  };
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

  it.each([
    ["Claude Code has no usable login", signedOut, true],
    ["plan limits do not apply to the login", signedIn, false],
  ])(
    "reports usage as signed out when %s",
    async (_case, account, rateLimitsAvailable) => {
      state.account = account;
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

  it.each([false, true])(
    "retains the local quota identity when usage fails (throws: %s)",
    async (throws) => {
      state.usage = { rate_limits_available: true, rate_limits: null };
      if (throws) state.error = new Error("usage probe failed");
      expect(await getClaudeProviderUsage({})).toMatchObject({
        supported: true,
        usage: {
          status: "error",
          accountKey: "anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f",
        },
      });
    },
  );

  it("does not attribute an explicit OAuth token to the local profile", async () => {
    state.usage = { rate_limits_available: true, rate_limits: null };
    expect(
      await getClaudeProviderUsage({ CLAUDE_CODE_OAUTH_TOKEN: "test-token" }),
    ).toMatchObject({
      supported: true,
      usage: { status: "error", accountKey: undefined },
    });
  });

  it("resolves usage identity from the session HOME instead of the bridge HOME", () => {
    vi.stubEnv("HOME", "/bridge-home");
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");

    expect(
      readClaudeUsageAccountKey({ HOME: "/session-home" }, "/workspace"),
    ).toBe("anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f");
    expect(state.files).toEqual([path.resolve("/session-home/.claude.json")]);
  });

  it("resolves usage identity from relative CLAUDE_CONFIG_DIR at the session cwd", () => {
    expect(
      readClaudeUsageAccountKey(
        { HOME: "/session-home", CLAUDE_CONFIG_DIR: "profile" },
        "/session-workspace",
      ),
    ).toBe("anthropic:account:4f6c1d2e-8a9b-4c3d-9e1f-2a3b4c5d6e7f");
    expect(state.files).toEqual([
      path.resolve("/session-workspace/profile/.claude.json"),
    ]);
  });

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
});
