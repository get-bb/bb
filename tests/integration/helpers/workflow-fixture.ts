import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Manifest } from "@get-bb/plugin";
import {
  buildPluginApp,
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { INTEGRATION_APP_VERSION } from "./builtin-plugin-fixture.js";

export async function buildWorkflowFixture(
  dir: string,
  pluginId: string,
  entry: string,
  serviceManifest?: Manifest,
  appManifest?: Manifest | "preview",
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
      ...(appManifest ? { app: "./dist/app.js" } : {}),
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
  if (appManifest) {
    const build = await mkdtemp(
      join(import.meta.dirname, "../.workflow-build-"),
    );
    try {
      await writeFile(
        join(build, "package.json"),
        JSON.stringify({ ...pkg, bb: { ...pkg.bb, app: "./app.ts" } }),
      );
      const preview = appManifest === "preview";
      await writeFile(
        join(build, "app.ts"),
        preview
          ? 'export {default} from "../../../plugins/workflows/src/app.js";'
          : 'export {default} from "@bb/plugin-pilots/workflow-app";',
      );
      await buildPluginApp(build, INTEGRATION_APP_VERSION, toolchain, {
        serviceManifest: preview ? undefined : appManifest,
        bundledContentRoots: [
          join(import.meta.dirname, "../../../plugins/workflows/src"),
          join(import.meta.dirname, "../../../packages/shared-ui/src"),
        ],
        minify: true,
        hostProvidedZod: false,
      });
      await cp(join(build, "dist"), join(dir, "dist"), { recursive: true });
    } finally {
      await rm(build, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  return dir;
}
