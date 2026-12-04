import { describe, expect, it } from "vitest";
import { resolveThreadEnvironment } from "./thread-shell-environment.js";

const resolve = (
  baseShellEnv: Record<string, string>,
  contributedEnv: Parameters<
    typeof resolveThreadEnvironment
  >[0]["contributedEnv"] = [],
) =>
  resolveThreadEnvironment({
    environmentId: "env-1",
    threadId: "thread-1",
    baseShellEnv,
    contributedEnv,
  });

describe("resolveThreadEnvironment", () => {
  it.each([
    "ANTHROPIC_AUTH_TOKEN",
    "CODEX_POOL_AUTH_TOKEN",
    "BB_ACCOUNT_POOL_PARENT_TOKEN",
    "OPENAI_API_KEY",
    "CLIENT_SECRET",
    "DB_PASSWORD",
    "DB_PASSWD",
    "PROXY_CREDENTIAL",
    "API_BEARER",
    "SESSION_COOKIE",
    "GITHUB_PAT",
    "NPM_AUTH",
    "HTTP_AUTHORIZATION",
    "AUTH_PROXY_URL",
  ])("masks plugin-contributed %s in entries while keeping envVars", (name) => {
    const resolved = resolve({}, [
      {
        name,
        value: "synthetic-credential-7181",
        source: { plugin: "account-pool" },
        reason: "Route through the hub",
      },
    ]);

    expect(resolved.envVars[name]).toBe("synthetic-credential-7181");
    expect(resolved.entries).toContainEqual({
      name,
      source: { plugin: "account-pool" },
      value: { masked: true },
      reason: "Route through the hub",
    });
    expect(JSON.stringify(resolved.entries)).not.toContain(
      "synthetic-credential-7181",
    );
  });

  it("masks credential-named shell variables and keeps non-credential shell variables", () => {
    const resolved = resolve({
      GITHUB_TOKEN: "synthetic-shell-token",
      CLAUDE_CODE_OAUTH_TOKEN: "synthetic-oauth-token",
      GIT_AUTHOR_NAME: "octocat",
      GIT_AUTHOR_EMAIL: "octocat@example.com",
      PATH: "/usr/bin",
    });

    expect(resolved.envVars.GITHUB_TOKEN).toBe("synthetic-shell-token");
    expect(resolved.envVars.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      "synthetic-oauth-token",
    );
    expect(resolved.entries).toContainEqual({
      name: "GITHUB_TOKEN",
      source: "shell",
      value: { masked: true },
    });
    expect(resolved.entries).toContainEqual({
      name: "CLAUDE_CODE_OAUTH_TOKEN",
      source: "shell",
      value: { masked: true },
    });
    expect(resolved.entries).toContainEqual({
      name: "GIT_AUTHOR_NAME",
      source: "shell",
      value: "octocat",
    });
    expect(resolved.entries).toContainEqual({
      name: "GIT_AUTHOR_EMAIL",
      source: "shell",
      value: "octocat@example.com",
    });
    expect(resolved.entries).toContainEqual({
      name: "PATH",
      source: "shell",
      value: "/usr/bin",
    });
    expect(JSON.stringify(resolved.entries)).not.toContain(
      "synthetic-shell-token",
    );
    expect(JSON.stringify(resolved.entries)).not.toContain(
      "synthetic-oauth-token",
    );
  });

  it("keeps non-credential plugin values unmasked and always masks core entries", () => {
    const resolved = resolve({}, [
      {
        name: "ANTHROPIC_BASE_URL",
        value: "http://127.0.0.1:3334/hub",
        source: { plugin: "account-pool" },
        reason: "Route through the hub",
      },
      {
        name: "ENABLE_TOOL_SEARCH",
        value: "true",
        source: { plugin: "account-pool" },
        reason: "Keep tool search enabled",
      },
      {
        name: "CUSTOM_PROJECT_SETTING",
        value: "core-secret-value",
        source: { core: "project-environment" },
        reason: "Project setting",
      },
    ]);

    expect(resolved.entries).toContainEqual({
      name: "ANTHROPIC_BASE_URL",
      source: { plugin: "account-pool" },
      value: "http://127.0.0.1:3334/hub",
      reason: "Route through the hub",
    });
    expect(resolved.entries).toContainEqual({
      name: "ENABLE_TOOL_SEARCH",
      source: { plugin: "account-pool" },
      value: "true",
      reason: "Keep tool search enabled",
    });
    expect(resolved.entries).toContainEqual({
      name: "CUSTOM_PROJECT_SETTING",
      source: { core: "project-environment" },
      value: { masked: true },
      reason: "Project setting",
    });
  });
});
