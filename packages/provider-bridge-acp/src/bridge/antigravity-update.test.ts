import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  providerHealthResultSchema,
  providerInstallationStatusSchema,
} from "@bb/provider-bridge-protocol";
import { captureBridgeJsonRpcOutput } from "@bb/provider-bridge-protocol/testing";
import { ANTIGRAVITY_ACP_DIALECT } from "../dialect.js";
import {
  getAcpProviderHealth,
  getAcpProviderInstallationRun,
  getAcpProviderInstallationStatus,
} from "./provider-maintenance.js";

const ANTIGRAVITY_MAINTENANCE = ANTIGRAVITY_ACP_DIALECT.maintenance;

function shellScript(scriptPath: string): string {
  return `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${scriptPath.replaceAll("'", "'\\''")}' "$@"\n`;
}

async function writeNodeExecutable(
  targetPath: string,
  body: string,
): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const scriptPath = `${targetPath}.cjs`;
  await writeFile(scriptPath, body);
  await writeFile(targetPath, shellScript(scriptPath), { mode: 0o755 });
}

async function writeFakeAgy(targetPath: string): Promise<void> {
  await writeNodeExecutable(
    targetPath,
    `
const [command] = process.argv.slice(2);
if (command === "--version") {
  console.log("agy " + (process.env.BB_TEST_AGY_VERSION ?? "1.5.15"));
} else {
  process.exit(2);
}
`,
  );
}

async function writeFakeBrew(
  targetPath: string,
  logPath: string,
): Promise<void> {
  await writeNodeExecutable(
    targetPath,
    `
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
  args: process.argv.slice(2),
  noAutoUpdate: process.env.HOMEBREW_NO_AUTO_UPDATE,
  noAnalytics: process.env.HOMEBREW_NO_ANALYTICS,
}) + "\\n");
if (process.env.BB_TEST_BREW_STDOUT !== undefined) {
  process.stdout.write(process.env.BB_TEST_BREW_STDOUT);
}
if (process.env.BB_TEST_BREW_STDERR !== undefined) {
  process.stderr.write(process.env.BB_TEST_BREW_STDERR);
}
process.exit(Number(process.env.BB_TEST_BREW_EXIT_CODE ?? "0"));
`,
  );
}

async function createHomebrewFixture(root: string): Promise<{
  agyBin: string;
  brewPath: string;
  brewLogPath: string;
}> {
  const prefix = path.join(root, "homebrew");
  const caskBinary = path.join(
    prefix,
    "Caskroom",
    "antigravity-cli",
    "1.5.15,123",
    "agy",
  );
  await writeFakeAgy(caskBinary);

  const agyBin = path.join(prefix, "bin", "agy");
  await mkdir(path.dirname(agyBin), { recursive: true });
  await symlink(caskBinary, agyBin);

  const brewPath = path.join(prefix, "bin", "brew");
  const brewLogPath = path.join(root, "brew.log");
  await writeFakeBrew(brewPath, brewLogPath);

  return {
    agyBin,
    brewPath: await realpath(brewPath),
    brewLogPath,
  };
}

async function createNativeFixture(root: string): Promise<{
  home: string;
  agyPath: string;
}> {
  const home = path.join(root, "home");
  const agyPath = path.join(home, ".local", "bin", "agy");
  await writeFakeAgy(agyPath);
  return { home, agyPath };
}

function nativePlatformSuffix(): string {
  if (process.platform === "darwin" && process.arch === "arm64") {
    return "darwin_arm64";
  }
  if (process.platform === "darwin" && process.arch === "x64") {
    return "darwin_amd64";
  }
  if (process.platform === "linux" && process.arch === "arm64") {
    return "linux_arm64";
  }
  if (process.platform === "linux" && process.arch === "x64") {
    return "linux_amd64";
  }
  if (process.platform === "win32" && process.arch === "arm64") {
    return "windows_arm64";
  }
  if (process.platform === "win32" && process.arch === "x64") {
    return "windows_amd64";
  }
  throw new Error(
    `Unsupported test platform ${process.platform}/${process.arch}`,
  );
}

