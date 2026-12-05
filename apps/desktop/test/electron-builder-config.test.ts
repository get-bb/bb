import { spawn } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  cp,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  createDesktopReleaseInfo,
  DESKTOP_AUTO_UPDATE_FEED_CONFIG,
} from "../src/desktop-update-provider.js";

const desktopPackageRoot = process.cwd();
const require = createRequire(resolve(desktopPackageRoot, "package.json"));
const nativeModulesScript: {
  parseStandaloneArguments(argv: string[]): {
    appOutDir: string | undefined;
    options: {
      arch: string;
      electronVersion?: string;
      platform: string;
    };
  };
  resolveBetterSqlite3PrebuildArguments(options: {
    arch: string;
    electronVersion: string;
    platform: string;
  }): string[];
} = require("./scripts/prepare-native-modules.cjs");

const macConfigSchema = z
  .object({
    entitlements: z.string().min(1),
    entitlementsInherit: z.string().min(1),
    gatekeeperAssess: z.literal(false),
    hardenedRuntime: z.literal(true),
    icon: z.string().min(1),
    identity: z.string().nullable().optional(),
    notarize: z.boolean(),
    target: z.tuple([
      z
        .object({
          arch: z.tuple([z.literal("arm64")]),
          target: z.literal("dmg"),
        })
        .passthrough(),
      z
        .object({
          arch: z.tuple([z.literal("arm64")]),
          target: z.literal("zip"),
        })
        .passthrough(),
    ]),
  })
  .passthrough();

const linuxConfigSchema = z
  .object({
    category: z.literal("Development"),
    executableName: z.enum(["bb", "bb-nightly"]),
    icon: z.string().min(1),
    target: z.tuple([
      z
        .object({
          arch: z.tuple([z.literal("x64")]),
          target: z.literal("AppImage"),
        })
        .passthrough(),
    ]),
  })
  .passthrough();

const electronBuilderFileSetSchema = z
  .object({
    filter: z.array(z.string().min(1)),
    from: z.string().min(1),
    to: z.string().min(1),
  })
  .passthrough();

const electronBuilderFilePatternSchema = z.union([
  z.string().min(1),
  electronBuilderFileSetSchema,
]);

const electronBuilderConfigSchema = z
  .object({
    afterPack: z.string().min(1),
    asarUnpack: z.array(z.string().min(1)),
    dmg: z
      .object({
        sign: z.boolean(),
      })
      .passthrough(),
    files: z.array(electronBuilderFilePatternSchema),
    linux: linuxConfigSchema,
    mac: macConfigSchema,
    npmRebuild: z.literal(false),
    appId: z.string().min(1),
    artifactName: z.string().min(1),
    productName: z.string().min(1),
    publish: z.tuple([
      z
        .object({
          channel: z.enum(["latest", "nightly"]),
          provider: z.literal("generic"),
          url: z.string().min(1),
        })
        .passthrough(),
    ]),
    toolsets: z.object({
      appimage: z.literal("1.0.3"),
    }),
  })
  .passthrough();

const desktopPackageJsonSchema = z
  .object({
    main: z.literal("dist/main.js"),
    optionalDependencies: z.record(z.string(), z.string()).optional(),
    type: z.never().optional(),
  })
  .passthrough();

const workspacePackageJsonSchema = z
  .object({
    pnpm: z.object({
      supportedArchitectures: z.object({
        cpu: z.array(z.string().min(1)),
        os: z.array(z.string().min(1)),
      }),
    }),
  })
  .passthrough();

const signingEnvironmentKeys = [
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_ID",
  "APPLE_TEAM_ID",
  "CSC_IDENTITY_AUTO_DISCOVERY",
  "CSC_KEY_PASSWORD",
  "CSC_LINK",
  "CSC_NAME",
];
const audioInputEntitlementPattern =
  /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>/u;

