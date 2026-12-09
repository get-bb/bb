import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginPackageJsonSchema } from "@bb/domain";
import { expect, it, onTestFinished } from "vitest";
import { copyPluginRuntime } from "./prepare-plugin-runtime.js";

it("publishes one complete runtime when copies overlap and keeps it if the next copy fails", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-runtime-publish-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const targetDir = join(root, "installed");
  const sources = await Promise.all(
    ["first", "second", "third"].map(async (name) => {
      const sourceRoot = join(root, name);
      await mkdir(join(sourceRoot, "dist"), { recursive: true });
      await writeFile(
        join(sourceRoot, "package.json"),
        JSON.stringify({
          name: `bb-plugin-${name}`,
          version: "0.1.0",
          bb: {
            name,
            description: "Test fixture",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(join(sourceRoot, "dist", name), name);
      return sourceRoot;
    }),
  );
  const results = await Promise.allSettled(
    sources.map((sourceRoot) => copyPluginRuntime({ sourceRoot, targetDir })),
  );
  expect(results.filter((result) => result.status === "rejected")).toEqual([]);
  const manifest = await readFile(join(targetDir, "package.json"), "utf8");
  const {
    bb: { name },
  } = pluginPackageJsonSchema.parse(JSON.parse(manifest));
  expect(await readdir(join(targetDir, "dist"))).toEqual([name]);
  await expect(
    copyPluginRuntime({ sourceRoot: join(root, "missing"), targetDir }),
  ).rejects.toThrow();
  expect(await readFile(join(targetDir, "package.json"), "utf8")).toBe(
    manifest,
  );
  expect(await readFile(join(targetDir, "dist", name), "utf8")).toBe(name);
});