const tempRoots: string[] = [];

async function makeTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "bb-antigravity-update-"));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true });
    }
  }
});

describe.runIf(process.platform !== "win32")("Antigravity CLI updates", () => {
  it.each(["0", "1"])(
    "plans a Homebrew cask upgrade when brew outdated exits %s and clears after upgrade",
    async (exitCode) => {
      const root = await makeTempRoot();
      const { agyBin, brewPath, brewLogPath } =
        await createHomebrewFixture(root);
      const outdatedEnv: NodeJS.ProcessEnv = {
        ...process.env,
        BB_TEST_AGY_VERSION: "1.5.15",
        BB_TEST_BREW_EXIT_CODE: exitCode,
        BB_TEST_BREW_STDOUT: JSON.stringify({
          formulae: [],
          casks: [
            {
              name: "antigravity-cli",
              installed_versions: ["1.5.15,123"],
              current_version: "1.5.22,456",
            },
          ],
        }),
      };

      const status = await getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyBin,
        env: outdatedEnv,
        checkUpdates: true,
      });
      expect(status).toMatchObject({
        installed: true,
        currentVersion: "1.5.15",
        latestVersion: "1.5.22",
        needsUpdate: true,
        installAction: {
          kind: "update",
          label: "Update",
          command: "brew upgrade --cask antigravity-cli",
        },
      });

      const run = await getAcpProviderInstallationRun({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyBin,
        env: outdatedEnv,
        action: "update",
      });
      expect(run).toEqual({
        available: true,
        command: {
          command: brewPath,
          args: ["upgrade", "--cask", "antigravity-cli"],
          displayCommand: "brew upgrade --cask antigravity-cli",
        },
        verification: {
          kind: "version_changed",
          previousVersion: "1.5.15",
        },
      });

      const logLines = (await readFile(brewLogPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(logLines[0]).toEqual({
        args: ["outdated", "--cask", "--json=v2", "antigravity-cli"],
        noAutoUpdate: "1",
        noAnalytics: "1",
      });

      const upgradedEnv: NodeJS.ProcessEnv = {
        ...process.env,
        BB_TEST_AGY_VERSION: "1.5.22",
        BB_TEST_BREW_EXIT_CODE: "0",
        BB_TEST_BREW_STDOUT: JSON.stringify({ formulae: [], casks: [] }),
      };
      expect(
        await getAcpProviderInstallationRun({
          maintenance: ANTIGRAVITY_MAINTENANCE,
          command: agyBin,
          env: upgradedEnv,
          action: "update",
        }),
      ).toMatchObject({ available: false });
    },
  );

  it("handles Homebrew current, build-only bump, pinned, and error cases", async () => {
    const root = await makeTempRoot();
    const { agyBin } = await createHomebrewFixture(root);

    const statusFor = (env: NodeJS.ProcessEnv) =>
      getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyBin,
        env: {
          ...process.env,
          BB_TEST_AGY_VERSION: "1.5.15",
          ...env,
        },
        checkUpdates: true,
      });

    expect(
      await statusFor({
        BB_TEST_BREW_EXIT_CODE: "0",
        BB_TEST_BREW_STDOUT: JSON.stringify({ casks: [] }),
      }),
    ).toMatchObject({
      currentVersion: "1.5.15",
      latestVersion: "1.5.15",
      needsUpdate: false,
      installAction: null,
    });

    expect(
      await statusFor({
        BB_TEST_BREW_EXIT_CODE: "1",
        BB_TEST_BREW_STDOUT: JSON.stringify({
          casks: [
            {
              name: "antigravity-cli",
              current_version: "1.5.15,456",
            },
          ],
        }),
      }),
    ).toMatchObject({
      currentVersion: "1.5.15",
      latestVersion: "1.5.15",
      needsUpdate: false,
      installAction: null,
    });

    expect(
      await statusFor({
        BB_TEST_BREW_EXIT_CODE: "1",
        BB_TEST_BREW_STDOUT: JSON.stringify({
          casks: [
            {
              name: "antigravity-cli",
              current_version: "1.5.22,789",
              pinned: true,
            },
          ],
        }),
      }),
    ).toMatchObject({
      currentVersion: "1.5.15",
      latestVersion: "1.5.22",
      needsUpdate: false,
      installAction: null,
    });

    for (const badCase of [
      {
        BB_TEST_BREW_EXIT_CODE: "2",
        BB_TEST_BREW_STDERR: "brew error",
        BB_TEST_BREW_STDOUT: "",
      },
      {
        BB_TEST_BREW_EXIT_CODE: "1",
        BB_TEST_BREW_STDOUT: JSON.stringify({ casks: [] }),
      },
      {
        BB_TEST_BREW_EXIT_CODE: "0",
        BB_TEST_BREW_STDOUT: "not-json",
      },
    ]) {
      expect(await statusFor(badCase)).toMatchObject({
        currentVersion: "1.5.15",
        latestVersion: null,
        needsUpdate: false,
        installAction: null,
      });
    }
  });

  it("plans agy update for native installs, handles current/errors, and honors checkUpdates: false", async () => {
    const root = await makeTempRoot();
    const { home, agyPath } = await createNativeFixture(root);
    const nativeEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      BB_TEST_AGY_VERSION: "1.5.15",
    };

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ version: "1.5.22" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const status = await getAcpProviderInstallationStatus({
      maintenance: ANTIGRAVITY_MAINTENANCE,
      command: agyPath,
      env: nativeEnv,
      checkUpdates: true,
    });
    expect(status).toMatchObject({
      installed: true,
      currentVersion: "1.5.15",
      latestVersion: "1.5.22",
      needsUpdate: true,
      installAction: {
        kind: "update",
        label: "Update",
        command: "agy update",
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${nativePlatformSuffix()}.json`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const run = await getAcpProviderInstallationRun({
      maintenance: ANTIGRAVITY_MAINTENANCE,
      command: agyPath,
      env: nativeEnv,
      action: "update",
    });
    expect(run).toEqual({
      available: true,
      command: {
        command: agyPath,
        args: ["update"],
        displayCommand: "agy update",
      },
      verification: {
        kind: "version_changed",
        previousVersion: "1.5.15",
      },
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "1.5.15" }), { status: 200 }),
    );
    expect(
      await getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyPath,
        env: nativeEnv,
        checkUpdates: true,
      }),
    ).toMatchObject({
      currentVersion: "1.5.15",
      latestVersion: "1.5.15",
      needsUpdate: false,
      installAction: null,
    });

    for (const failingFetch of [
      () => Promise.reject(new Error("offline")),
      () => Promise.resolve(new Response("server error", { status: 503 })),
      () => Promise.resolve(new Response("{not-json", { status: 200 })),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ version: "not-a-semver" }), {
            status: 200,
          }),
        ),
    ]) {
      fetchMock.mockImplementationOnce(failingFetch);
      expect(
        await getAcpProviderInstallationStatus({
          maintenance: ANTIGRAVITY_MAINTENANCE,
          command: agyPath,
          env: nativeEnv,
          checkUpdates: true,
        }),
      ).toMatchObject({
        currentVersion: "1.5.15",
        latestVersion: null,
        needsUpdate: false,
        installAction: null,
      });
    }

    fetchMock.mockClear();
    expect(
      await getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyPath,
        env: nativeEnv,
        checkUpdates: false,
      }),
    ).toMatchObject({
      installed: true,
      currentVersion: "1.5.15",
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const { agyBin, brewLogPath } = await createHomebrewFixture(root);
    expect(
      await getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyBin,
        env: nativeEnv,
        checkUpdates: false,
      }),
    ).toMatchObject({
      installed: true,
      currentVersion: "1.5.15",
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    });
    await expect(readFile(brewLogPath, "utf8")).rejects.toThrow();
  });

  it("leaves unrecognized install locations manual without probing brew or fetch", async () => {
    const root = await makeTempRoot();
    const customPath = path.join(root, "custom", "bin", "agy");
    await writeFakeAgy(customPath);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: path.join(root, "empty-home"),
      BB_TEST_AGY_VERSION: "1.5.15",
    };

    expect(
      await getAcpProviderInstallationStatus({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: customPath,
        env,
        checkUpdates: true,
      }),
    ).toMatchObject({
      installed: true,
      currentVersion: "1.5.15",
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    });
    expect(
      await getAcpProviderInstallationRun({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: customPath,
        env,
        action: "update",
      }),
    ).toMatchObject({ available: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports Antigravity health and honors checkUpdates through the bridge JSON-RPC handler", async () => {
    const root = await makeTempRoot();
    const { home, agyPath } = await createNativeFixture(root);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      BB_TEST_AGY_VERSION: "1.5.15",
    };
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ version: "1.5.22" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect(
      await getAcpProviderHealth({
        maintenance: ANTIGRAVITY_MAINTENANCE,
        command: agyPath,
        env,
      }),
    ).toMatchObject({
      supported: true,
      health: {
        status: "ready",
        installedVersion: "1.5.15",
        loginCommand: null,
        canInstall: false,
        canUpdate: true,
      },
    });

    const { handleLine } = await import("./bridge.js");
    const output = captureBridgeJsonRpcOutput();
    const providerOptions = {
      acpDialect: "antigravity",
      acpLaunchSpec: {
        displayName: "Antigravity",
        command: agyPath,
        args: ["acp"],
        env: { HOME: home, BB_TEST_AGY_VERSION: "1.5.15" },
      },
    };
    try {
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "agy-health",
          method: "provider/health",
          params: {
            providerId: "acp-antigravity",
            envVars: {},
            providerOptions,
          },
        }),
      );
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "agy-status-no-check",
          method: "provider/installation/status",
          params: {
            providerId: "acp-antigravity",
            checkUpdates: false,
            envVars: {},
            providerOptions,
          },
        }),
      );
      await vi.waitFor(() => {
        expect(
          output.messages.some((message) => message.id === "agy-health"),
        ).toBe(true);
        expect(
          output.messages.some(
            (message) => message.id === "agy-status-no-check",
          ),
        ).toBe(true);
      });

      expect(
        providerHealthResultSchema.parse(
          output.messages.find((message) => message.id === "agy-health")
            ?.result,
        ),
      ).toMatchObject({
        supported: true,
        health: {
          status: "ready",
          installedVersion: "1.5.15",
          loginCommand: null,
          canInstall: false,
          canUpdate: true,
        },
      });
      expect(
        providerInstallationStatusSchema.parse(
          output.messages.find(
            (message) => message.id === "agy-status-no-check",
          )?.result,
        ),
      ).toMatchObject({
        installed: true,
        currentVersion: "1.5.15",
        latestVersion: null,
        needsUpdate: false,
        installAction: null,
      });
      expect(fetchMock).not.toHaveBeenCalled();

      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "agy-status-check",
          method: "provider/installation/status",
          params: {
            providerId: "acp-antigravity",
            checkUpdates: true,
            envVars: {},
            providerOptions,
          },
        }),
      );
      await vi.waitFor(() =>
        expect(
          output.messages.some((message) => message.id === "agy-status-check"),
        ).toBe(true),
      );

      expect(
        providerInstallationStatusSchema.parse(
          output.messages.find((message) => message.id === "agy-status-check")
            ?.result,
        ),
      ).toMatchObject({
        installed: true,
        currentVersion: "1.5.15",
        latestVersion: "1.5.22",
        needsUpdate: true,
        installAction: {
          kind: "update",
          label: "Update",
          command: "agy update",
        },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      output.restore();
    }
  });
});
