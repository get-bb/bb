/**
 * Builds the npm package in `dist/`, after the workspace's own builds.
 * `npm pack` in `dist/` makes the tarball.
 *
 * Every program is one JavaScript file with its dependencies inside, made by rolldown, so the
 * package has no dependencies to install. Files sit where they sit in the repository, so the
 * code finds them the same way:
 *
 *   bin.cjs, cli.js                 the command (package/src)
 *   platform/src/main.js            the platform
 *   platform/src/supervise.js       what runs each backend
 *   platform/shell/dist/            the shell's page
 *   apps/machines/                  app.json, api.json, src/main.js, daemon.cjs (the daemon it
 *                                   runs on this computer and serves to others), icon.svg,
 *                                   dist/ (its page)
 *   packages/starter/dist/          what an agent starts an app from (packages/starter/README.md):
 *                                   starter.tgz, guide.md, kit/ (app-kit as two single files,
 *                                   bb-box.css and bb-box.js for a page, and Inter); not the
 *                                   unpacked starter/, whose package.json
 *                                   would be a package in the install
 *   README.md                       for whoever installed it (package/src/README.md)
 *   third-party-licenses.txt        the licenses of the code inside the files
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const out = join(here, "dist");
const manifest = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

rmSync(out, { recursive: true, force: true });
mkdirSync(out);

/** Each program, as a file of its own with everything it imports inside. */
const programs = [
  ["package/src/cli.ts", "cli.js"],
  ["platform/src/main.ts", "platform/src/main.js"],
  ["platform/src/supervise.ts", "platform/src/supervise.js"],
  ["apps/machines/src/main.ts", "apps/machines/src/main.js"],
] as const;

const bundled = new Map<string, string>();
for (const [input, file] of programs) {
  const result = await build({
    input: join(root, input),
    cwd: root,
    platform: "node",
    logLevel: "warn",
    output: { file: join(out, file), format: "esm", codeSplitting: false },
    write: true,
  });
  for (const chunk of result.output) {
    if (chunk.type !== "chunk") continue;
    for (const id of chunk.moduleIds) {
      const at = id.lastIndexOf("/node_modules/");
      if (at < 0) continue;
      const rest = id.slice(at + "/node_modules/".length).split("/");
      const name = rest[0]!.startsWith("@")
        ? `${rest[0]}/${rest[1]}`
        : rest[0]!;
      bundled.set(
        name,
        id.slice(0, at + "/node_modules/".length + name.length),
      );
    }
  }
}

const copy = (from: string, to: string) => {
  if (!existsSync(join(root, from)))
    throw new Error(`${from} is missing: run pnpm build first.`);
  cpSync(join(root, from), join(out, to), { recursive: true });
};
copy("platform/shell/dist", "platform/shell/dist");
copy("apps/machines/api.json", "apps/machines/api.json");
copy("apps/machines/icon.svg", "apps/machines/icon.svg");
copy("apps/machines/dist", "apps/machines/dist");
copy("packages/machine-daemon/dist/daemon.cjs", "apps/machines/daemon.cjs");
for (const file of ["starter.tgz", "guide.md", "kit"])
  copy(`packages/starter/dist/${file}`, `packages/starter/dist/${file}`);
copyFileSync(join(here, "src/bin.cjs"), join(out, "bin.cjs"));
// What a person who installed it reads: how to start it, the data folder, ports, and the proxy.
copyFileSync(join(here, "src/README.md"), join(out, "README.md"));

// The one difference from the repository: a backend is started from the built file.
const startBuilt = (app: string, start: string) => {
  const manifest = JSON.parse(
    readFileSync(join(root, "apps", app, "app.json"), "utf8"),
  );
  if (manifest.backend?.start !== start) {
    throw new Error(
      `apps/${app}/app.json starts "${manifest.backend?.start}"; build.ts expects ${start}.`,
    );
  }
  manifest.backend.start = "node src/main.js";
  writeFileSync(
    join(out, "apps", app, "app.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
};
startBuilt(
  "machines",
  "node --experimental-transform-types --disable-warning=ExperimentalWarning src/main.ts",
);

// The shell's React is inside the shell's files.
for (const name of ["react", "react-dom", "scheduler"]) {
  const from = join(root, "platform/node_modules", name);
  bundled.set(
    name,
    existsSync(from)
      ? from
      : join(root, "node_modules/.pnpm/node_modules", name),
  );
}
const licenses = [...bundled]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, dir]) => {
    const about = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const file = readdirSync(dir).find((entry) =>
      /^(licen[cs]e|copying)/i.test(entry),
    );
    const text =
      file === undefined
        ? `License: ${about.license}`
        : readFileSync(join(dir, file), "utf8");
    return `${name} ${about.version}\n\n${text.trim()}\n`;
  });
writeFileSync(
  join(out, "third-party-licenses.txt"),
  `${manifest.name} holds code from these packages, under these licenses.\n\n` +
    licenses.join(`\n${"-".repeat(72)}\n\n`),
);

writeFileSync(
  join(out, "package.json"),
  `${JSON.stringify(
    {
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      private: true,
      license: manifest.license,
      type: "module",
      bin: "bin.cjs",
      engines: manifest.engines,
    },
    null,
    2,
  )}\n`,
);

console.log(
  "built " +
    relative(process.cwd(), out) +
    ": " +
    bundled.size +
    " packages inside the programs",
);
