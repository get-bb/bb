import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetChatGptCloudflareCookiesForTests } from "../ai/chatgpt-fetch.js";
import {
  __testing,
  getCodexProviderHealth,
  getCodexProviderInstallationRun,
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
});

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

  it
    .skipIf(process.platform === "win32")
    .each(["direct", "shim", "split-shim", "external"])(
    "uses the package manager for the selected %s Codex executable",
    async (kind) => {
      const binDir = path.join(homeDir, "bin");
      const codex = path.join(binDir, "codex");
      const mise = path.join(binDir, "mise");
      const installRoot = path.join(homeDir, "mise", "0.150.0");
      const installedCodex = path.join(installRoot, "bin", "codex");
      const tool = "aqua:openai/codex";
      const outdated = path.join(homeDir, "outdated.json");
      await fs.mkdir(path.dirname(installedCodex), { recursive: true });
      await fs.copyFile(codex, installedCodex);
      await fs.writeFile(
        mise,
        `#!/bin/sh
case "${"$"}{0##*/}:$*" in
  codex:--version) echo 'codex-cli 0.150.0' ;;
  'mise:which codex') echo '${installedCodex}' ;;
  'mise:ls --current --json') echo '${JSON.stringify({
    [tool]: [{ install_path: installRoot, installed: true }],
  })}' ;;
  'mise:outdated --json ${tool}') /bin/cat '${outdated}' ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      await fs.writeFile(
        path.join(binDir, "npm"),
        '#!/bin/sh\n[ "$1" = view ] && echo 0.999.0\n',
        { mode: 0o755 },
      );
      if (kind === "split-shim") {
        const shimDir = path.join(homeDir, "shims");
        const systemBin = path.join(homeDir, "system-bin");
        await fs.mkdir(shimDir);
        await fs.mkdir(systemBin);
        const systemMise = path.join(systemBin, "mise");
        await fs.copyFile(mise, systemMise);
        await fs.symlink(systemMise, path.join(shimDir, "codex"));
        vi.stubEnv(
          "PATH",
          `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
        );
      } else if (kind !== "external") {
        await fs.unlink(codex);
        await fs.symlink(kind === "shim" ? mise : installedCodex, codex);
      }
      await fs.writeFile(outdated, "{}");
      const managed = kind !== "external";
      await expect(
        getCodexProviderInstallationStatus(process.env, undefined, true),
      ).resolves.toMatchObject({
        latestVersion: managed ? "0.150.0" : "0.999.0",
        needsUpdate: !managed,
        installAction: managed ? null : { command: "codex update" },
      });

      await fs.writeFile(
        outdated,
        JSON.stringify({ [tool]: { latest: "0.151.0" } }),
      );
      await expect(
        getCodexProviderInstallationStatus(process.env, undefined, true),
      ).resolves.toMatchObject({
        latestVersion: managed ? "0.151.0" : "0.999.0",
        installAction: {
          command: managed ? `mise upgrade ${tool}` : "codex update",
        },
      });
      await expect(
        getCodexProviderInstallationRun(process.env, "update"),
      ).resolves.toEqual({
        available: true,
        command: managed
          ? {
              command: mise,
              args: ["upgrade", tool],
              displayCommand: `mise upgrade ${tool}`,
            }
          : {
              command: "codex",
              args: ["update"],
              displayCommand: "codex update",
            },
        verification: {
          kind: "version_at_least",
          version: managed ? "0.151.0" : "0.999.0",
        },
      });
      await expect(
        getCodexProviderInstallationRun(process.env, "install"),
      ).resolves.toMatchObject({
        available: false,
      });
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
