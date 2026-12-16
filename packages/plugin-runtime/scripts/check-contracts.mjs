import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  compareCatalog,
  readCatalog,
  recordService,
} from "./contract-catalog.ts";

const root = resolve(import.meta.dirname, "../../..");
const snapshot = "packages/plugin-runtime/service-contracts.json";
const {
  values: { base, write },
} = parseArgs({
  options: { base: { type: "string" }, write: { type: "boolean" } },
});
if (write && base) throw Error("Use --write separately from --base");
const read = async (path) => JSON.parse(await readFile(path, "utf8"));
const load = (dir, target) => import(pathToFileURL(resolve(dir, target)).href);
const author = join(root, "packages/plugin");
const { describeService } = await load(
  author,
  (await read(join(author, "package.json"))).exports["."].default,
);
const catalog = new Map();
const ids = new Map();
for (const name of ["plugin", "tasks-api"]) {
  const dir = join(root, "packages", name);
  const pkg = await read(join(dir, "package.json"));
  for (const [subpath, targets] of Object.entries(pkg.exports)) {
    const api = await load(dir, targets.default);
    for (const [symbol, value] of Object.entries(api)) {
      if (
        !value ||
        typeof value !== "object" ||
        !("members" in value && "runtime" in value && "id" in value)
      )
        continue;
      const binding = pkg.name + subpath.slice(1) + "#" + symbol;
      const service = recordService(describeService(value), value.range);
      if (
        ids.has(service.id) &&
        !isDeepStrictEqual(ids.get(service.id), service)
      )
        throw Error("Conflicting public service: " + service.id);
      if (catalog.has(binding))
        throw Error("Duplicate service binding: " + binding);
      ids.set(service.id, service);
      catalog.set(binding, service);
    }
  }
}
const next = Object.fromEntries(
  [...catalog.keys()].sort().map((key) => [key, catalog.get(key)]),
);
const text = JSON.stringify(next, null, 2) + "\n";
readCatalog(text);
if (write) await writeFile(join(root, snapshot), text);
const issues = [];
if (!isDeepStrictEqual(next, await read(join(root, snapshot))))
  issues.push(
    "Stale service catalog. Rebuild both packages, then inspect the --write diff.",
  );
if (base) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const sha = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    base + "^{commit}",
  ).trim();
  if (git("ls-tree", "--name-only", sha, "--", snapshot).trim() === snapshot) {
    issues.push(
      ...compareCatalog(readCatalog(git("show", sha + ":" + snapshot)), next),
    );
    console.log("Compared service contracts with " + sha);
  } else console.log("No catalog in " + sha + "; initial inventory only");
}
if (issues.length) throw Error(issues.join("\n"));
console.log(
  ids.size +
    " service contracts across " +
    catalog.size +
    " public bindings; provider behavior requires separate tests",
);
