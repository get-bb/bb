import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tags: "",
  executablePath: "/test/.local/bin/claude",
  npmBin: null as string | null,
  compatibilityOnly: false,
  commands: [] as string[][],
}));

vi.mock("@get-bb/plugin-sdk/provider-bridge", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@get-bb/plugin-sdk/provider-bridge")
  >()),
  experimental_resolveExecutablePath: async () => state.executablePath,
  experimental_probeNpmGlobalPackage: async () => {
    if (state.compatibilityOnly)
      throw new Error("Update discovery ran during compatibility validation");
    return { npmBin: state.npmBin, npmGlobalPackageVersion: null };
  },
  experimental_commandOutput: async (_command: string, args: string[]) => {
    state.commands.push(args);
    if (state.compatibilityOnly && args[0] !== "--version")
      throw new Error("Update discovery ran during compatibility validation");
    if (args[0] === "view") return state.tags;
    if (args[0] === "--version") return "2.1.274 (Claude Code)";
    throw new Error(`Unexpected command arguments: ${args.join(" ")}`);
  },
}));

import {
  __testing,
  getClaudeProviderInstallationRun,
  getClaudeProviderInstallationStatus,
} from "./provider-maintenance.js";

const tags = { stable: "2.1.270", latest: "2.1.283", next: "2.1.290" };
const releases = { latest: "2.1.285", stable: "2.1.280" };

let configDir: string;
let releaseRequests: string[];

function env(): NodeJS.ProcessEnv {
  return { ...process.env, CLAUDE_CONFIG_DIR: configDir };
}

async function writeSettings(contents: unknown): Promise<void> {
  await fs.writeFile(
    path.join(configDir, "settings.json"),
    JSON.stringify(contents),
  );
}

