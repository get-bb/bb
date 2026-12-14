import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GROK_ACP_MAINTENANCE,
  __testing,
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
  getAcpProviderUsage,
} from "./provider-maintenance.js";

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

const GROK_WITHOUT_WHOAMI = `
const [command] = process.argv.slice(2);
if (command === "--version") {
  console.log("grok 1.0.100 (a43f92cc35ed) [stable]");
} else if (command === "whoami") {
  console.error("error: unexpected argument '--format' found");
  process.exit(2);
} else if (command === "usage") {
  console.error("Error: \`grok usage\` can't show your plan's usage here yet.");
  process.exit(1);
} else {
  process.exit(2);
}
`;

async function withGrokHome<T>(
  authFile: unknown,
  run: (grokHome: string) => Promise<T>,
): Promise<T> {
  const grokHome = await mkdtemp(path.join(tmpdir(), "bb-grok-home-"));
  try {
    if (authFile !== undefined) {
      await writeFile(
        path.join(grokHome, "auth.json"),
        typeof authFile === "string" ? authFile : JSON.stringify(authFile),
      );
    }
    return await run(grokHome);
  } finally {
    await rm(grokHome, { recursive: true, force: true });
  }
}

function stableGrokEnv(
  grokHome: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const { XAI_API_KEY: _apiKey, ...env } = process.env;
  return { ...env, GROK_HOME: grokHome, ...extra };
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

describe("ACP provider maintenance", () => {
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
              checkUpdates: true,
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

  it("reads a stable Grok Build's sign-in from its credential store", async () => {
    const signedIn = {
      "https://auth.x.ai::user-1": {
        key: "secret",
        auth_mode: "oauth",
        email: "grok@example.com",
      },
    };
    await withFakeCli(GROK_WITHOUT_WHOAMI, async (command) => {
      const health = (env: NodeJS.ProcessEnv) =>
        getAcpProviderHealth({
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          env,
        });
      await withGrokHome(signedIn, async (grokHome) => {
        expect(await health(stableGrokEnv(grokHome))).toMatchObject({
          health: {
            status: "ready",
            accountEmail: "grok@example.com",
            installedVersion: "1.0.100",
            statusMessage: null,
          },
        });
      });
      for (const authFile of [undefined, {}]) {
        await withGrokHome(authFile, async (grokHome) => {
          expect(await health(stableGrokEnv(grokHome))).toMatchObject({
            health: { status: "unauthenticated", accountEmail: null },
          });
          expect(
            await health(stableGrokEnv(grokHome, { XAI_API_KEY: "xai-test" })),
          ).toMatchObject({ health: { status: "ready", accountEmail: null } });
        });
      }
      await withGrokHome("not json", async (grokHome) => {
        expect(await health(stableGrokEnv(grokHome))).toMatchObject({
          health: {
            status: "unknown",
            statusMessage: `${path.join(grokHome, "auth.json")} is not valid JSON.`,
          },
        });
      });
    });
  });

  it("reports a stable Grok Build's usage answer and signed-out state", async () => {
    await withFakeCli(GROK_WITHOUT_WHOAMI, async (command) => {
      const usage = (grokHome: string) =>
        getAcpProviderUsage({
          command,
          maintenance: GROK_ACP_MAINTENANCE,
          env: stableGrokEnv(grokHome),
        });
      await withGrokHome(undefined, async (grokHome) => {
        expect(await usage(grokHome)).toEqual({
          supported: true,
          usage: { status: "unauthenticated" },
        });
      });
      await withGrokHome(
        { "https://auth.x.ai::user-1": { email: "grok@example.com" } },
        async (grokHome) => {
          expect(await usage(grokHome)).toEqual({
            supported: true,
            usage: {
              status: "error",
              message:
                "Error: `grok usage` can't show your plan's usage here yet.",
              planLabel: null,
              accountEmail: "grok@example.com",
            },
          });
        },
      );
    });
  });

  it("still reports a whoami failure that is not a usage error", async () => {
    await withFakeCli(
      `console.error("whoami crashed"); process.exit(1);`,
      async (command) => {
        expect(
          await getAcpProviderHealth({
            command,
            maintenance: GROK_ACP_MAINTENANCE,
            env: process.env,
          }),
        ).toMatchObject({
          health: {
            status: "unknown",
            statusMessage:
              "grok whoami printed an unexpected answer: whoami crashed",
          },
        });
      },
    );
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
        expect(
          await getAcpProviderInstallationStatus({
            ...args,
            checkUpdates: true,
          }),
        ).toMatchObject({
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
              checkUpdates: true,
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

  it("skips the Grok Build update check when checkUpdates is false", async () => {
    const markerDir = await mkdtemp(path.join(tmpdir(), "bb-grok-nocheck-"));
    const markerFile = path.join(markerDir, "update-checked");
    try {
      await withFakeCli(
        `
const fs = require("node:fs");
const [command] = process.argv.slice(2);
if (command === "--version") {
  console.log("grok 2.0.5");
} else if (command === "update") {
  fs.writeFileSync(${JSON.stringify(markerFile)}, "called");
  console.log(JSON.stringify({ latestVersion: "2.0.6", updateAvailable: true }));
} else {
  process.exit(2);
}
`,
        async (command) => {
          expect(
            await getAcpProviderInstallationStatus({
              command,
              maintenance: GROK_ACP_MAINTENANCE,
              env: process.env,
              checkUpdates: false,
            }),
          ).toMatchObject({
            installed: true,
            currentVersion: "2.0.5",
            latestVersion: null,
            needsUpdate: false,
            installAction: null,
          });
          await expect(readFile(markerFile, "utf8")).rejects.toThrow();
        },
      );
    } finally {
      await rm(markerDir, { recursive: true, force: true });
    }
  });

  it("offers the installer only through a fresh matching action", async () => {
    const missingDir = await mkdtemp(path.join(tmpdir(), "bb-acp-missing-"));
    try {
      const missingGrok = path.join(missingDir, "grok");
      const missingOpencode = path.join(missingDir, "opencode");
      expect(
        await getAcpProviderInstallationRun({
          maintenance: GROK_ACP_MAINTENANCE,
          command: missingGrok,
          env: process.env,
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
        await getAcpProviderInstallationRun({
          maintenance: GROK_ACP_MAINTENANCE,
          command: missingGrok,
          env: process.env,
          action: "update",
        }),
      ).toEqual({
        available: false,
        message: `${missingGrok} update is not available on this host.`,
      });
      expect(
        await getAcpProviderInstallationRun({
          maintenance: undefined,
          command: missingOpencode,
          env: process.env,
          action: "install",
        }),
      ).toEqual({
        available: false,
        message: `${missingOpencode} install is not available on this host.`,
      });
    } finally {
      await rm(missingDir, { recursive: true, force: true });
    }
  });
});
