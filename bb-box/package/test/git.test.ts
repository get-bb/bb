/**
 * Push to publish through the installed package (docs/installing-apps.md, step 2, piece 11): the
 * shipped starter, renamed, pushed with the machine's git to the box's repository, is live, and
 * a clone gives it back. Proves the door and the hook it writes at start are in the package.
 * And builds (step 3): an app with a dependency and a build, pushed, is built by the package's
 * platform with the npm beside the Node it runs on.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { builtApp } from "../../platform/test/built.ts";
import {
  agentToken,
  gitClient,
  starterApp,
  withToken,
} from "../../platform/test/git.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  packageDir,
  packageName,
  tempDir,
  withTwo,
} from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");
const shipped = join(
  packageDir,
  "node_modules",
  packageName,
  "packages/starter/dist/starter.tgz",
);

afterAll(cleanUp);

test("the installed package takes a push of the starter to main, puts it live, and gives it back to a clone", async () => {
  const { platform, ada, workspace } = await withTwo({
    apps: appsDir(fixture("apps", "everywhere")),
  });
  await platform.waitFor(/\[everywhere\] ready on/);
  const token = await agentToken(platform, ada, workspace);
  const git = gitClient();
  const dir = starterApp(shipped, "jot", "Jot");
  await git.ok(dir, ["init", "-q"]);
  await git.ok(dir, ["add", "-A"]);
  await git.ok(dir, ["commit", "-q", "-m", "Jot"]);
  const address = `${platform.url}/git/jot.git`;
  const pushed = await git.run(dir, [
    ...git.auth(token),
    "push",
    address,
    "HEAD:main",
  ]);
  expect(pushed.output).toContain("remote: Jot version 1 is live.");
  expect(pushed.code).toBe(0);
  // The hook was written into the data folder at start, ready to run.
  expect(existsSync(join(platform.dataDir, "git-hooks", "pre-receive"))).toBe(
    true,
  );
  const added = await withToken(
    platform,
    token,
    `/api/w/${workspace}/app.local.jot/add`,
    { text: "From a push" },
  );
  expect(added.status).toBe(200);
  const copy = join(tempDir("jot-clone"), "jot");
  await git.ok(dirname(copy), [
    ...git.auth(token),
    "clone",
    "-q",
    address,
    copy,
  ]);
  expect(readFileSync(join(copy, "app.json"), "utf8")).toBe(
    readFileSync(join(dir, "app.json"), "utf8"),
  );
});

test("the installed package builds a pushed app with the npm beside the Node it runs on, and the backend loads its dependency", async () => {
  const { platform, ada, workspace } = await withTwo({
    apps: appsDir(fixture("apps", "everywhere")),
  });
  await platform.waitFor(/\[everywhere\] ready on/);
  const token = await agentToken(platform, ada, workspace);
  const git = gitClient();
  const dir = builtApp({
    build: ["npm install", "node build.mjs", "node where.mjs"],
    files: {
      "where.mjs": `import { execSync } from "node:child_process";
console.log("NODE " + process.execPath);
console.log("NPM " + execSync("command -v npm", { encoding: "utf8" }).trim());
`,
    },
  });
  await git.ok(dir, ["init", "-q"]);
  await git.ok(dir, ["add", "-A"]);
  await git.ok(dir, ["commit", "-q", "-m", "Shouter"]);
  const pushed = await git.run(dir, [
    ...git.auth(token),
    "push",
    `${platform.url}/git/shouter.git`,
    "HEAD:main",
  ]);
  expect(pushed.output).toContain("remote: added 2 packages");
  expect(pushed.output).toContain("remote: Shouter version 1 is live.");
  expect(pushed.code).toBe(0);
  const line = (prefix: string) =>
    pushed.output
      .split("\n")
      .find((text) => text.startsWith(`remote: ${prefix}`))!
      .slice(`remote: ${prefix}`.length)
      .trim();
  expect(line("NPM ")).toBe(join(dirname(line("NODE ")), "npm"));
  const called = await withToken(
    platform,
    token,
    `/api/w/${workspace}/test.bb.shouter/hello`,
  );
  expect(called.body).toEqual({ version: "1", said: "HELLO!" });
});
