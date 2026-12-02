/**
 * Builds the npm package in `dist/`: `node build.ts`, after the workspace's own builds (the
 * shell, the Agents UI and the Agents catalog). `npm pack` in `dist/` makes the tarball.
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
 *   third-party-licenses.txt        the licenses of the code inside the files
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
copyFileSync(join(here, "src/bin.cjs"), join(out, "bin.cjs"));

// The one difference from the repository: the backend is started from the built file.
const agents = JSON.parse(readFileSync(join(root, "apps/agents/app.json"), "utf8"));
if (agents.backend?.start !== "node src/main.ts") {
  throw new Error(
    `apps/agents/app.json starts "${agents.backend?.start}"; build.ts expects node src/main.ts.`,
  );
}
agents.backend.start = "node src/main.js";
writeFileSync(join(out, "apps/agents/app.json"), `${JSON.stringify(agents, null, 2)}\n`);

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

console.log(`built ${relative(process.cwd(), out)}: ${bundled.size} packages inside`);