type ElectronBuilderConfig = z.infer<typeof electronBuilderConfigSchema>;
type EnvironmentOverrides = Record<string, string | undefined>;
type ScriptRunResult = {
  exitCode: number | null;
  stderr: string;
  stdout: string;
};
type ReadResolvedConfigResult = {
  config: ElectronBuilderConfig;
};
type CreateScriptEnvironment = (
  overrides: EnvironmentOverrides,
) => NodeJS.ProcessEnv;
type RunConfigScript = (
  overrides: EnvironmentOverrides,
) => Promise<ScriptRunResult>;
type ReadResolvedConfig = (
  overrides: EnvironmentOverrides,
) => Promise<ReadResolvedConfigResult>;
type RunNativePrepScript = (
  appOutDir: string,
  args?: string[],
) => Promise<ScriptRunResult>;

const createScriptEnvironment: CreateScriptEnvironment = (overrides) => {
  const env = { ...process.env };

  for (const key of signingEnvironmentKeys) {
    delete env[key];
  }

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  return env;
};

const runConfigScript: RunConfigScript = async (overrides) => {
  const child = spawn(
    process.execPath,
    ["scripts/run-electron-builder.mjs", "--print-config"],
    {
      cwd: desktopPackageRoot,
      env: createScriptEnvironment(overrides),
    },
  );
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  child.stdout.on("data", (chunk) => {
    stdoutChunks.push(String(chunk));
  });
  child.stderr.on("data", (chunk) => {
    stderrChunks.push(String(chunk));
  });

  const exitCode = await new Promise<number | null>((resolveExitCode) => {
    child.on("close", resolveExitCode);
  });

  return {
    exitCode,
    stderr: stderrChunks.join(""),
    stdout: stdoutChunks.join(""),
  };
};

const runNativePrepScript: RunNativePrepScript = async (
  appOutDir,
  args = [],
) => {
  const child = spawn(
    process.execPath,
    ["scripts/prepare-native-modules.cjs", appOutDir, ...args],
    {
      cwd: desktopPackageRoot,
    },
  );
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  child.stdout.on("data", (chunk) => {
    stdoutChunks.push(String(chunk));
  });
  child.stderr.on("data", (chunk) => {
    stderrChunks.push(String(chunk));
  });

  const exitCode = await new Promise<number | null>((resolveExitCode) => {
    child.on("close", resolveExitCode);
  });

  return {
    exitCode,
    stderr: stderrChunks.join(""),
    stdout: stdoutChunks.join(""),
  };
};

async function readStaticConfig(): Promise<ElectronBuilderConfig> {
  const configText = await readFile(
    resolve(desktopPackageRoot, "electron-builder.config.json"),
    "utf8",
  );
  return electronBuilderConfigSchema.parse(JSON.parse(configText));
}

const readResolvedConfig: ReadResolvedConfig = async (overrides) => {
  const result = await runConfigScript(overrides);

  expect(result.exitCode).toBe(0);
  return {
    config: electronBuilderConfigSchema.parse(JSON.parse(result.stdout)),
  };
};

