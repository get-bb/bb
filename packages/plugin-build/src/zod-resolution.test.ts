import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildPluginHost } from "./build-plugin-host.js";
import { resolvePluginBuildToolchain } from "./toolchain.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function installPackage(
  name: string,
  requiredFrom: string,
  nodeModules: string,
  installed: Set<string>,
): Promise<void> {
  if (installed.has(name)) return;
  installed.add(name);
  const manifestFile = findPackageJSON(name, pathToFileURL(requiredFrom));
  if (!manifestFile) throw new Error("Missing manifest for " + name);
  const manifestPath = await realpath(manifestFile);
  await cp(dirname(manifestPath), join(nodeModules, name), {
    recursive: true,
  });
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    dependencies?: Record<string, string>;
  };
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    await installPackage(dependency, manifestPath, nodeModules, installed);
  }
}

async function installSdk(
  pluginDir: string,
  options?: { omitZod?: boolean },
): Promise<void> {
  const sdkSource = resolve(import.meta.dirname, "../../plugin-sdk");
  const target = join(pluginDir, "node_modules", "@get-bb", "plugin-sdk");
  await mkdir(target, { recursive: true });
  for (const entry of ["dist", "bundled-types", "package.json"]) {
    await cp(join(sdkSource, entry), join(target, entry), { recursive: true });
  }
  const sdkManifestPath = join(sdkSource, "package.json");
  const sdkManifest = JSON.parse(await readFile(sdkManifestPath, "utf8")) as {
    dependencies: Record<string, string>;
  };
  const installed = new Set(options?.omitZod === true ? ["zod"] : []);
  for (const dependency of Object.keys(sdkManifest.dependencies)) {
    await installPackage(
      dependency,
      sdkManifestPath,
      join(target, "node_modules"),
      installed,
    );
  }
}

it("bundles SDK-owned Zod without requiring the plugin to declare it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-host-zod-"));
  tempDirs.push(dir);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-zodless",
      version: "0.0.0",
      bb: {
        name: "Zodless",
        description: "Host entry whose plugin never installed zod.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        host: "./host.ts",
      },
    }),
  );
  await writeFile(
    join(dir, "host.ts"),
    [
      "import {",
      "  experimental_defineHostEntry,",
      "  experimental_nativeRootsHostContract,",
      '} from "@get-bb/plugin-sdk/host";',
      "export default experimental_defineHostEntry({",
      "  contract: experimental_nativeRootsHostContract,",
      "  handlers: { resolveNativeRoots: async () => ({ skills: [], commands: [] }) },",
      "});",
      'export const invalidInput = experimental_nativeRootsHostContract.resolveNativeRoots.input["~standard"].validate({ providerId: "", cwd: null });',
      "",
    ].join("\n"),
  );
  await installSdk(dir);

  const toolchain = await resolvePluginBuildToolchain(
    join(process.cwd(), ".unused-toolchain"),
  );
  const { jsPath } = await buildPluginHost(dir, "0.0.0-test", toolchain);
  await rm(join(dir, "node_modules"), { recursive: true });
  const module = await import(pathToFileURL(jsPath).href);
  expect(module.invalidInput).toMatchObject({
    issues: [expect.objectContaining({ path: ["providerId"] })],
  });
  expect(await module.default.handlers.resolveNativeRoots()).toEqual({
    skills: [],
    commands: [],
  });
}, 30_000);

it("reports a broken SDK installation separately from plugin dependencies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-host-sdk-zodless-"));
  tempDirs.push(dir);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-broken-sdk",
      version: "0.0.0",
      bb: {
        name: "Broken SDK",
        description: "Host entry using an incomplete SDK installation.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        host: "./host.ts",
      },
    }),
  );
  await writeFile(
    join(dir, "host.ts"),
    'import { experimental_nativeRootsHostContract } from "@get-bb/plugin-sdk/host";\nexport default experimental_nativeRootsHostContract;\n',
  );
  await installSdk(dir, { omitZod: true });

  const toolchain = await resolvePluginBuildToolchain(
    join(process.cwd(), ".unused-toolchain"),
  );
  await expect(buildPluginHost(dir, "0.0.0-test", toolchain)).rejects.toThrow(
    /reinstall @get-bb\/plugin-sdk/,
  );
}, 30_000);

it("requires Zod when the plugin imports it directly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-host-direct-zod-"));
  tempDirs.push(dir);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-direct-zod",
      version: "0.0.0",
      bb: {
        name: "Direct Zod",
        description: "Host entry importing Zod directly.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        host: "./host.ts",
      },
    }),
  );
  await writeFile(
    join(dir, "host.ts"),
    'import { z } from "zod";\nexport default z.string();\n',
  );
  await installSdk(dir);

  const toolchain = await resolvePluginBuildToolchain(
    join(process.cwd(), ".unused-toolchain"),
  );
  await expect(buildPluginHost(dir, "0.0.0-test", toolchain)).rejects.toThrow(
    /add zod to the plugin's dependencies/,
  );
}, 30_000);
