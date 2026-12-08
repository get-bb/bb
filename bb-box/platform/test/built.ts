/**
 * Apps the box builds, for the tests of builds (builds.test.ts, and the package's): a backend that
 * imports a dependency, and a page and a catalog that a build script makes with a devDependency.
 * Both dependencies are tarballs beside the app (`vendor/`, as `npm pack` makes them), named in
 * package.json as `file:` dependencies, so that `npm install` needs no registry and no internet.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packFolder } from "./archives.ts";
import { tempDir } from "./platform.ts";

/** What an app made by `builtApp` has. */
export interface BuiltSpec {
  readonly id?: string;
  readonly name?: string;
  /** What its backend and its page say: a new value is new files. */
  readonly version?: string;
  /** Its manifest's `build`: by default `npm install`, then the script that makes the page. */
  readonly build?: ReadonlyArray<string>;
  /** More files, by path: a script a test's build runs, say. */
  readonly files?: Record<string, string>;
  /** Fields of app.json in place of the usual ones (`undefined` leaves one out). */
  readonly manifest?: Record<string, unknown>;
}

/** A package of one module, packed as `npm pack` packs it. */
const tarball = (name: string, source: string) => {
  const dir = join(tempDir(`package-${name}`), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "index.js",
    }),
  );
  writeFileSync(join(dir, "index.js"), source);
  return packFolder(dir);
};

/** The catalog the build makes: `test.bb.<id>`, one public query `hello`. */
const catalog = (id: string) => ({
  name: `test.bb.${id}`,
  permissions: { read: { title: "Read", grantedTo: "member" } },
  operations: {
    hello: {
      kind: "query",
      visibility: "public",
      permission: "read",
      input: { type: "object", properties: {} },
      output: {
        type: "object",
        properties: { version: { type: "string" }, said: { type: "string" } },
      },
      errors: [],
    },
  },
});

/** An app's folder that the box builds, in a temporary folder. Neither `dist/` nor `api.json` is in it. */
export const builtApp = (spec: BuiltSpec = {}) => {
  const id = spec.id ?? "shouter";
  const name = spec.name ?? "Shouter";
  const dir = join(tempDir(`built-${id}`), id);
  mkdirSync(join(dir, "vendor"), { recursive: true });
  writeFileSync(join(dir, "version.txt"), `${spec.version ?? "1"}\n`);
  writeFileSync(
    join(dir, "vendor", "shout-1.0.0.tgz"),
    tarball(
      "shout",
      "export const shout = (text) => `${text.toUpperCase()}!`;\n",
    ),
  );
  writeFileSync(
    join(dir, "vendor", "pagekit-1.0.0.tgz"),
    tarball(
      "pagekit",
      "export const page = (title) => `<!doctype html><html><body><h1>${title}</h1></body></html>\\n`;\n",
    ),
  );
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: id,
      private: true,
      type: "module",
      dependencies: { shout: "file:vendor/shout-1.0.0.tgz" },
      devDependencies: { pagekit: "file:vendor/pagekit-1.0.0.tgz" },
    }),
  );
  writeFileSync(
    join(dir, "server.mjs"),
    `// Imports what only npm install puts there.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { shout } from "shout";

const version = readFileSync(new URL("./version.txt", import.meta.url), "utf8").trim();
console.log(\`version \${version} starting\`);
createServer((request, response) => {
  if (request.url === "/bb/health") return void response.end("ok");
  if (request.method === "POST" && request.url?.startsWith("/bb/op/")) {
    request.resume();
    response.writeHead(200, { "content-type": "application/json" });
    return void response.end(JSON.stringify({ version, said: shout("hello") }));
  }
  response.writeHead(404).end();
}).listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`,
  );
  writeFileSync(
    join(dir, "build.mjs"),
    `// Makes the page (with a devDependency) and the catalog.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { page } from "pagekit";

const version = readFileSync("version.txt", "utf8").trim();
mkdirSync("dist", { recursive: true });
writeFileSync("dist/index.html", page(\`${name} \${version}\`));
writeFileSync("api.json", ${JSON.stringify(JSON.stringify(catalog(id)))});
console.log(\`made the page and the catalog of version \${version}\`);
`,
  );
  for (const [path, text] of Object.entries(spec.files ?? {})) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id,
      name,
      backend: { start: "node server.mjs" },
      frontend: { dir: "dist" },
      api: "api.json",
      build: spec.build ?? ["npm install", "node build.mjs"],
      ...spec.manifest,
    }),
  );
  return dir;
};

/** A built app's `.tgz`, as `npm pack` would make it. */
export const builtArchive = (spec: BuiltSpec = {}) =>
  packFolder(builtApp(spec));

/**
 * A script for a build that stays: it starts a child that sleeps, writes both process ids to the
 * file named first on its command line, says so, and waits forever.
 */
export const stayingScript = `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const child = spawn("sleep", ["600"], { stdio: "ignore" });
writeFileSync(process.argv[2], \`\${process.pid} \${child.pid}\\n\`);
console.log("staying, with a child");
setInterval(() => undefined, 1000);
`;

/** A build that takes a moment, so that the page is seen while it runs. */
export const slowBuild = [
  "npm install",
  "node build.mjs",
  'node -e "setTimeout(() => {}, 1500)"',
];

/** A build that fails after printing fifty lines, the last "the disk is on fire". */
export const failingBuild = {
  build: ["npm install", "node build.mjs", "node fail.mjs"],
  files: {
    "fail.mjs": `for (let i = 1; i <= 50; i++) console.log(\`line \${i}\`);
console.error("the disk is on fire");
process.exit(3);
`,
  },
};
