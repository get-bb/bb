/**
 * The guide and the starter's AGENTS.md say what the starter is: every file named, the manifest
 * shown as it is, the commands they give work, and the guide's placeholders are the known list.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { cleanUp, tempDir } from "../../../platform/test/platform.ts";
import { appsFolder, built, copyStarter } from "./helpers.ts";

afterEach(cleanUp);

const guide = () => readFileSync(built("guide.md"), "utf8");

/**
 * What the guide still waits for, each written `{{TODO: ...}}` alone on its line where it goes,
 * to be replaced in guide.md by whoever builds what it names. The platform fills in `{{BOX_URL}}`
 * and `{{WORKSPACE}}` as it serves the guide, and leaves such a line out
 * (platform/test/box.test.ts sees the guide as served).
 */
const waitingFor = [
  "the variables a command in Do Code is given (BB_BOX_URL, BB_BOX_WORKSPACE, BB_BOX_TOKEN), and which threads have them",
];

test("the guide's placeholders are the box's addresses and the known list of what it waits for", () => {
  const placeholders = [...guide().matchAll(/\{\{([^}]*)\}\}/g)].map(
    (match) => match[1]!,
  );
  expect(
    new Set(placeholders.filter((name) => !name.startsWith("TODO: "))),
  ).toEqual(new Set(["BOX_URL", "WORKSPACE"]));
  expect(
    placeholders
      .filter((name) => name.startsWith("TODO: "))
      .map((name) => name.slice("TODO: ".length)),
  ).toEqual(waitingFor);
});

test("the guide and AGENTS.md name the starter's files, and the guide shows its manifest", () => {
  const text = guide();
  for (const file of [
    "app.json",
    "api.json",
    "server.js",
    "public/",
    "AGENTS.md",
    "vendor/app-kit.js",
    "public/vendor/app-kit-frontend.js",
    "public/vendor/bb-box.css",
    "public/app.js",
  ])
    expect(text).toContain(file);
  const shown = /```json\n([\s\S]*?)```/.exec(text)![1]!;
  expect(JSON.parse(shown)).toEqual(
    JSON.parse(readFileSync(built("starter/app.json"), "utf8")),
  );

  const agents = readFileSync(built("starter/AGENTS.md"), "utf8");
  const starter = built("starter");
  const named = [
    ...readdirSync(starter, { withFileTypes: true }).map((entry) =>
      entry.isDirectory() ? `${entry.name}/` : entry.name,
    ),
    ...readdirSync(join(starter, "public")).map((name) =>
      name === "vendor" ? "public/vendor/" : `public/${name}`,
    ),
    "vendor/app-kit.js",
  ].filter((name) => !["AGENTS.md", "vendor/"].includes(name));
  for (const name of named) expect(agents).toContain(name);
});

test("the commands they give work on the starter as it is", async () => {
  const dir = copyStarter(appsFolder());
  // AGENTS.md: "node --check server.js && node --check public/app.js".
  execFileSync("node", ["--check", "server.js"], { cwd: dir });
  execFileSync("node", ["--check", "public/app.js"], { cwd: dir });

  // The guide's "Check that it starts", on a port nobody is on, with its own data folder.
  const port = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
  const snippet = /Check that it starts[\s\S]*?```sh\n([\s\S]*?)```/
    .exec(guide())![1]!
    .replaceAll("4999", String(port))
    .replaceAll("/tmp/try-data", tempDir("try-data"));
  const said = execFileSync("bash", ["-c", snippet], {
    cwd: dir,
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(said.trim()).toBe('{"ok":true}');
});

test("deploying is a push to the app's repository on the box; the raw route is said second, for a computer without git", () => {
  const deploying = /## Deploying\n([\s\S]*?)\n## /.exec(guide())![1]!;
  const push = 'git push "{{BOX_URL}}/git/notes.git" HEAD:main';
  expect(deploying).toContain("git init");
  expect(deploying).toContain(push);
  expect(deploying).toContain(
    'git -c http.extraHeader="Authorization: Bearer $BB_BOX_TOKEN" push "{{BOX_URL}}/git/notes.git" HEAD:main',
  );
  expect(deploying).toContain('clone "{{BOX_URL}}/git/notes.git"');
  expect(deploying.indexOf(push)).toBeLessThan(
    deploying.indexOf("/raw/box/install"),
  );
  // The id in the address is the starter's own.
  expect(JSON.parse(readFileSync(built("starter/app.json"), "utf8")).id).toBe(
    "notes",
  );
});
