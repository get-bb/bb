import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetChatGptCloudflareCookiesForTests } from "../ai/chatgpt-fetch.js";
import {
  __testing,
  getCodexProviderHealth,
  getCodexProviderInstallationStatus,
  getCodexProviderUsage,
} from "./provider-maintenance.js";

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
  it("normalizes subscription windows and plan labels at the plugin boundary", () => {
    expect(
      __testing.normalizeUsage(
        {
          plan_type: "plus",
          rate_limit: {
            primary_window: {
              used_percent: 42.4,
              reset_at: 1_750_000_000,
              limit_window_seconds: 18_000,
            },
            secondary_window: {
              used_percent: 120,
              reset_at: null,
              limit_window_seconds: 604_800,
            },
          },
        },
        "codex@example.com",
      ),
    ).toEqual({
      status: "ok",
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
    });
  });

  it("owns the stricter CLI requirement for thread rewind", () => {
    expect(__testing.minimumSupportedVersionForRequirement()).toBe("0.136.0");
    expect(
      __testing.minimumSupportedVersionForRequirement("thread_rewind"),
    ).toBe("0.143.0");
  });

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

  it("reinstalls an npm-installed Codex that cannot report its version instead of running it", () => {
    expect(
      __testing.buildProviderInstallationRun(
        { ...installationStatus(), currentVersion: null },
        "update",
      ),
    ).toEqual({
      available: true,
      command: {
        command: process.platform === "win32" ? "npm.cmd" : "npm",
        args: ["install", "-g", "@openai/codex@latest"],
        displayCommand: `${process.platform === "win32" ? "npm.cmd" : "npm"} install -g @openai/codex@latest`,
      },
      verification: { kind: "version_at_least", version: "1.1.0" },
    });
  });
});

