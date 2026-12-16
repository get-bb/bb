import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Manifest } from "@get-bb/plugin";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { INTEGRATION_APP_VERSION } from "./builtin-plugin-fixture.js";

export async function buildWorkflowFixture(
  dir: string,
  pluginId: string,
  entry: string,
  serviceManifest?: Manifest,
) {
  const skills =
    entry === "workflow-worker" || entry === "workflow-worker-preview";
  const pkg = {
    name: "bb-plugin-" + pluginId,
    version: "1.0.0",
    type: "module",
    bb: {
      name: pluginId,
      ...(skills ? { skills: ["skills"] } : {}),
      description: "Workflow worker",
      branding: { icon: "Workflow" },
      server: "./dist/server.js",
    },
  };
  await mkdir(dir);
  if (skills)
    await cp(
      join(import.meta.dirname, "../../../plugins/workflows/skills"),
      join(dir, "skills"),
      { recursive: true },
    );
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected workspace toolchain");
    },
  });
  const fixtures = join(import.meta.dirname, "../fixtures");
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    validatedConfig: {
      serverEntry: join(fixtures, entry + ".ts"),
      packageName: pkg.name,
      pluginVersion: pkg.version,
    },
    serviceManifest,
    runtimeImports: {
      "@get-bb/plugin-sdk": { path: join(fixtures, "workflow-helpers.ts") },
    },
    hostProvidedZod: false,
  });
  return dir;
}
