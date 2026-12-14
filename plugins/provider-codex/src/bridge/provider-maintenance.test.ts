import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __testing,
  getCodexProviderInstallationStatus,
} from "./provider-maintenance.js";

import { handleLine } from "./bridge.js";
import { stubFakeCodexAppServer } from "./fake-codex-app-server-harness.js";

async function writeFakeCli(args: {
  binDir: string;
  name: string;
  output: string;
  touchPath?: string;
}): Promise<void> {
  if (process.platform === "win32") {
    const lines = [
      "@echo off",
      ...(args.touchPath === undefined
        ? []
        : [`type nul > "${args.touchPath}"`]),
      `echo ${args.output}`,
    ];
    await fs.writeFile(
      path.join(args.binDir, `${args.name}.cmd`),
      `${lines.join("\r\n")}\r\n`,
    );
    return;
  }
  const touch =
    args.touchPath === undefined ? "" : `touch '${args.touchPath}'\n`;
  await fs.writeFile(
    path.join(args.binDir, args.name),
    `#!/bin/sh\n${touch}echo "${args.output}"\n`,
    { mode: 0o755 },
  );
}

function installationStatus() {
  return {
    executableName: "codex",
    executablePath: "/usr/local/bin/codex",
    installed: true,
    installSource: "npmGlobal" as const,
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    minimumSupportedVersion: "0.136.0",
    npmPackageName: "@openai/codex",
    npmGlobalPackageVersion: "1.0.0",
    installAction: {
      kind: "update" as const,
      label: "Update" as const,
      command: "codex update",
    },
    needsUpdate: true,
    versionUnsupported: false,
  };
}

describe("Codex provider maintenance", () => {
  it("resolves a fresh typed update plan and rejects a stale action", () => {
    expect(
      __testing.buildProviderInstallationRun(installationStatus(), "update"),
    ).toEqual({
      available: true,
      command: {
        command: "codex",
        args: ["update"],
        displayCommand: "codex update",
      },
      verification: { kind: "version_at_least", version: "1.1.0" },
    });
    expect(
      __testing.buildProviderInstallationRun(installationStatus(), "install"),
    ).toEqual({
      available: false,
      message: "Codex install is no longer available on this host.",
    });
  });
});

