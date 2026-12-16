import { cp, mkdir, readdir } from "node:fs/promises";
import { join, basename } from "node:path";
import { hostToolchain, execHostFile } from "@bb/process-utils";

export async function installTasksContracts(cwd: string) {
  const root = join(import.meta.dirname, "..");
  const plugin = join(root, "../plugin");
  const node = (...args: string[]) =>
    execHostFile(process.execPath, args, { cwd });
  const npm = (...args: string[]) =>
    node(
      hostToolchain.bundledNpmCli(),
      ...args,
      "--offline",
      "--cache",
      join(cwd, "cache"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-update-notifier",
    );

  const packed = join(cwd, "pack");
  await mkdir(packed);
  const folders = [root, plugin];
  for (const name of [
    "valibot",
    "@valibot/to-json-schema",
    "@standard-schema/spec",
  ]) {
    const out = join(cwd, "deps", name);
    await cp(join(plugin, "node_modules", name), out, {
      dereference: true,
      recursive: true,
      filter: (path) => basename(path) !== "node_modules",
    });
    folders.push(out);
  }
  await npm("pack", "--pack-destination", packed, ...folders);
  const files = await readdir(packed);
  if (files.length !== folders.length) throw Error("Missing contract tarballs");
  await npm(
    "install",
    "--strict-peer-deps",
    ...files.map((file) => join(packed, file)),
  );

  return { node, npm, tsc: join(root, "node_modules/typescript/bin/tsc6") };
}
