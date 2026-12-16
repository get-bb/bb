import { createRequire } from "node:module";
import { cp, mkdir, readdir, realpath } from "node:fs/promises";
import { join, basename, dirname } from "node:path";
import { hostToolchain, execHostFile } from "@bb/process-utils";

export async function installTasksContracts(
  cwd: string,
  options: { react?: true; starter?: true } = {},
) {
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
  const folders = options.starter ? [plugin] : [root, plugin];
  if (options.starter) {
    const compiler = createRequire(
      await realpath(join(root, "node_modules/typescript/package.json")),
    );
    const out = join(cwd, "deps/typescript");
    await cp(dirname(compiler.resolve("@typescript/old/package.json")), out, {
      recursive: true,
      filter: (path) => basename(path) !== "node_modules",
    });
    folders.push(out);
  }
  for (const name of [
    "valibot",
    "@valibot/to-json-schema",
    "@standard-schema/spec",
    ...(options.react ? ["react", "@types/react", "csstype"] : []),
  ]) {
    const out = join(cwd, "deps", name);
    const source =
      name === "csstype"
        ? dirname(
            createRequire(
              await realpath(
                join(plugin, "node_modules/@types/react/package.json"),
              ),
            ).resolve("csstype/package.json"),
          )
        : join(plugin, "node_modules", name);
    await cp(source, out, {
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
    ...(options.starter ? ["--no-save"] : []),
    ...files.map((file) => join(packed, file)),
  );

  return { node, npm, tsc: join(root, "node_modules/typescript/bin/tsc6") };
}
