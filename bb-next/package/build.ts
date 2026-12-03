/**
 * Builds the npm package in `dist/`: `node build.ts`, after the workspace's own builds (the
 * shell, the Agents UI, the Agents catalog, and Do Code's catalog, daemon and page).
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
 *   apps/agents/                    app.json (start: node src/main.js), api.json, src/main.js
 *   apps/agents-ui/                 app.json, dist/
 *   apps/do-code/                   app.json (start: node src/main.js), api.json, src/main.js,
 *                                   icon.svg, dist/ (its page)
 *   third-party-licenses.txt        the licenses of the code inside the files
 *
 * Do Code's backend goes into one file as the others do. What it leaves out at run time, each
 * loaded only where it is there and done without otherwise: cbor-x's native decoder
 * (`cbor-extract`, a `.node` file; cbor-x decodes in JavaScript without it), fdir's
 * `picomatch` (its globs, which Do Code does not use), and the Daytona SDK's `tinyglobby` (its
 * folder uploads, for Daytona machines only).
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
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
  ["apps/agents/src/main.ts", "apps/agents/src/main.js"],
  ["apps/do-code/src/main.ts", "apps/do-code/src/main.js"],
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
      const name = rest[0]!.startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]!;
      bundled.set(name, id.slice(0, at + "/node_modules/".length + name.length));
    }
  }
}

const copy = (from: string, to: string) => {
  if (!existsSync(join(root, from))) throw new Error(`${from} is missing: run pnpm build first.`);
  cpSync(join(root, from), join(out, to), { recursive: true });
};
copy("platform/shell/dist", "platform/shell/dist");
copy("apps/agents/api.json", "apps/agents/api.json");
copy("apps/agents-ui/app.json", "apps/agents-ui/app.json");
copy("apps/agents-ui/dist", "apps/agents-ui/dist");
copy("apps/do-code/api.json", "apps/do-code/api.json");
copy("apps/do-code/icon.svg", "apps/do-code/icon.svg");
copy("apps/do-code/dist", "apps/do-code/dist");
copyFileSync(join(here, "src/bin.cjs"), join(out, "bin.cjs"));

// The one difference from the repository: a backend is started from the built file.
const startBuilt = (app: string, start: string) => {
  const manifest = JSON.parse(readFileSync(join(root, "apps", app, "app.json"), "utf8"));
  if (manifest.backend?.start !== start) {
    throw new Error(
      `apps/${app}/app.json starts "${manifest.backend?.start}"; build.ts expects ${start}.`,
    );
  }
  manifest.backend.start = "node src/main.js";
  writeFileSync(join(out, "apps", app, "app.json"), `${JSON.stringify(manifest, null, 2)}\n`);
};
startBuilt("agents", "node src/main.ts");
startBuilt(
  "do-code",
  "node --experimental-transform-types --disable-warning=ExperimentalWarning src/main.ts",
);

// The frames' React is inside the shell's and the Agents UI's files.
for (const name of ["react", "react-dom", "scheduler"]) {
  const from = join(root, "apps/agents-ui/node_modules", name);
  bundled.set(name, existsSync(from) ? from : join(root, "node_modules/.pnpm/node_modules", name));
}
const licenses = [...bundled]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, dir]) => {
    const about = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const file = readdirSync(dir).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
    const text =
      file === undefined ? `License: ${about.license}` : readFileSync(join(dir, file), "utf8");
    return `${name} ${about.version}\n\n${text.trim()}\n`;
  });
// Do Code's page lists what is inside it, as its own build found it.
const page = JSON.parse(
  readFileSync(join(root, "apps/do-code/dist/third-party-licenses.json"), "utf8"),
) as { entries: { name: string; version?: string; license?: string; noticeText?: string }[] };
const inPage = page.entries
  .filter((entry) => !bundled.has(entry.name))
  .sort((a, b) => a.name.localeCompare(b.name))
  .map(
    (entry) =>
      `${entry.name}${entry.version === undefined ? "" : ` ${entry.version}`}\n\n` +
      `${(entry.noticeText ?? `License: ${entry.license ?? "unknown"}`).trim()}\n`,
  );
writeFileSync(
  join(out, "third-party-licenses.txt"),
  `${manifest.name} holds code from these packages, under these licenses.\n\n` +
    [...licenses, ...inPage].join(`\n${"-".repeat(72)}\n\n`),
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
  `built ${relative(process.cwd(), out)}: ${bundled.size} packages inside the programs, ` +
    `${inPage.length} more in Do Code's page`,
);
