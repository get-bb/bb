import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import type { Manifest } from "@get-bb/plugin";
import { INTEGRATION_APP_VERSION } from "./builtin-plugin-fixture.js";

export async function buildServiceFixture(
  root: string,
  id: string,
  entry: string,
  serviceManifest?: Manifest,
) {
  const dir = join(root, id);
  const pkg = {
    name: "bb-plugin-" + id,
    version: "1.0.0",
    type: "module",
    bb: {
      name: id,
      description: "Installed service caller",
      branding: { icon: "Workflow" },
      server: "./dist/server.js",
    },
  };
  await mkdir(dir);
  await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
  const toolchain = await resolvePluginBuildToolchain(dir, {
    onFetchStart() {
      throw Error("Expected workspace toolchain");
    },
  });
  await buildPluginServer(dir, INTEGRATION_APP_VERSION, toolchain, {
    validatedConfig: {
      serverEntry: join(import.meta.dirname, "../fixtures", entry + ".ts"),
      packageName: pkg.name,
      pluginVersion: pkg.version,
    },
    serviceManifest,
  });
  return dir;
}
