import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { Tasks } from "@get-bb/tasks-api";

export async function buildTasks(target: string, bbVersion: string) {
  const dir = await mkdtemp(join(import.meta.dirname, "../.tasks-"));
  try {
    const pkg = {
      name: "bb-plugin-tasks-pilot",
      version: "0.1.2",
      private: true,
      type: "module",
      bb: {
        name: "Tasks",
        description: "Tasks service pilot",
        branding: { icon: "ListTodo" },
        server: "./server.ts",
      },
    };
    await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
    await writeFile(
      join(dir, "server.ts"),
      'export {default} from "../tasks/server.ts";',
    );
    const toolchain = await resolvePluginBuildToolchain(dir, {
      onFetchStart() {
        throw Error("Expected local build tools");
      },
    });
    await buildPluginServer(dir, bbVersion, toolchain, {
      serviceManifest: describeServices({ provides: [Tasks] }),
      v1Owner: true,
    });
    await mkdir(target);
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
    pkg.bb.server = "./dist/server.js";
    await writeFile(
      join(target, "package.json"),
      JSON.stringify(pkg, null, 2) + "\n",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