describe("Codex credential health and usage", () => {
  const tempDirs: string[] = [];
  let homeDir: string;

  beforeEach(async () => {
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-codex-maint-"));
    tempDirs.push(homeDir);
    const binDir = path.join(homeDir, "bin");
    await fs.mkdir(binDir);
    await writeFakeCli({ binDir, name: "codex", output: "codex-cli 0.150.0" });
    vi.stubEnv("HOME", homeDir);
    vi.stubEnv("USERPROFILE", homeDir);
    vi.stubEnv("CODEX_HOME", "");
    vi.stubEnv("PATH", `${binDir}${path.delimiter}${process.env.PATH ?? ""}`);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => fs.rm(dir, { force: true, recursive: true })),
    );
  });

  it.each([
    ["0.135.0", undefined, true],
    ["0.140.0", undefined, false],
    ["0.140.0", "thread_rewind", true],
    ["0.150.0", "thread_rewind", false],
    ["unparseable", "thread_rewind", true],
  ] as const)(
    "checks local compatibility without update discovery: %s / %s",
    async (version, requirement, unsupported) => {
      const binDir = path.join(homeDir, "bin");
      const marker = path.join(homeDir, "npm-probed");
      await writeFakeCli({
        binDir,
        name: "codex",
        output: `codex-cli ${version}`,
      });
      await writeFakeCli({
        binDir,
        name: "npm",
        output: "1.1.0",
        touchPath: marker,
      });

      const status = await getCodexProviderInstallationStatus(
        process.env,
        requirement,
        false,
      );

      expect(status.installed).toBe(true);
      expect(status.versionUnsupported).toBe(unsupported);
      expect(status.latestVersion).toBeNull();
      await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  const chatGptAccount = {
    account: { type: "chatgpt", email: "codex@example.com", planType: "plus" },
    requiresOpenaiAuth: true,
  };

  async function maintenance(
    method: "provider/health" | "provider/usage",
    script: Record<string, unknown> = {},
  ) {
    const scriptPath = path.join(homeDir, "app-server.json");
    const launchLogPath = path.join(homeDir, "launch.jsonl");
    const requestLogPath = path.join(homeDir, "requests.jsonl");
    const codexHome = path.join(homeDir, "codex-profile");
    await Promise.all([
      fs.writeFile(
        scriptPath,
        JSON.stringify({ ...script, launchLogPath, requestLogPath }),
      ),
      fs.writeFile(launchLogPath, ""),
      fs.writeFile(requestLogPath, ""),
    ]);
    stubFakeCodexAppServer(scriptPath);
    const harness = createBridgeJsonRpcTestHarness(handleLine);
    try {
      harness.sendRequest(1, method, {
        providerId: "codex",
        envVars: { CODEX_HOME: codexHome },
      });
      const { result } = await harness.waitForResponse(1);
      return {
        result,
        requests: await fs.readFile(requestLogPath, "utf8"),
        launches: await fs.readFile(launchLogPath, "utf8"),
        codexHome,
      };
    } finally {
      harness.restore();
    }
  }

  it("reports a signed-in Codex as ready without an auth.json file", async () => {
    const { result, requests } = await maintenance("provider/health", {
      accountRead: chatGptAccount,
    });
    expect(result).toMatchObject({
      supported: true,
      health: {
        status: "ready",
        accountEmail: "codex@example.com",
        installedVersion: "0.150.0",
        planLabel: null,
        internal_DO_NOT_USE_setupGuidePlanLabel: "Plus",
      },
    });
    expect(requests).toContain('"refreshToken":false');
    expect(requests).not.toContain("account/rateLimits/read");
  });

  it("reads the signed-in account's quota windows without an auth.json file", async () => {
    const { result, launches, codexHome } = await maintenance("provider/usage", {
      accountRead: chatGptAccount,
      rateLimitRead: {
        result: {
          rateLimits: {
            primary: {
              usedPercent: 42.4,
              windowDurationMins: 300,
              resetsAt: 1_750_000_000,
            },
            secondary: {
              usedPercent: 120,
              windowDurationMins: 10_080,
              resetsAt: null,
            },
          },
        },
      },
    });
    expect(result).toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountKey: null,
        accountEmail: "codex@example.com",
        planLabel: "Plus",
        plan: { id: "plus", multiplier: null },
        windows: [
          {
            label: "Current session",
            kind: "five-hour",
            usedPercent: 42,
            resetsAt: "2025-06-15T15:06:40.000Z",
          },
          {
            label: "Weekly limit",
            kind: "weekly",
            usedPercent: 100,
            resetsAt: null,
          },
        ],
      },
    });
    expect(launches).toContain(JSON.stringify(codexHome));
  });

  it("asks the user to sign in only when the app-server needs a login", async () => {
    const { result, requests } = await maintenance("provider/usage");
    expect(result).toEqual({
      supported: true,
      usage: { status: "unauthenticated" },
    });
    expect(requests).not.toContain("account/rateLimits/read");
  });

  it("skips reading plan limits for API-key auth", async () => {
    const { result, requests } = await maintenance("provider/usage", {
      accountRead: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
    });
    expect(result).toMatchObject({
      usage: {
        status: "error",
        message: expect.stringContaining("API key"),
      },
    });
    expect(requests).not.toContain("account/rateLimits/read");
  });

  it("reports a failed quota read as an error for the signed-in account", async () => {
    const { result } = await maintenance("provider/usage", {
      accountRead: chatGptAccount,
      rateLimitRead: { error: true },
    });
    expect(result).toMatchObject({
      usage: {
        status: "error",
        accountEmail: "codex@example.com",
        message: expect.stringContaining("Quota read unavailable"),
      },
    });
  });
});