describe("electron-builder signing config", () => {
  it("keeps package metadata compatible with electron universal's CJS entry asar", async () => {
    const packageJsonText = await readFile(
      resolve(desktopPackageRoot, "package.json"),
      "utf8",
    );
    const packageJson = desktopPackageJsonSchema.parse(
      JSON.parse(packageJsonText),
    );

    expect(packageJson.main).toBe("dist/main.js");
    expect(packageJson).not.toHaveProperty("type");
  });

  it("ships no plugin build toolchain binaries", async () => {
    const packageJsonText = await readFile(
      resolve(desktopPackageRoot, "package.json"),
      "utf8",
    );
    const packageJson = desktopPackageJsonSchema.parse(
      JSON.parse(packageJsonText),
    );

    expect(Object.keys(packageJson.optionalDependencies ?? {})).not.toEqual(
      expect.arrayContaining(["@esbuild/darwin-arm64", "@esbuild/darwin-x64"]),
    );
  });

  it("unpacks the ESM bb-app bridge with an explicit module extension", async () => {
    const config = await readStaticConfig();

    expect(config.asarUnpack).toContain("dist/bb-app-bridge.mjs");
    expect(config.asarUnpack).not.toContain("dist/bb-app-bridge.js");
  });

  it("runs a native module preparation hook after packaging", async () => {
    const config = await readStaticConfig();
    const hookPath = "scripts/prepare-native-modules.cjs";

    expect(config.afterPack).toBe(hookPath);
    await expect(
      access(resolve(desktopPackageRoot, hookPath)),
    ).resolves.toBeUndefined();
  });

  it("passes the standalone platform through to better-sqlite3 prebuild-install", () => {
    const { options } = nativeModulesScript.parseStandaloneArguments([
      "/tmp/linux-unpacked",
      "--electron-version=44.9.3",
      "--arch=x64",
      "--platform=linux",
    ]);
    const electronVersion = options.electronVersion;
    if (electronVersion === undefined) {
      throw new Error("Expected the standalone Electron version argument");
    }

    expect(
      nativeModulesScript.resolveBetterSqlite3PrebuildArguments({
        arch: options.arch,
        electronVersion,
        platform: options.platform,
      }),
    ).toEqual([
      "--runtime=electron",
      "--target=44.9.3",
      "--arch=x64",
      "--platform=linux",
    ]);
  });

  it("preserves the macOS better-sqlite3 prebuild-install arguments", () => {
    expect(
      nativeModulesScript.resolveBetterSqlite3PrebuildArguments({
        arch: "arm64",
        electronVersion: "44.9.3",
        platform: "darwin",
      }),
    ).toEqual([
      "--runtime=electron",
      "--target=44.9.3",
      "--arch=arm64",
      "--platform=darwin",
    ]);
  });

  it("installs native plugin build packages for arm64 and x64", async () => {
    const packageJsonText = await readFile(
      resolve(desktopPackageRoot, "..", "..", "package.json"),
      "utf8",
    );
    const packageJson = workspacePackageJsonSchema.parse(
      JSON.parse(packageJsonText),
    );

    expect(packageJson.pnpm.supportedArchitectures).toEqual({
      cpu: ["arm64", "x64"],
      os: ["current"],
    });
  });

  it("disables in-place native rebuilds so the shared pnpm store is not mutated", async () => {
    const config = await readStaticConfig();

    expect(config.npmRebuild).toBe(false);
  });

  it("excludes source maps from packaged app files", async () => {
    const config = await readStaticConfig();

    expect(config.files).toContain("!**/*.map");
  });

  it("copies the app scaffold template as a dedicated file set", async () => {
    const config = await readStaticConfig();

    expect(config.files).toContainEqual({
      filter: ["**/*"],
      from: "node_modules/bb-app/server/dist/app-scaffold-template",
      to: "node_modules/bb-app/server/dist/app-scaffold-template",
    });
  });

  it("patches packaged node-pty helper path handling", async () => {
    const appOutDir = await mkdtemp(
      resolve(tmpdir(), "bb-desktop-native-modules-"),
    );
    const nodePtyPackageDir = resolve(
      appOutDir,
      "bb.app",
      "Contents",
      "Resources",
      "app.asar.unpacked",
      "node_modules",
      "node-pty",
    );
    const rebuiltNativeDir = resolve(nodePtyPackageDir, "build", "Release");
    const unixTerminalPath = resolve(
      nodePtyPackageDir,
      "lib",
      "unixTerminal.js",
    );
    const helperPath = resolve(
      nodePtyPackageDir,
      "prebuilds",
      "darwin-arm64",
      "spawn-helper",
    );
    const rebuiltHelperPath = resolve(rebuiltNativeDir, "spawn-helper");

    try {
      await mkdir(rebuiltNativeDir, { recursive: true });
      await writeFile(resolve(rebuiltNativeDir, "pty.node"), "rebuilt");
      await writeFile(rebuiltHelperPath, "rebuilt-helper");
      await chmod(rebuiltHelperPath, 0o644);
      await mkdir(dirname(unixTerminalPath), { recursive: true });
      await writeFile(
        unixTerminalPath,
        "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
      );
      await mkdir(dirname(helperPath), { recursive: true });
      await writeFile(helperPath, "helper");
      await chmod(helperPath, 0o644);
      const result = await runNativePrepScript(appOutDir);

      expect(result.exitCode).toBe(0);
      await expect(
        access(resolve(rebuiltNativeDir, "pty.node")),
      ).resolves.toBeUndefined();
      await expect(readFile(unixTerminalPath, "utf8")).resolves.toContain(
        "helperPath.replace(/app\\.asar(?!\\.unpacked)/g, 'app.asar.unpacked')",
      );
      if (process.platform !== "win32") {
        expect((await stat(helperPath)).mode & 0o777).toBe(0o755);
        expect((await stat(rebuiltHelperPath)).mode & 0o777).toBe(0o755);
      }
    } finally {
      await rm(appOutDir, { force: true, recursive: true });
    }
  });

  it("validates bundled N-API SQLite without using the legacy prebuild installer", async () => {
    const appOutDir = await mkdtemp(resolve(tmpdir(), "bb-desktop-napi-"));
    const nodeModules = resolve(appOutDir, "node_modules");
    const requireFromRuntime = createRequire(
      resolve(desktopPackageRoot, "../../packages/bb-app/package.json"),
    );
    try {
      const ptyLib = resolve(nodeModules, "node-pty/lib");
      await mkdir(ptyLib, { recursive: true });
      await writeFile(
        resolve(ptyLib, "unixTerminal.js"),
        "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
      );
      await cp(
        dirname(requireFromRuntime.resolve("better-sqlite3/package.json")),
        resolve(nodeModules, "better-sqlite3"),
        { recursive: true },
      );
      await mkdir(resolve(nodeModules, "@parcel/watcher"), { recursive: true });
      const result = await runNativePrepScript(appOutDir, [
        "--electron-version=44.10.2",
      ]);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      const binaryPath = resolve(
        nodeModules,
        "better-sqlite3/prebuilds",
        `${process.platform}-${process.arch}.node`,
      );
      await writeFile(binaryPath, "invalid native binary");
      const invalidResult = await runNativePrepScript(appOutDir, [
        "--electron-version=44.10.2",
      ]);
      expect(invalidResult.exitCode).not.toBe(0);
      expect(invalidResult.stderr).toContain(binaryPath);
      expect(invalidResult.stderr).not.toContain("prebuild-install");
    } finally {
      await rm(appOutDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("reuses the packaged appBinary in afterPack without loading npm electron", async () => {
    const appOutDir = await mkdtemp(
      resolve(tmpdir(), "bb-desktop-afterpack-binary-"),
    );
    const nodeModules = resolve(appOutDir, "node_modules");
    const productName = "bb";
    const appBinary =
      process.platform === "darwin"
        ? resolve(
            appOutDir,
            `${productName}.app`,
            "Contents",
            "MacOS",
            productName,
          )
        : resolve(
            appOutDir,
            process.platform === "win32" ? `${productName}.exe` : productName,
          );
    const missingElectronDist = resolve(appOutDir, "missing-npm-electron-dist");
    const sqliteMarkerPath = resolve(
      nodeModules,
      "better-sqlite3",
      "verified-by.txt",
    );
    const watcherPlatformDir =
      process.platform === "linux"
        ? undefined
        : resolve(
            nodeModules,
            "@parcel",
            `watcher-${process.platform}-${process.arch}`,
          );
    const watcherMarkerPath =
      watcherPlatformDir === undefined
        ? undefined
        : resolve(watcherPlatformDir, "verified-by.txt");

    try {
      await mkdir(dirname(appBinary), { recursive: true });
      try {
        await link(process.execPath, appBinary);
      } catch {
        await copyFile(process.execPath, appBinary);
      }
      const ptyLib = resolve(nodeModules, "node-pty", "lib");
      await mkdir(ptyLib, { recursive: true });
      await writeFile(
        resolve(ptyLib, "unixTerminal.js"),
        "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
      );
      const sqliteDir = resolve(nodeModules, "better-sqlite3");
      await mkdir(sqliteDir, { recursive: true });
      await writeFile(
        resolve(sqliteDir, "package.json"),
        JSON.stringify({ name: "better-sqlite3", main: "index.js" }),
      );
      await writeFile(
        resolve(sqliteDir, "index.js"),
        [
          'const fs = require("node:fs");',
          'const path = require("node:path");',
          'if (process.env.ELECTRON_RUN_AS_NODE !== "1") throw new Error("Expected ELECTRON_RUN_AS_NODE=1");',
          'fs.writeFileSync(path.join(__dirname, "verified-by.txt"), process.argv[0]);',
          "module.exports = class Database {",
          "  prepare() { return { get: () => ({ value: 1 }) }; }",
          "  close() {}",
          "};",
        ].join("\n"),
      );
      await mkdir(resolve(nodeModules, "@parcel", "watcher"), {
        recursive: true,
      });
      if (watcherPlatformDir !== undefined) {
        await mkdir(watcherPlatformDir, { recursive: true });
        await writeFile(
          resolve(watcherPlatformDir, "index.js"),
          [
            'const fs = require("node:fs");',
            'const path = require("node:path");',
            'if (process.env.ELECTRON_RUN_AS_NODE !== "1") throw new Error("Expected ELECTRON_RUN_AS_NODE=1");',
            'fs.writeFileSync(path.join(__dirname, "verified-by.txt"), process.argv[0]);',
            "module.exports = {};",
          ].join("\n"),
        );
      }

      const runnerScript = [
        'const afterPack = require("./scripts/prepare-native-modules.cjs");',
        "afterPack({",
        `  appOutDir: ${JSON.stringify(appOutDir)},`,
        "  electronPlatformName: process.platform,",
        `  packager: { appInfo: { productFilename: ${JSON.stringify(productName)} }, executableName: ${JSON.stringify(productName)} },`,
        "}).catch((error) => {",
        "  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\\n`);",
        "  process.exitCode = 1;",
        "});",
      ].join("\n");

      const child = spawn(process.execPath, ["-e", runnerScript], {
        cwd: desktopPackageRoot,
        env: {
          ...process.env,
          ELECTRON_OVERRIDE_DIST_PATH: missingElectronDist,
        },
      });
      const stderrChunks: string[] = [];
      child.stderr.on("data", (chunk) => {
        stderrChunks.push(String(chunk));
      });
      await new Promise<number | null>((resolveExitCode) => {
        child.on("close", resolveExitCode);
      });
      const stderr = stderrChunks.join("");

      expect(stderr).not.toContain(missingElectronDist);
      expect(await realpath(await readFile(sqliteMarkerPath, "utf8"))).toBe(
        await realpath(appBinary),
      );
      if (watcherMarkerPath !== undefined) {
        expect(await realpath(await readFile(watcherMarkerPath, "utf8"))).toBe(
          await realpath(appBinary),
        );
      }
    } finally {
      await rm(appOutDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("points mac signing entitlements at checked-in plist files", async () => {
    const config = await readStaticConfig();

    expect(config.mac.entitlements).toBe("build/entitlements.mac.plist");
    expect(config.mac.entitlementsInherit).toBe(
      "build/entitlements.mac.inherit.plist",
    );

    await expect(
      access(resolve(desktopPackageRoot, config.mac.entitlements)),
    ).resolves.toBeUndefined();
    await expect(
      access(resolve(desktopPackageRoot, config.mac.entitlementsInherit)),
    ).resolves.toBeUndefined();
  });

  it("packages macOS artifacts for arm64 only", async () => {
    const config = await readStaticConfig();

    expect(config.mac.target).toEqual([
      { arch: ["arm64"], target: "dmg" },
      { arch: ["arm64"], target: "zip" },
    ]);
  });

  it("packages a Linux AppImage for x64", async () => {
    const config = await readStaticConfig();

    expect(config.linux).toMatchObject({
      category: "Development",
      executableName: "bb",
      target: [{ arch: ["x64"], target: "AppImage" }],
    });
    expect(config.toolsets.appimage).toBe("1.0.3");
    await expect(
      access(resolve(desktopPackageRoot, config.linux.icon)),
    ).resolves.toBeUndefined();
  });

  it("grants audio input to the signed app and helper processes", async () => {
    const config = await readStaticConfig();
    const entitlementPaths = [
      config.mac.entitlements,
      config.mac.entitlementsInherit,
    ];

    for (const entitlementPath of entitlementPaths) {
      const entitlements = await readFile(
        resolve(desktopPackageRoot, entitlementPath),
        "utf8",
      );

      expect(entitlements).toMatch(audioInputEntitlementPattern);
    }
  });

  it("permits computer-use cleanup Apple Events from the signed app", async () => {
    const config = await readStaticConfig();
    const entitlements = await readFile(
      resolve(desktopPackageRoot, config.mac.entitlements),
      "utf8",
    );

    expect(entitlements).toMatch(
      /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\s*\/>/u,
    );
  });

  it("includes the usage description required for macOS Automation permission", async () => {
    const config = await readStaticConfig();

    z.object({ NSAppleEventsUsageDescription: z.string().trim().min(1) }).parse(
      config.mac.extendInfo,
    );
  });

  it("keeps the updater provider pointed at desktop-latest release assets", async () => {
    const config = await readStaticConfig();

    expect(config.publish[0]).toMatchObject(DESKTOP_AUTO_UPDATE_FEED_CONFIG);
    expect(DESKTOP_AUTO_UPDATE_FEED_CONFIG.url).toBe(
      "https://github.com/get-bb/bb/releases/download/desktop-latest/",
    );
  });

  it("creates a separate nightly app identity and update feed", async () => {
    const { config } = await readResolvedConfig({
      BB_DESKTOP_RELEASE_CHANNEL: "nightly",
    });
    const nightlyRelease = createDesktopReleaseInfo("nightly");

    expect(config.appId).toBe("dev.bb.desktop.nightly");
    expect(config.productName).toBe("bb Nightly");
    expect(config.artifactName).toBe("bb-nightly-${version}-${arch}.${ext}");
    expect(config.linux.icon).toBe("assets/icon-nightly.png");
    expect(config.linux.executableName).toBe("bb-nightly");
    expect(config.mac.icon).toBe("assets/icon-nightly.icns");
    await expect(
      access(resolve(desktopPackageRoot, config.mac.icon)),
    ).resolves.toBeUndefined();
    await expect(
      access(resolve(desktopPackageRoot, "assets/icon-nightly.png")),
    ).resolves.toBeUndefined();
    expect(config.publish[0]).toEqual({
      channel: "nightly",
      provider: "generic",
      url: nightlyRelease.updateReleaseBaseUrl,
    });
  });

  it("rejects unknown desktop release channels", async () => {
    const result = await runConfigScript({
      BB_DESKTOP_RELEASE_CHANNEL: "canary",
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "BB_DESKTOP_RELEASE_CHANNEL must be latest or nightly",
    );
  });

  it("signs local builds via keychain auto-discovery when signing secrets are absent", async () => {
    const { config } = await readResolvedConfig({});

    expect(config.mac).not.toHaveProperty("identity");
    expect(config.mac.notarize).toBe(false);
    expect(config.dmg.sign).toBe(false);
  });

  it("keeps builds unsigned when keychain auto-discovery is explicitly disabled", async () => {
    const { config } = await readResolvedConfig({
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
    });

    expect(config.mac.identity).toBeNull();
    expect(config.mac.notarize).toBe(false);
  });

  it("rejects partial signing secret sets", async () => {
    const partialAppleCredentials = await runConfigScript({
      APPLE_ID: "sawyer@example.com",
      CSC_KEY_PASSWORD: "p12-password",
      CSC_LINK: "base64-p12",
    });

    expect(partialAppleCredentials.exitCode).toBe(1);
    expect(partialAppleCredentials.stderr).toContain(
      "Incomplete macOS signing/notarization environment.",
    );
    expect(partialAppleCredentials.stderr).toContain(
      "Present: CSC_LINK, CSC_KEY_PASSWORD, APPLE_ID.",
    );
    expect(partialAppleCredentials.stderr).toContain(
      "Missing: APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID.",
    );
  });

  it("enables app signing and notarization when signing and Apple credentials are complete", async () => {
    const completeAppleCredentials = await readResolvedConfig({
      APPLE_APP_SPECIFIC_PASSWORD: "app-password",
      APPLE_ID: "sawyer@example.com",
      APPLE_TEAM_ID: "TEAMID1234",
      CSC_KEY_PASSWORD: "p12-password",
      CSC_LINK: "base64-p12",
      CSC_NAME: "Sawyer Hood (TEAMID1234)",
    });

    expect(completeAppleCredentials.config.mac.identity).toBe(
      "Sawyer Hood (TEAMID1234)",
    );
    expect(completeAppleCredentials.config.mac.notarize).toBe(true);
    expect(completeAppleCredentials.config.dmg.sign).toBe(false);
  });

  it("prunes non-target native prebuilds, source trees, and Windows PDBs on target-aware runs", async () => {
    const appOutDir = await mkdtemp(resolve(tmpdir(), "bb-desktop-prune-"));
    const nodeModules = resolve(appOutDir, "node_modules");
    const requireFromRuntime = createRequire(
      resolve(desktopPackageRoot, "../../packages/bb-app/package.json"),
    );
    const targetPlatformArch = `${process.platform}-${process.arch}`;
    try {
      const nodePtyDir = resolve(nodeModules, "node-pty");
      await mkdir(resolve(nodePtyDir, "lib"), { recursive: true });
      await writeFile(
        resolve(nodePtyDir, "lib", "unixTerminal.js"),
        "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
      );
      await mkdir(resolve(nodePtyDir, "third_party", "winpty"), {
        recursive: true,
      });
      await writeFile(resolve(nodePtyDir, "third_party", "winpty", "a.cc"), "");
      await mkdir(resolve(nodePtyDir, "src"), { recursive: true });
      await writeFile(resolve(nodePtyDir, "src", "pty.cc"), "");
      const targetPtyPrebuildDir = resolve(
        nodePtyDir,
        "prebuilds",
        targetPlatformArch,
      );
      await mkdir(targetPtyPrebuildDir, { recursive: true });
      await writeFile(resolve(targetPtyPrebuildDir, "pty.node"), "target");
      await writeFile(resolve(targetPtyPrebuildDir, "conpty.pdb"), "pdb");
      const otherPlatformArch =
        targetPlatformArch === "win32-x64" ? "darwin-arm64" : "win32-x64";
      const otherPtyPrebuildDir = resolve(
        nodePtyDir,
        "prebuilds",
        otherPlatformArch,
      );
      await mkdir(otherPtyPrebuildDir, { recursive: true });
      await writeFile(resolve(otherPtyPrebuildDir, "other.node"), "other");
      await writeFile(resolve(otherPtyPrebuildDir, "conpty.pdb"), "pdb");

      const betterSqliteDir = resolve(nodeModules, "better-sqlite3");
      await cp(
        dirname(requireFromRuntime.resolve("better-sqlite3/package.json")),
        betterSqliteDir,
        { recursive: true },
      );
      await mkdir(resolve(nodeModules, "@parcel/watcher"), { recursive: true });

      const result = await runNativePrepScript(appOutDir, [
        "--electron-version=44.10.2",
      ]);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);

      await expect(access(resolve(betterSqliteDir, "deps"))).rejects.toThrow();
      await expect(access(resolve(betterSqliteDir, "src"))).rejects.toThrow();
      expect(await readdir(resolve(betterSqliteDir, "prebuilds"))).toEqual([
        `${targetPlatformArch}.node`,
      ]);

      await expect(
        access(resolve(nodePtyDir, "third_party")),
      ).rejects.toThrow();
      await expect(access(resolve(nodePtyDir, "src"))).rejects.toThrow();
      expect(await readdir(resolve(nodePtyDir, "prebuilds"))).toEqual([
        targetPlatformArch,
      ]);
      expect(await readdir(targetPtyPrebuildDir)).toEqual(["pty.node"]);
    } finally {
      await rm(appOutDir, { recursive: true, force: true });
    }
  }, 60_000);
});
