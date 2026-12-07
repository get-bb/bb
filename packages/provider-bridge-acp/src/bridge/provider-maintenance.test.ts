import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GROK_ACP_MAINTENANCE,
  __testing,
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
  getAcpProviderUsage,
} from "./provider-maintenance.js";

function grokMissingInstallationStatus() {
  return {
    executableName: "grok",
    executablePath: null,
    installed: false,
    installSource: "notInstalled" as const,
    currentVersion: null,
    latestVersion: null,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction: {
      kind: "install" as const,
      label: "Install" as const,
      command: "install Grok Build",
    },
    needsUpdate: false,
    versionUnsupported: false,
  };
}

async function writeFakeCli(directory: string, body: string): Promise<string> {
  const script = path.join(directory, "cli.cjs");
  await writeFile(script, body);
  const command = path.join(
    directory,
    process.platform === "win32" ? "grok.cmd" : "grok",
  );
  await writeFile(
    command,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "%~dp0cli.cjs" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}' "$@"\n`,
    { mode: 0o755 },
  );
  return command;
}

async function withFakeCli<T>(
  body: string,
  run: (command: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "bb-acp-cli-"));
  try {
    return await run(await writeFakeCli(directory, body));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function fakeGrok(args: {
  whoami: unknown;
  usage?: unknown;
  update?: unknown;
}): string {
  return `
const [command] = process.argv.slice(2);
if (command === "--version") {
  console.log("grok 2.0.5 (d7d7ffad0170, public 1.0.96) [unified]");
} else if (command === "whoami") {
  console.log(${JSON.stringify(JSON.stringify(args.whoami))});
} else if (command === "usage") {
  ${
    args.usage === undefined
      ? `console.error("Error: Not signed in."); process.exit(1);`
      : `console.log(${JSON.stringify(JSON.stringify(args.usage))});`
  }
} else if (command === "update") {
  console.log(${JSON.stringify(JSON.stringify(args.update ?? {}))});
} else {
  process.exit(2);
}
`;
}

const SIGNED_IN = {
  status: "authenticated",
  isAuthenticated: true,
  userInfo: { email: "grok@example.com", firstName: "Grok" },
};

const SIGNED_OUT = {
  status: "unauthenticated",
  isAuthenticated: false,
  message: "Not logged in",
};

function fakeLegacyGrok(version = "1.0.100"): string {
  return `
const [command] = process.argv.slice(2);
if (command === "--version") {
  console.log("grok ${version}");
} else if (command === "whoami") {
  console.error("error: unexpected argument '--format' found");
  console.error("  tip: a similar argument exists: '--effort'");
  console.error("Usage: grok --reasoning-effort <EFFORT> <PROMPT>... For more information, try '--help'.");
  process.exit(2);
} else if (command === "usage") {
  console.error("Error: grok usage can't show your plan's usage here yet. Run /usage inside grok instead.");
  process.exit(1);
} else if (command === "update") {
  console.log("No updates available.");
} else {
  process.exit(2);
}
`;
}

async function withGrokHome<T>(
  authJson: unknown | undefined,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const homeDir = await mkdtemp(path.join(tmpdir(), "bb-grok-home-"));
  try {
    if (authJson !== undefined) {
      const grokDir = path.join(homeDir, ".grok");
      await mkdir(grokDir, { recursive: true });
      await writeFile(
        path.join(grokDir, "auth.json"),
        JSON.stringify(authJson),
      );
    }
    return await run({
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      GROK_HOME: "",
    });
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
}

describe("ACP provider maintenance", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it.each([
    ["grok 2.0.5 (d7d7ffad0170, public 1.0.96) [unified]", "2.0.5"],
    ["v2.1.0-beta.3", "2.1.0-beta.3"],
    ["no version available", null],
    ["1.2.3-beta..1", null],
  ])(
    "reports installed and health versions for %s",
    async (output, version) => {
      await withFakeCli(
        `console.log(${JSON.stringify(output)});`,
        async (command) => {
          expect(
            await getAcpProviderInstallationStatus({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env: process.env,
            }),
          ).toMatchObject({
            installed: true,
            currentVersion: version,
            latestVersion: null,
            needsUpdate: false,
            versionUnsupported: false,
          });
          expect(
            await getAcpProviderHealth({
              command,
              maintenance: undefined,
              env: process.env,
            }),
          ).toMatchObject({
            supported: true,
            health: { status: "ready", installedVersion: version },
          });
        },
      );
    },
  );

  it("reads the Grok Build account from grok whoami", async () => {
    await withFakeCli(fakeGrok({ whoami: SIGNED_IN }), async (command) => {
      expect(
        await getAcpProviderHealth({
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          env: process.env,
        }),
      ).toMatchObject({
        supported: true,
        health: {
          status: "ready",
          accountEmail: "grok@example.com",
          installedVersion: "2.0.5",
          loginCommand: "grok login",
          canInstall: true,
        },
      });
    });
    await withFakeCli(fakeGrok({ whoami: SIGNED_OUT }), async (command) => {
      expect(
        await getAcpProviderHealth({
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          env: process.env,
        }),
      ).toMatchObject({
        supported: true,
        health: { status: "unauthenticated", accountEmail: null },
      });
    });
  });

  it("offers grok update when Grok Build's own check finds a newer build", async () => {
    await withFakeCli(
      fakeGrok({
        whoami: SIGNED_IN,
        update: {
          currentVersion: "2.0.5",
          latestVersion: "2.0.6",
          updateAvailable: true,
        },
      }),
      async (command) => {
        const args = {
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          env: process.env,
        };
        expect(await getAcpProviderInstallationStatus(args)).toMatchObject({
          installed: true,
          currentVersion: "2.0.5",
          latestVersion: "2.0.6",
          needsUpdate: true,
          installAction: {
            kind: "update",
            label: "Update",
            command: "grok update",
          },
        });
        expect(
          await getAcpProviderInstallationRun({ ...args, action: "update" }),
        ).toEqual({
          available: true,
          command: {
            command,
            args: ["update"],
            displayCommand: "grok update",
          },
          verification: { kind: "version_changed", previousVersion: "2.0.5" },
        });
        expect(
          await getAcpProviderInstallationRun({ ...args, action: "install" }),
        ).toMatchObject({ available: false });
      },
    );
  });

  it("offers nothing when Grok Build is current or cannot check", async () => {
    for (const update of [
      {
        currentVersion: "2.0.5",
        latestVersion: "2.0.5",
        updateAvailable: false,
      },
      { error: "no channel" },
    ]) {
      await withFakeCli(
        fakeGrok({ whoami: SIGNED_IN, update }),
        async (command) => {
          expect(
            await getAcpProviderInstallationStatus({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env: process.env,
            }),
          ).toMatchObject({ needsUpdate: false, installAction: null });
        },
      );
    }
  });

  it("reads the Grok Build plan limit from grok usage", async () => {
    await withFakeCli(
      fakeGrok({
        whoami: SIGNED_IN,
        usage: {
          status: "ok",
          plan: "Pro",
          period: "monthly",
          usedPercent: 41.6,
          resetsAt: "2026-12-18T16:21:24Z",
          payAsYouGo: { mode: "limited", usedCents: 1250, limitCents: 5000 },
          partialFailure: null,
        },
      }),
      async (command) => {
        expect(
          await getAcpProviderUsage({
            command,
            maintenance: GROK_ACP_MAINTENANCE,
            dialectId: "grok",
            env: process.env,
          }),
        ).toEqual({
          supported: true,
          usage: {
            status: "ok",
            accountEmail: "grok@example.com",
            planLabel: "Pro",
            windows: [
              {
                label: "Monthly usage",
                usedPercent: 42,
                resetsAt: "2026-12-18T16:21:24Z",
              },
              {
                label: "Pay as you go",
                usedPercent: 25,
                resetsAt: "2026-12-18T16:21:24Z",
                cost: { usedUsdCents: 1250, limitUsdCents: 5000 },
              },
            ],
          },
        });
      },
    );
  });

  it("reports a signed-out Grok Build without asking for usage", async () => {
    await withFakeCli(fakeGrok({ whoami: SIGNED_OUT }), async (command) => {
      expect(
        await getAcpProviderUsage({
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          dialectId: "grok",
          env: process.env,
        }),
      ).toEqual({ supported: true, usage: { status: "unauthenticated" } });
    });
  });

  it("drops a pay-as-you-go window without a limit", () => {
    expect(
      __testing.normalizeGrokUsage(
        {
          status: "ok",
          plan: "Free",
          usedPercent: 120,
          resetsAt: null,
          payAsYouGo: { mode: "off", usedCents: 0, limitCents: 0 },
        },
        null,
      ),
    ).toEqual({
      status: "ok",
      accountEmail: null,
      planLabel: "Free",
      windows: [{ label: "Plan usage", usedPercent: 100, resetsAt: null }],
    });
    expect(__testing.normalizeGrokUsage({ status: "error" }, null)).toBeNull();
  });

  it("falls back to auth.json and CLI billing endpoints when grok whoami is unsupported", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://cli-chat-proxy.grok.com/v1/billing?format=credits") {
        return Response.json({
          config: {
            currentPeriod: {
              type: "USAGE_PERIOD_TYPE_WEEKLY",
              start: "2026-12-04T00:00:00Z",
              end: "2026-12-11T00:00:00+00:00",
            },
            creditUsagePercent: 27.4,
            billingPeriodEnd: "2026-12-11T00:00:00+00:00",
          },
        });
      }
      if (
        url === "https://cli-chat-proxy.grok.com/v1/user?include=subscription"
      ) {
        return Response.json({
          email: "grok100@example.com",
          subscriptionTier: "SuperGrokPro",
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await withGrokHome(
      {
        "https://auth.x.ai:cli": {
          key: "tok-100",
          user_id: "usr-100",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
      },
      async (env) => {
        await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
          expect(
            await getAcpProviderHealth({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env,
            }),
          ).toMatchObject({
            supported: true,
            health: {
              status: "ready",
              installedVersion: "1.0.100",
              accountEmail: null,
            },
          });

          expect(
            await getAcpProviderUsage({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              dialectId: "grok",
              env,
            }),
          ).toEqual({
            supported: true,
            usage: {
              status: "ok",
              accountEmail: "grok100@example.com",
              planLabel: "SuperGrokPro",
              windows: [
                {
                  label: "Weekly usage",
                  usedPercent: 27,
                  resetsAt: "2026-12-11T00:00:00.000Z",
                },
              ],
            },
          });

          expect(
            await getAcpProviderInstallationStatus({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env,
            }),
          ).toMatchObject({
            installed: true,
            currentVersion: "1.0.100",
            needsUpdate: false,
            installAction: null,
          });
        });
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstHeaders = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(firstHeaders.get("Authorization")).toBe("Bearer tok-100");
    expect(firstHeaders.get("X-XAI-Token-Auth")).toBe("xai-grok-cli");
    expect(firstHeaders.get("x-grok-client-version")).toBe("1.0.100");
    expect(firstHeaders.get("x-grok-client-mode")).toBe("cli");
    expect(firstHeaders.get("x-userid")).toBe("usr-100");
  });

  it("reports legacy Grok Build as unauthenticated when auth.json is absent", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    await withGrokHome(undefined, async (env) => {
      await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
        expect(
          await getAcpProviderHealth({
            command,
            maintenance: GROK_ACP_MAINTENANCE,
            env,
          }),
        ).toMatchObject({
          supported: true,
          health: {
            status: "unauthenticated",
            installedVersion: "1.0.100",
            accountEmail: null,
          },
        });

        expect(
          await getAcpProviderUsage({
            command,
            maintenance: GROK_ACP_MAINTENANCE,
            dialectId: "grok",
            env,
          }),
        ).toEqual({ supported: true, usage: { status: "unauthenticated" } });
      });
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports expired usage when auth.json expires_at has passed or billing returns 401", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 401 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await withGrokHome(
      {
        "https://auth.x.ai:cli": {
          key: "tok-expired",
          user_id: "usr-100",
          expires_at: Math.floor(Date.now() / 1000) - 60,
        },
      },
      async (env) => {
        const customDir = path.join(env.HOME!, "custom-grok");
        await mkdir(customDir, { recursive: true });
        await writeFile(
          path.join(customDir, "auth.json"),
          JSON.stringify({
            "https://auth.x.ai:cli": {
              key: "tok-expired",
              user_id: "usr-100",
              expires_at: Math.floor(Date.now() / 1000) - 60,
            },
          }),
        );
        const grokEnv = { ...env, GROK_HOME: customDir };
        await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
          expect(
            await getAcpProviderHealth({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env: grokEnv,
            }),
          ).toMatchObject({
            supported: true,
            health: { status: "ready", installedVersion: "1.0.100" },
          });
          expect(
            await getAcpProviderUsage({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              dialectId: "grok",
              env: grokEnv,
            }),
          ).toEqual({ supported: true, usage: { status: "expired" } });
        });
      },
    );
    expect(fetchMock).not.toHaveBeenCalled();

    await withGrokHome(
      {
        "https://auth.x.ai:cli": {
          key: "tok-revoked",
          user_id: "usr-100",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
      },
      async (env) => {
        await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
          expect(
            await getAcpProviderUsage({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              dialectId: "grok",
              env,
            }),
          ).toEqual({ supported: true, usage: { status: "expired" } });
        });
      },
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries once on transient network errors when fetching Grok billing usage", async () => {
    let billingCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://cli-chat-proxy.grok.com/v1/billing?format=credits") {
        billingCalls += 1;
        if (billingCalls === 1) {
          throw new Error("getaddrinfo ENOTFOUND cli-chat-proxy.grok.com");
        }
        return Response.json({
          config: {
            currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" },
            billingPeriodEnd: "2026-12-11T00:00:00Z",
          },
        });
      }
      throw new Error("user endpoint unavailable");
    });
    vi.stubGlobal("fetch", fetchMock);

    await withGrokHome(
      {
        "https://auth.x.ai:cli": {
          key: "tok-retry",
          user_id: "usr-retry",
          expires_at: Date.now() + 3600_000,
        },
      },
      async (env) => {
        await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
          expect(
            await getAcpProviderUsage({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              dialectId: "grok",
              env,
            }),
          ).toEqual({
            supported: true,
            usage: {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [
                {
                  label: "Weekly usage",
                  usedPercent: 0,
                  resetsAt: "2026-12-11T00:00:00.000Z",
                },
              ],
            },
          });
        });
      },
    );
    expect(billingCalls).toBe(2);
  });

  it("prefers an unexpired auth.json entry, sanitizes thrown tokens, and keeps errors for broken 2.0.5 CLIs", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("failed with tok-valid");
    });
    vi.stubGlobal("fetch", fetchMock);

    await withGrokHome(
      {
        "https://auth.x.ai:old": {
          key: "tok-old",
          expires_at: Math.floor(Date.now() / 1000) - 60,
        },
        "https://auth.x.ai:new": {
          key: "tok-valid",
          user_id: "usr-valid",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        },
      },
      async (env) => {
        await withFakeCli(fakeLegacyGrok("1.0.100"), async (command) => {
          const result = await getAcpProviderUsage({
            command,
            maintenance: GROK_ACP_MAINTENANCE,
            dialectId: "grok",
            env,
          });
          expect(result).toEqual({
            supported: true,
            usage: {
              status: "error",
              message: "Grok usage could not be collected. Try again.",
              planLabel: null,
              accountEmail: null,
            },
          });
          expect(JSON.stringify(result)).not.toContain("tok-valid");
        });
      },
    );

    await withGrokHome(undefined, async (env) => {
      await withFakeCli(
        `
const [command] = process.argv.slice(2);
if (command === "--version") console.log("grok 2.0.5");
else if (command === "whoami") { console.error("FATAL: panic"); process.exit(1); }
`,
        async (command) => {
          expect(
            await getAcpProviderHealth({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env,
            }),
          ).toMatchObject({
            supported: true,
            health: {
              status: "unknown",
              statusMessage:
                "grok whoami printed an unexpected answer: FATAL: panic",
            },
          });
        },
      );
    });
  });

  it("normalizes CLI billing payloads and preserves subscriptionTier on empty user email", () => {
    expect(__testing.normalizeGrokBillingUsage({}, {}, null)).toEqual({
      status: "error",
      message: "Grok usage response was malformed.",
      planLabel: null,
      accountEmail: null,
    });

    expect(
      __testing.normalizeGrokBillingUsage(
        {
          config: {
            creditUsagePercent: 41.6,
            currentPeriod: {
              type: "USAGE_PERIOD_TYPE_MONTHLY",
              end: "2026-12-31T23:59:59+00:00",
            },
            onDemandCap: { val: 5000 },
            onDemandUsed: { val: 1250 },
          },
        },
        { email: "", subscriptionTier: "SuperGrokHeavy" },
        null,
      ),
    ).toEqual({
      status: "ok",
      accountEmail: null,
      planLabel: "SuperGrokHeavy",
      windows: [
        {
          label: "Monthly usage",
          usedPercent: 42,
          resetsAt: "2026-12-31T23:59:59.000Z",
        },
        {
          label: "Pay as you go",
          usedPercent: 25,
          resetsAt: "2026-12-31T23:59:59.000Z",
          cost: { usedUsdCents: 1250, limitUsdCents: 5000 },
        },
      ],
    });
  });

  it("offers the installer only through a fresh matching action", () => {
    expect(
      __testing.buildProviderInstallationRun(grokMissingInstallationStatus(), {
        maintenance: GROK_ACP_MAINTENANCE,
        command: "grok",
        action: "install",
      }),
    ).toMatchObject({
      available: true,
      command:
        process.platform === "win32"
          ? { command: "powershell.exe" }
          : { command: "sh" },
      verification: { kind: "installed" },
    });
    expect(
      __testing.buildProviderInstallationRun(
        { ...grokMissingInstallationStatus(), installAction: null },
        { maintenance: undefined, command: "opencode", action: "install" },
      ),
    ).toEqual({
      available: false,
      message: "opencode install is not available on this host.",
    });
    expect(
      __testing.buildProviderInstallationRun(grokMissingInstallationStatus(), {
        maintenance: undefined,
        command: "opencode",
        action: "install",
      }),
    ).toEqual({
      available: false,
      message: "opencode install is not available on this host.",
    });
  });
});
