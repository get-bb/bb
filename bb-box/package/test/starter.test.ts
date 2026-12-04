/**
 * The starter as the package ships it (packages/starter/README.md): `starter.tgz`, unpacked into
 * an empty folder outside the repository, runs under the installed package from `BB_BOX_APPS`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  cleanUp,
  frameCall,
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
  "packages/starter/dist",
);

afterAll(cleanUp);

test("the starter, the guide and the kit are in the package", () => {
  for (const file of [
    "starter.tgz",
    "guide.md",
    "kit/app-kit.js",
    "kit/app-kit-frontend.js",
    "kit/bb-box.css",
    "kit/bb-box.js",
    "kit/inter.woff2",
  ])
    expect(existsSync(join(shipped, file)), file).toBe(true);
});

test("the shipped starter.tgz, unpacked, runs under the installed package", async () => {
  const apps = tempDir("starter-apps");
  mkdirSync(join(apps, "notes"));
  execFileSync("tar", [
    "-xzf",
    join(shipped, "starter.tgz"),
    "-C",
    join(apps, "notes"),
  ]);
  const { platform, bea, workspace } = await withTwo({ apps });
  await platform.waitFor(/\[notes\] ready/);
  const token = await bea.frameToken("notes");
  const at = `/api/w/${workspace}/app.local.notes`;
  const added = await frameCall(platform.url, token, `${at}/add`, {
    text: "From the package",
  });
  expect(added.status).toBe(200);
  expect(
    (await frameCall(platform.url, token, `${at}/list`, {})).body.notes,
  ).toEqual([added.body.note]);
  expect(
    (await frameCall(platform.url, token, `${at}/add`, { text: " " })).body
      .error,
  ).toMatchObject({ name: "Blank", from: "app" });
});

test("the installed package serves the guide and the starter through app.bb.box, and installs an upload", async () => {
  // The starter, as an app that uses the platform's own API, so that its frame may reach it.
  const apps = tempDir("starter-box-apps");
  const dir = join(apps, "notes");
  mkdirSync(dir);
  execFileSync("tar", ["-xzf", join(shipped, "starter.tgz"), "-C", dir]);
  const manifest = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({ ...manifest, uses: ["app.bb.box"] }),
  );
  const { platform, ada, workspace } = await withTwo({ apps });
  await platform.waitFor(/\[notes\] ready/);
  const headers = { authorization: `Bearer ${await ada.frameToken("notes")}` };
  const raw = `${platform.url}/api/w/${workspace}/raw/box`;
  const guide = await fetch(`${raw}/guide.md`, { headers });
  expect(guide.status).toBe(200);
  const text = await guide.text();
  expect(text).toContain(`${raw}/starter.tgz`);
  expect(text).not.toContain("{{");
  const starter = await fetch(`${raw}/starter.tgz`, { headers });
  expect(starter.status).toBe(200);
  const bytes = Buffer.from(await starter.arrayBuffer());
  expect(bytes.equals(readFileSync(join(shipped, "starter.tgz")))).toBe(true);
  // The same starter, renamed, sent back: a new app, live.
  const work = tempDir("starter-box-work");
  writeFileSync(join(work, "starter.tgz"), bytes);
  const jot = join(work, "jot");
  mkdirSync(jot);
  execFileSync("tar", ["-xzf", join(work, "starter.tgz"), "-C", jot]);
  const edit = (file: string, change: (text: string) => string) =>
    writeFileSync(
      join(jot, file),
      change(readFileSync(join(jot, file), "utf8")),
    );
  edit("app.json", (text) =>
    JSON.stringify({ ...JSON.parse(text), id: "jot", name: "Jot" }),
  );
  edit("api.json", (text) =>
    JSON.stringify({ ...JSON.parse(text), name: "app.local.jot" }),
  );
  edit("public/app.js", (text) =>
    text.replace(`bb.api("app.local.notes")`, `bb.api("app.local.jot")`),
  );
  execFileSync("tar", ["-czf", join(work, "jot.tgz"), "-C", jot, "."]);
  const installed = await fetch(`${raw}/install`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/gzip" },
    body: readFileSync(join(work, "jot.tgz")),
  });
  expect(await installed.json()).toEqual({
    app: "jot",
    version: 1,
    message: "Jot version 1 is live.",
  });
  const listed = await frameCall(
    platform.url,
    await ada.frameToken("notes"),
    `/api/w/${workspace}/app.bb.box/apps.list`,
    {},
  );
  expect(listed.body.apps.map((app: { id: string }) => app.id)).toContain(
    "jot",
  );
});
