import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginServiceManifestSchema } from "@bb/domain/plugin-service-contract";
import { buildTasks } from "@bb/plugin-pilots/tasks";
import {
  buildPluginApp,
  buildPluginServer,
  resolvePluginBuildToolchain,
} from "@bb/plugin-build";
import { z } from "zod";
import { installTasksContracts } from "../../../packages/tasks-api/test/consumer.js";

const pkgSchema = z.object({
  name: z.string(),
  version: z.string(),
  type: z.literal("module"),
  private: z.literal(true),
  bb: z.object({
    name: z.string(),
    description: z.string(),
    branding: z.object({ icon: z.string() }),
    app: z.string(),
    server: z.string(),
  }),
});
const example = join(
  import.meta.dirname,
  "../../../examples/service-plugins/task-dependencies",
);
export async function buildTasksPair(target: string, bbVersion: string) {
  const work = await mkdtemp(join(tmpdir(), "bb-independent-tasks-"));
  try {
    const cwd = join(work, "author");
    await mkdir(cwd);
    for (const file of [
      "package.json",
      "tsconfig.json",
      "server.ts",
      "app.tsx",
      "api.ts",
    ])
      await cp(join(example, file), join(cwd, file));
    const pkg = pkgSchema.parse(
      JSON.parse(await readFile(join(cwd, "package.json"), "utf8")),
    );
    const { node, npm, tsc } = await installTasksContracts(cwd, {
      react: true,
    });
    await node(tsc, "-p", ".");
    const declaration = async (entry: "app" | "server") => {
      const snapshot = await node(
        "--input-type=module",
        "-e",
        'import definition from "./build/' +
          entry +
          '.js"; console.log(JSON.stringify(definition.services))',
      );
      return pluginServiceManifestSchema.parse(JSON.parse(snapshot.stdout));
    };
    const serviceManifest = await declaration("server");
    const appManifest = await declaration("app");
    const toolchain = await resolvePluginBuildToolchain(cwd, {
      onFetchStart() {
        throw Error("Expected offline build tools");
      },
    });
    const owner = join(work, "owner"),
      extension = join(work, "extension");
    await buildPluginServer(cwd, bbVersion, toolchain, {
      serviceManifest,
      outDir: join(extension, "dist"),
    });
    await buildPluginApp(cwd, bbVersion, toolchain, {
      serviceManifest: appManifest,
      minify: true,
      hostProvidedZod: false,
    });
    await cp(join(cwd, "dist"), join(extension, "dist"), { recursive: true });
    pkg.bb.app = "./dist/app.js";
    pkg.bb.server = "./dist/server.js";
    await writeFile(join(extension, "package.json"), JSON.stringify(pkg));
    await buildTasks(owner, bbVersion);
    const tarballs = join(work, "packages");
    await mkdir(tarballs);
    await npm("pack", "--pack-destination", tarballs, owner, extension);
    const files = await readdir(tarballs);
    if (files.length !== 2)
      throw Error("Expected a separate tarball per plugin");
    const unpack = join(work, "unpack");
    await mkdir(unpack);
    await writeFile(join(unpack, "package.json"), '{"private":true}');
    await npm(
      "install",
      "--prefix",
      unpack,
      "--no-save",
      ...files.map((file) => join(tarballs, file)),
    );
    const plugins = join(unpack, "node_modules");
    const tasks = join(target, "tasks-pilot");
    const links = join(target, "task-dependencies");
    await mkdir(target);
    await cp(join(plugins, "bb-plugin-tasks-pilot"), tasks, {
      recursive: true,
    });
    await cp(join(plugins, pkg.name), links, { recursive: true });
    return { tasks, links, serviceManifest, appManifest };
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
