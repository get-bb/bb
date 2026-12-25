import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const isRelative = (path) => path.startsWith(".") || path.startsWith("/");

export function contractDependencies(manifest) {
  return Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }).filter((name) => name.startsWith("bb-plugin-"));
}

export async function writeContractPackage(source, target) {
  const manifest = JSON.parse(
    await readFile(join(source, "package.json"), "utf8"),
  );
  const entry = manifest.exports?.["./contract"];
  if (typeof entry !== "string") {
    throw new Error(`${manifest.name} does not export ./contract`);
  }
  await mkdir(target, { recursive: true });
  const require = createRequire(
    new URL("../../packages/plugin/package.json", import.meta.url),
  );
  const { build } = require("esbuild");
  const { metafile } = await build({
    entryPoints: [join(source, entry)],
    outfile: join(target, "contract.js"),
    bundle: true,
    format: "esm",
    packages: "external",
    metafile: true,
    logLevel: "silent",
  });
  await run(
    process.execPath,
    [
      join(dirname(require.resolve("tsrs/package.json")), "bin", "tsrs"),
      "--declaration",
      "--emitDeclarationOnly",
      "--noEmit",
      "false",
      "--ignoreConfig",
      "--strict",
      "--skipLibCheck",
      "--module",
      "esnext",
      "--moduleResolution",
      "bundler",
      "--target",
      "es2022",
      "--rootDir",
      source,
      "--outDir",
      join(target, "types"),
      join(source, entry),
    ],
    { cwd: source },
  );
  const packages = new Set(
    Object.values(metafile.inputs)
      .flatMap(({ imports }) => imports)
      .filter(({ external, path }) => external && !isRelative(path))
      .map(({ path }) =>
        path
          .split("/")
          .slice(0, path.startsWith("@") ? 2 : 1)
          .join("/"),
      ),
  );
  const versions = { ...manifest.devDependencies, ...manifest.dependencies };
  await writeFile(
    join(target, "package.json"),
    `${JSON.stringify(
      {
        name: manifest.name,
        version: manifest.version,
        type: "module",
        exports: {
          "./contract": {
            types: `./types/${entry.replace(/^\.\//u, "").replace(/\.ts$/u, ".d.ts")}`,
            default: "./contract.js",
          },
        },
        dependencies: Object.fromEntries(
          [...packages]
            .filter((name) => !versions[name]?.startsWith("workspace:"))
            .map((name) => [name, versions[name]]),
        ),
        peerDependencies: Object.fromEntries(
          [...packages]
            .filter((name) => versions[name]?.startsWith("workspace:"))
            .map((name) => [name, "*"]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  return target;
}
