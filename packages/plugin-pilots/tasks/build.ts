import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPluginApp,
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { describeServices } from "@get-bb/plugin";
import { Tasks, TasksView } from "@get-bb/tasks-api";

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
        app: "./app.tsx",
      },
    };
    await writeFile(join(dir, "package.json"), JSON.stringify(pkg));
    await writeFile(
      join(dir, "server.ts"),
      'export {default} from "../tasks/server.ts";',
    );
    await writeFile(
      join(dir, "app.tsx"),
      'export {default,v1App} from "../tasks/app.tsx";',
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
    await buildPluginApp(dir, bbVersion, toolchain, {
      serviceManifest: describeServices({ provides: [TasksView] }),
      v1Owner: true,
      minify: true,
      hostProvidedZod: false,
      bundledContentRoots: [
        join(import.meta.dirname, "../../../plugins/tasks"),
        join(import.meta.dirname, "../../shared-ui/src"),
      ],
    });
    await mkdir(target);
    await cp(join(dir, "dist"), join(target, "dist"), { recursive: true });
    pkg.bb.app = "./dist/app.js";
    pkg.bb.server = "./dist/server.js";
    await writeFile(
      join(target, "package.json"),
      JSON.stringify(pkg, null, 2) + "\n",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