describe("Claude Code installation status", () => {
  beforeEach(async () => {
    state.tags = JSON.stringify(tags);
    state.executablePath = "/test/.local/bin/claude";
    state.npmBin = null;
    state.compatibilityOnly = false;
    state.commands = [];
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), "claude-config-"));
    releaseRequests = [];
    vi.stubGlobal("fetch", async (url: string) => {
      releaseRequests.push(url);
      const channel = url.split("/").at(-1);
      return channel === "latest" || channel === "stable"
        ? new Response(`${releases[channel]}\n`)
        : new Response("missing", { status: 404 });
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(configDir, { recursive: true, force: true });
  });

  it("checks the local installation without update probes", async () => {
    state.compatibilityOnly = true;
    const status = await getClaudeProviderInstallationStatus(env(), false);
    expect(status).toMatchObject({
      installed: true,
      currentVersion: "2.1.274",
      versionUnsupported: false,
      latestVersion: null,
    });
    expect(state.commands).toEqual([["--version"]]);
    expect(releaseRequests).toEqual([]);
  });

  it("checks native updates without running a Claude subcommand or npm", async () => {
    const status = await getClaudeProviderInstallationStatus(env(), true);
    expect(state.commands).toEqual([["--version"]]);
    expect(releaseRequests).toEqual([
      "https://downloads.claude.ai/claude-code-releases/latest",
    ]);
    expect(status).toMatchObject({
      installSource: "external",
      latestVersion: "2.1.285",
      needsUpdate: true,
      installAction: { kind: "update" },
    });
  });

  it.skipIf(process.platform === "win32")(
    "replaces a standalone binary with the published build",
    async () => {
      state.executablePath = path.join(await fs.realpath(configDir), "claude");
      await fs.writeFile(state.executablePath, Buffer.from("7f454c46", "hex"));
      const checksum = "c".repeat(64);
      const build = { checksum };
      const target = `${process.platform}-${process.arch}`;
      vi.stubGlobal("fetch", async (url: string) =>
        url.endsWith("/manifest.json")
          ? Response.json({
              platforms: { [target]: build, [`${target}-musl`]: build },
            })
          : new Response("2.1.285"),
      );
      const run = await getClaudeProviderInstallationRun(env(), "update");
      expect(run).toMatchObject({
        available: true,
        command: {
          args: expect.arrayContaining([
            checksum,
            "2.1.285",
            "binary",
            state.executablePath,
          ]),
        },
        verification: { kind: "version_at_least", version: "2.1.285" },
      });

      vi.stubGlobal("fetch", async (url: string) =>
        url.endsWith("/manifest.json")
          ? new Response("", { status: 503 })
          : new Response("2.1.285"),
      );
      expect(
        await getClaudeProviderInstallationRun(env(), "update"),
      ).toMatchObject({
        available: false,
        message: expect.stringContaining("published checksum"),
      });
    },
  );

  it("follows the stable channel configured in Claude settings", async () => {
    await writeSettings({ autoUpdatesChannel: "stable" });
    const status = await getClaudeProviderInstallationStatus(env(), true);
    expect(releaseRequests).toEqual([
      "https://downloads.claude.ai/claude-code-releases/stable",
    ]);
    expect(status).toMatchObject({
      latestVersion: "2.1.280",
      needsUpdate: true,
    });
  });

  it("reports no update when the native release server is unreachable", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const status = await getClaudeProviderInstallationStatus(env(), true);
    expect(status).toMatchObject({
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    });
  });

  it.each([
    ["latest", "npm 11", JSON.stringify(tags), "2.1.283", true],
    ["latest", "npm 12", JSON.stringify([tags]), "2.1.283", true],
    ["stable", "npm 11", JSON.stringify(tags), "2.1.270", false],
    ["stable", "npm 12", JSON.stringify([tags]), "2.1.270", false],
    [
      "stable",
      "npm 12 without stable",
      '[{"latest":"2.1.283"}]',
      "2.1.283",
      true,
    ],
  ])(
    "reads the %s channel from %s dist-tags for npm-global installs",
    async (channel, _npm, output, latestVersion, needsUpdate) => {
      await writeSettings({ autoUpdatesChannel: channel });
      state.executablePath = "/usr/local/bin/claude";
      state.npmBin = "/usr/local/bin";
      state.tags = output;

      const status = await getClaudeProviderInstallationStatus(env(), true);

      expect(releaseRequests).toEqual([]);
      expect(status).toMatchObject({
        installSource: "npmGlobal",
        latestVersion,
        needsUpdate,
      });
      expect(status.installAction?.kind ?? null).toBe(
        needsUpdate ? "update" : null,
      );
    },
  );

  it("leaves unrecognized external installations to their installer", async () => {
    state.executablePath = "/opt/homebrew/bin/claude";
    expect(
      await getClaudeProviderInstallationStatus(env(), true),
    ).toMatchObject({
      installSource: "external",
      latestVersion: "2.1.283",
      needsUpdate: true,
      installAction: null,
    });
  });

  it.each([
    ["multiple packages", JSON.stringify([tags, tags])],
    ["empty array", "[]"],
    ["invalid JSON", "{"],
    ["missing latest", '[{"stable":"2.1.274"}]'],
  ])("reports an unknown version for %s", async (_name, output) => {
    state.executablePath = "/opt/homebrew/bin/claude";
    state.tags = output;

    const status = await getClaudeProviderInstallationStatus(env(), true);

    expect(status.latestVersion).toBeNull();
    expect(status.needsUpdate).toBe(false);
    expect(status.installAction).toBeNull();
  });
});

describe("Claude update channel", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "claude-channel-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function settingsFile(name: string, contents: string) {
    const file = path.join(dir, name);
    await fs.writeFile(file, contents);
    return file;
  }

  it("defaults to latest when no settings file names a channel", async () => {
    expect(
      await __testing.readClaudeUpdateChannel([
        path.join(dir, "missing.json"),
        await settingsFile("other.json", '{"model":"opus"}'),
      ]),
    ).toBe("latest");
  });

  it("lets later settings files override earlier ones", async () => {
    expect(
      await __testing.readClaudeUpdateChannel([
        await settingsFile("user.json", '{"autoUpdatesChannel":"latest"}'),
        await settingsFile("managed.json", '{"autoUpdatesChannel":"stable"}'),
        await settingsFile("drop-in.json", '{"permissions":{}}'),
      ]),
    ).toBe("stable");
  });

  it("ignores unreadable files and unknown channel values", async () => {
    expect(
      await __testing.readClaudeUpdateChannel([
        await settingsFile("user.json", '{"autoUpdatesChannel":"stable"}'),
        await settingsFile("broken.json", "{"),
        await settingsFile("odd.json", '{"autoUpdatesChannel":"beta"}'),
      ]),
    ).toBe("stable");
  });
});