describe.skipIf(process.platform === "win32")(
  "Codex installation status with a broken CLI",
  () => {
    let rootDir: string;

    beforeEach(async () => {
      rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-codex-broken-"));
      const binDir = path.join(rootDir, "bin");
      await fs.mkdir(binDir);
      await fs.writeFile(
        path.join(binDir, "codex"),
        "#!/bin/sh\necho 'Error: Missing optional dependency @openai/codex-linux-x64.' >&2\nexit 1\n",
        { mode: 0o755 },
      );
      await fs.writeFile(
        path.join(binDir, "npm"),
        [
          "#!/bin/sh",
          'case "$1" in',
          `  prefix) echo '${rootDir}' ;;`,
          "  view) echo 0.173.0 ;;",
          `  list) echo '{"dependencies":{"@openai/codex":{"version":"0.173.0"}}}' ;;`,
          "esac",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${binDir}${path.delimiter}/usr/bin:/bin`);
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await fs.rm(rootDir, { force: true, recursive: true });
    });

    it("offers an npm reinstall when the installed CLI cannot report its version", async () => {
      const status = await getCodexProviderInstallationStatus(
        process.env,
        undefined,
        true,
      );

      expect(status).toMatchObject({
        installed: true,
        installSource: "npmGlobal",
        currentVersion: null,
        latestVersion: "0.173.0",
        needsUpdate: true,
        installAction: {
          kind: "update",
          command: "npm install -g @openai/codex@latest",
        },
      });
    });
  },
);

describe("Codex credential health and usage", () => {
  const tempDirs: string[] = [];
  let homeDir: string;

  function base64UrlJson(value: object): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
  }

  function createAccessToken(args: {
    accountId: string;
    email: string;
    expSeconds: number;
    planType?: string;
  }): string {
    const payload = {
      exp: args.expSeconds,
      email: args.email,
      "https://api.openai.com/auth": {
        chatgpt_account_id: args.accountId,
        ...(args.planType === undefined
          ? {}
          : { chatgpt_plan_type: args.planType }),
      },
    };
    return `${base64UrlJson({ alg: "none", typ: "JWT" })}.${base64UrlJson(payload)}.sig`;
  }

  async function writeAuthJson(contents: string): Promise<void> {
    const codexHome = path.join(homeDir, ".codex");
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(path.join(codexHome, "auth.json"), contents);
  }

  function writeChatGptAuth(accessToken: string): Promise<void> {
    return writeAuthJson(
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: accessToken, refresh_token: "refresh" },
      }),
    );
  }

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
    vi.unstubAllGlobals();
    resetChatGptCloudflareCookiesForTests();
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

  it("reports unauthenticated when auth.json is missing", async () => {
    await expect(getCodexProviderHealth(process.env)).resolves.toEqual({
      supported: true,
      health: {
        status: "unauthenticated",
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        installedVersion: "0.150.0",
        minimumSupportedVersion: "0.136.0",
        canInstall: true,
        canUpdate: true,
        loginCommand: "codex login --device-auth",
        localLoginCommand: "codex login",
        internal_DO_NOT_USE_setupGuidePlanLabel: null,
      },
    });
    await expect(getCodexProviderUsage(process.env)).resolves.toEqual({
      supported: true,
      usage: { status: "unauthenticated" },
    });
  });

  it("reports expired when the ChatGPT access token has passed its exp", async () => {
    await writeChatGptAuth(
      createAccessToken({
        accountId: "account-123",
        email: "codex@example.com",
        expSeconds: Math.floor(Date.now() / 1000) - 60,
      }),
    );

    await expect(getCodexProviderHealth(process.env)).resolves.toMatchObject({
      health: {
        status: "expired",
        accountEmail: "codex@example.com",
        installedVersion: "0.150.0",
      },
    });
    await expect(getCodexProviderUsage(process.env)).resolves.toEqual({
      supported: true,
      usage: { status: "expired" },
    });
  });

  it("reports the ChatGPT plan for the new setup guide only, keeping main's empty plan label", async () => {
    for (const [offsetSeconds, status] of [
      [3600, "ready"],
      [-60, "expired"],
    ] as const) {
      await writeChatGptAuth(
        createAccessToken({
          accountId: "account-123",
          email: "codex@example.com",
          expSeconds: Math.floor(Date.now() / 1000) + offsetSeconds,
          planType: "pro",
        }),
      );

      await expect(getCodexProviderHealth(process.env)).resolves.toMatchObject({
        health: {
          status,
          accountEmail: "codex@example.com",
          planLabel: null,
          internal_DO_NOT_USE_setupGuidePlanLabel: "Pro",
        },
      });
    }
  });

  it("treats API-key auth as ready with no subscription usage to report", async () => {
    await writeAuthJson(
      JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-test" }),
    );

    await expect(getCodexProviderHealth(process.env)).resolves.toMatchObject({
      health: { status: "ready", accountEmail: null },
    });
    await expect(getCodexProviderUsage(process.env)).resolves.toEqual({
      supported: true,
      usage: {
        status: "error",
        message:
          "Codex is authenticated with an API key, which has no subscription usage limits.",
        planLabel: null,
        accountEmail: null,
      },
    });
  });

  it("surfaces an auth.json that is not JSON as unknown health, not as unauthenticated", async () => {
    await writeAuthJson("{not json");

    await expect(getCodexProviderHealth(process.env)).resolves.toMatchObject({
      supported: true,
      health: { status: "unknown", statusMessage: expect.any(String) },
    });
    await expect(getCodexProviderUsage(process.env)).resolves.toMatchObject({
      supported: true,
      usage: { status: "error", message: expect.any(String) },
    });
  });

  it("fetches usage with the ChatGPT token and retries once through a Cloudflare challenge", async () => {
    const accessToken = createAccessToken({
      accountId: "account-123",
      email: "codex@example.com",
      expSeconds: Math.floor(Date.now() / 1000) + 3600,
    });
    await writeChatGptAuth(accessToken);
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock
      .mockResolvedValueOnce(
        new Response("challenge", {
          status: 403,
          headers: {
            "cf-mitigated": "challenge",
            "set-cookie": "__cf_bm=cloudflare-cookie; Path=/; Secure; HttpOnly",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            plan_type: "plus",
            rate_limit: {
              primary_window: {
                used_percent: 10,
                reset_at: 1_750_000_000,
                limit_window_seconds: 18_000,
              },
            },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getCodexProviderUsage(process.env)).resolves.toEqual({
      supported: true,
      usage: {
        status: "ok",
        accountKey: "openai:chatgpt:account-123",
        accountEmail: "codex@example.com",
        planLabel: "Plus",
        plan: { id: "plus", multiplier: null },
        windows: [
          {
            label: "Current session",
            kind: "five-hour",
            usedPercent: 10,
            resetsAt: "2025-06-15T15:06:40.000Z",
          },
        ],
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchMock.mock.calls[0] ?? [];
    const [retryUrl, retryInit] = fetchMock.mock.calls[1] ?? [];
    expect(firstUrl).toBe("https://chatgpt.com/backend-api/wham/usage");
    expect(retryUrl).toBe("https://chatgpt.com/backend-api/wham/usage");
    expect(new Headers(firstInit?.headers).get("cookie")).toBeNull();
    const retryHeaders = new Headers(retryInit?.headers);
    expect(retryHeaders.get("cookie")).toBe("__cf_bm=cloudflare-cookie");
    expect(retryHeaders.get("authorization")).toBe(`Bearer ${accessToken}`);
    expect(retryHeaders.get("chatgpt-account-id")).toBe("account-123");
  });
});
