import { hostToolchain } from "@bb/process-utils";
import { createRequire } from "node:module";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildPluginApp } from "./build-plugin-app.js";
import {
  PLUGIN_TOOLCHAIN_PINS,
  resolvePluginBuildToolchain,
  toolchainCacheDir,
} from "./toolchain.js";

describe("plugin build toolchain", () => {
  let baseDir: string;

  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), "bb-toolchain-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(baseDir, { recursive: true, force: true });
  });

  it("keys the cache directory on the pinned versions", () => {
    const dir = toolchainCacheDir("/data");
    for (const version of Object.values(PLUGIN_TOOLCHAIN_PINS)) {
      expect(basename(dir)).toContain(version);
    }
    expect(dir.startsWith(`${join("/data")}${sep}`)).toBe(true);
  });

  it("prefers a locally resolvable toolchain over fetching", async () => {
    const toolchain = await resolvePluginBuildToolchain(baseDir, {
      onFetchStart: () => {
        throw new Error("fetched despite a locally resolvable toolchain");
      },
    });

    expect(toolchain.esbuild).toMatch(/^file:\/\//);
    expect(toolchain.esbuild).toContain("esbuild");
    expect(toolchain.tailwindNode).toContain("@tailwindcss/node");
    expect(toolchain.tailwindOxide).toContain("@tailwindcss/oxide");
    expect(
      await rm(toolchainCacheDir(baseDir), { recursive: true }).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  describe("fetched toolchain", () => {
    async function useFixtureInstaller(withBinary: boolean): Promise<void> {
      const cli = join(baseDir, "install.cjs");
      await writeFile(
        cli,
        `
          const { mkdirSync, writeFileSync } = require("node:fs");
          const { join } = require("node:path");
          const modules = join(process.argv[process.argv.indexOf("--prefix") + 1], "node_modules");
          for (const [name, version] of Object.entries(${JSON.stringify(PLUGIN_TOOLCHAIN_PINS)})) {
            const dir = join(modules, name);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
            writeFileSync(join(dir, "index.js"), "");
          }
          if (${withBinary}) {
            const pkg = join(modules, "@esbuild", process.platform + "-" + process.arch);
            mkdirSync(join(pkg, "bin"), { recursive: true });
            writeFileSync(join(pkg, process.platform === "win32" ? "esbuild.exe" : "bin/esbuild"), "");
          }
        `,
      );
      vi.spyOn(hostToolchain, "bundledNpmCli").mockReturnValue(cli);
    }

    it("rejects a staged JS wrapper without its platform executable", async () => {
      await useFixtureInstaller(false);
      const onFetchDone = vi.fn();
      await expect(
        resolvePluginBuildToolchain(baseDir, {
          ignoreLocal: true,
          onFetchDone,
        }),
      ).rejects.toThrow(/incomplete or misversioned/);
      expect(onFetchDone).not.toHaveBeenCalled();
      expect(await readdir(baseDir)).toEqual(["install.cjs"]);
    });

    it("repairs a marked cache missing the executable and reuses the repair", async () => {
      await useFixtureInstaller(true);
      const options = { ignoreLocal: true, onFetchStart: vi.fn() };
      await resolvePluginBuildToolchain(baseDir, options);
      const native = join(
        toolchainCacheDir(baseDir),
        "node_modules",
        "@esbuild",
      );
      await rm(native, { recursive: true });

      await resolvePluginBuildToolchain(baseDir, options);
      expect(options.onFetchStart).toHaveBeenCalledTimes(2);
      expect(await readdir(native)).toContain(
        `${process.platform}-${process.arch}`,
      );

      await resolvePluginBuildToolchain(baseDir, options);
      expect(options.onFetchStart).toHaveBeenCalledTimes(2);
    });

    it.runIf(process.env.BB_TEST_TOOLCHAIN_FETCH === "1")(
      "builds a plugin frontend with nothing resolvable locally",
      async () => {
        const fetchEvents: string[] = [];
        const toolchain = await resolvePluginBuildToolchain(baseDir, {
          ignoreLocal: true,
          onFetchStart: () => fetchEvents.push("start"),
          onFetchDone: (ms) => fetchEvents.push(`done:${ms > 0}`),
        });

        expect(fetchEvents).toEqual(["start", "done:true"]);

        expect(toolchain.esbuild).toContain("toolchain-");
        expect(toolchain.tailwindCssDir).toContain("toolchain-");

        const pluginDir = join(baseDir, "plugin");
        await mkdir(pluginDir, { recursive: true });
        await writeFile(
          join(pluginDir, "package.json"),
          JSON.stringify({
            name: "bb-plugin-fetched",
            version: "0.1.0",
            bb: {
              name: "Fetched",
              description: "Fetched toolchain fixture.",
              branding: { icon: "Zap" },
              server: "./server.ts",
              app: "./app.tsx",
            },
          }),
        );
        await writeFile(
          join(pluginDir, "server.ts"),
          "export default function plugin() {}",
        );
        await writeFile(
          join(pluginDir, "app.tsx"),
          `import { definePluginApp } from "@get-bb/plugin-sdk/app";\n` +
            `export default definePluginApp({});\n`,
        );

        const result = await buildPluginApp(pluginDir, "0.9.0-test", toolchain);
        const css = await readFile(result.cssPath, "utf8");

        expect(css.length).toBeGreaterThan(0);
        expect(css).toContain("--");
      },
      600_000,
    );

    it.skipIf(process.platform === "win32")(
      "fetches with the shipped npm and excludes script-policy config without PATH executables",
      async () => {
        const envDump = join(baseDir, "npm-env.txt");
        const preload = join(baseDir, "capture-npm-env.mjs");
        await writeFile(
          preload,
          [
            'import { writeFileSync } from "node:fs";',
            `writeFileSync(${JSON.stringify(envDump)}, Object.entries(process.env).map(([key, value]) => key + "=" + value).join("\\n"));`,
            "process.exit(0);",
          ].join("\n"),
        );

        const overrides: Record<string, string> = {
          PATH: baseDir,
          NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
          npm_config_allow_scripts: "@github/keytar,node-pty",
          NPM_CONFIG_IGNORE_SCRIPTS: "false",
          npm_config_registry: "https://registry.example.invalid/",
        };
        const previous = new Map<string, string | undefined>();
        for (const [key, value] of Object.entries(overrides)) {
          previous.set(key, process.env[key]);
          process.env[key] = value;
        }
        try {
          await expect(
            resolvePluginBuildToolchain(baseDir, { ignoreLocal: true }),
          ).rejects.toThrow(/incomplete or misversioned/);
        } finally {
          for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
        }

        const seen = new Map(
          (await readFile(envDump, "utf8"))
            .split("\n")
            .filter((line) => line.includes("="))
            .map((line) => {
              const at = line.indexOf("=");
              return [line.slice(0, at), line.slice(at + 1)] as const;
            }),
        );
        expect(seen.has("npm_config_allow_scripts")).toBe(false);
        expect(seen.has("NPM_CONFIG_IGNORE_SCRIPTS")).toBe(false);
        expect(seen.get("npm_config_registry")).toBe(
          "https://registry.example.invalid/",
        );
      },
    );
  });

  describe("npm selection", () => {
    const repoNpmCli = join(
      dirname(createRequire(import.meta.url).resolve("npm/package.json")),
      "bin",
      "npm-cli.js",
    );

    function bundledNpmMissing(): void {
      vi.spyOn(hostToolchain, "bundledNpmCli").mockImplementation(() => {
        throw Object.assign(
          new Error("Cannot find module 'npm/package.json'"),
          {
            code: "MODULE_NOT_FOUND",
          },
        );
      });
    }

    async function recordNpmLaunch(): Promise<() => Promise<string | null>> {
      const marker = join(baseDir, "npm-launch.txt");
      const preload = join(baseDir, "record-npm-launch.mjs");
      await writeFile(
        preload,
        [
          'import { writeFileSync } from "node:fs";',
          `writeFileSync(${JSON.stringify(marker)}, process.argv[1] ?? "");`,
          "process.exit(0);",
        ].join("\n"),
      );
      vi.stubEnv("PATH", baseDir);
      vi.stubEnv("NODE_OPTIONS", `--import=${pathToFileURL(preload).href}`);
      return () => readFile(marker, "utf8").catch(() => null);
    }

    it.skipIf(process.platform === "win32")(
      "falls back to the npm the host finds when the bundled npm cannot be resolved",
      async () => {
        bundledNpmMissing();
        const found = vi
          .spyOn(hostToolchain, "npmCli")
          .mockReturnValue({ node: process.execPath, cli: repoNpmCli });
        const launched = await recordNpmLaunch();

        await expect(
          resolvePluginBuildToolchain(baseDir, { ignoreLocal: true }),
        ).rejects.toThrow(/incomplete or misversioned/);

        expect(found).toHaveBeenCalledOnce();
        expect(await launched()).toBe(repoNpmCli);
      },
    );

    it.skipIf(process.platform === "win32")(
      "keeps using the bundled npm when it resolves",
      async () => {
        const found = vi.spyOn(hostToolchain, "npmCli");
        const launched = await recordNpmLaunch();

        await expect(
          resolvePluginBuildToolchain(baseDir, { ignoreLocal: true }),
        ).rejects.toThrow(/incomplete or misversioned/);

        expect(found).not.toHaveBeenCalled();
        expect(await launched()).toBe(hostToolchain.bundledNpmCli());
      },
    );

    it("reports a missing npm before announcing a download", async () => {
      bundledNpmMissing();
      vi.spyOn(hostToolchain, "npmCli").mockReturnValue(null);
      const events: string[] = [];

      await expect(
        resolvePluginBuildToolchain(baseDir, {
          ignoreLocal: true,
          onFetchStart: () => events.push("start"),
        }),
      ).rejects.toThrow(/could not find npm/);

      expect(events).toEqual([]);
      expect(await readdir(baseDir)).toEqual([]);
    });

    it("does not hide other failures of the bundled npm lookup", async () => {
      const failure = Object.assign(new Error("permission denied"), {
        code: "EACCES",
      });
      vi.spyOn(hostToolchain, "bundledNpmCli").mockImplementation(() => {
        throw failure;
      });
      const found = vi.spyOn(hostToolchain, "npmCli");

      await expect(
        resolvePluginBuildToolchain(baseDir, { ignoreLocal: true }),
      ).rejects.toBe(failure);

      expect(found).not.toHaveBeenCalled();
    });
  });
});
