/**
 * Reach (docs/protocol/1-manifest.md, `uses`; docs/protocol/2-calls.md): what an app's frame,
 * backend and tokens may call. `"uses": ["*"]` is every public API in the workspace, now and
 * later, and never a dependency. The whole way an agent deploys, with a token: the starter
 * fetched, renamed, packed, installed through the raw route, listed, and called under `*`.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadApps } from "../src/apps.ts";
import { appArchive } from "./archives.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  type Person,
  type Running,
  tempDir,
  withTwo,
} from "./platform.ts";

afterEach(cleanUp);

const start = async () => {
  const two = await withTwo({
    apps: appsDir(fixture("apps", "minter"), fixture("apps", "everywhere")),
  });
  await two.platform.waitFor(/\[minter\] ready on/);
  await two.platform.waitFor(/\[everywhere\] ready on/);
  return two;
};

/** A token for `person`, asked for by the backend of `app` (minter or everywhere). */
const tokenFor = async (
  platform: Running,
  person: Person,
  workspace: string,
  app: string,
) => {
  const asked = await frameCall(
    platform.url,
    await person.frameToken(app),
    `/api/w/${workspace}/test.bb.${app}/token`,
    { label: "thread th_1" },
  );
  if (asked.status !== 200) throw new Error(JSON.stringify(asked.body));
  return asked.body.token as string;
};

/** An operation called with a token, as an agent's `curl` would. */
const callWith = async (
  platform: Running,
  token: string,
  workspace: string,
  api: string,
  operation: string,
  input: unknown = {},
) => {
  const response = await fetch(
    `${platform.url}/api/w/${workspace}/${api}/${operation}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    },
  );
  return { status: response.status, body: (await response.json()) as any };
};

describe('"uses": ["*"]', () => {
  test("an agent fetches the starter, renames it, packs it, installs it and calls it, under *; without * it is not reached", async () => {
    const { platform, ada, workspace } = await start();
    const token = await tokenFor(platform, ada, workspace, "everywhere");
    const base = `${platform.url}/api/w/${workspace}`;
    const auth = { authorization: `Bearer ${token}` };

    // What the guide says to do, with the token a command is given.
    const guide = await (
      await fetch(`${base}/raw/box/guide.md`, { headers: auth })
    ).text();
    expect(guide).toContain(`${base}/raw/box/starter.tgz`);
    const fetched = await fetch(`${base}/raw/box/starter.tgz`, {
      headers: auth,
    });
    expect(fetched.status).toBe(200);
    const work = tempDir("agent");
    writeFileSync(
      join(work, "starter.tgz"),
      Buffer.from(await fetched.arrayBuffer()),
    );
    const dir = join(work, "my-app");
    mkdirSync(dir);
    execFileSync("tar", ["-xzf", join(work, "starter.tgz"), "-C", dir]);
    const edit = (file: string, change: (text: string) => string) =>
      writeFileSync(
        join(dir, file),
        change(readFileSync(join(dir, file), "utf8")),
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
    execFileSync("tar", ["-czf", join(work, "my-app.tgz"), "-C", dir, "."]);
    const installed = await fetch(`${base}/raw/box/install`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/gzip" },
      body: readFileSync(join(work, "my-app.tgz")),
    });
    expect(await installed.json()).toEqual({
      app: "jot",
      version: 1,
      message: "Jot version 1 is live.",
    });

    // Listed, with which apps reach every API.
    const listed = await callWith(
      platform,
      token,
      workspace,
      "app.bb.box",
      "apps.list",
    );
    expect(
      listed.body.apps.map((app: { id: string; usesEveryApi: boolean }) => [
        app.id,
        app.usesEveryApi,
      ]),
    ).toEqual([
      ["everywhere", true],
      ["jot", false],
      ["minter", false],
    ]);
    // Called at once, as the member, by the agent.
    const added = await callWith(
      platform,
      token,
      workspace,
      "app.local.jot",
      "add",
      {
        text: "From an agent",
      },
    );
    expect(added.status).toBe(200);
    expect(added.body.note).toMatchObject({
      text: "From an agent",
      author: { name: "Ada" },
    });
    expect(
      (await callWith(platform, token, workspace, "app.local.jot", "list")).body
        .notes,
    ).toHaveLength(1);
    // And served to the page.
    expect((await fetch(`${platform.url}/apps/jot/`)).status).toBe(200);

    // A token from an app that does not use every API, nor app.local.jot, does not reach it.
    const narrow = await tokenFor(platform, ada, workspace, "minter");
    const refused = await callWith(
      platform,
      narrow,
      workspace,
      "app.local.jot",
      "list",
    );
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toBe(
      "Minter does not list app.local.jot among the APIs it uses.",
    );
  });

  test("a frame's and a backend's own calls under * reach every public API, and no private one", async () => {
    const { platform, ada, workspace } = await start();
    const frame = await ada.frameToken("everywhere");
    const whoami = await frameCall(
      platform.url,
      frame,
      `/api/w/${workspace}/test.bb.minter/whoami`,
    );
    expect(whoami.body).toMatchObject({ via: "browser", app: "everywhere" });
    const privately = await frameCall(
      platform.url,
      frame,
      `/api/w/${workspace}/test.bb.minter/token`,
      { label: "x" },
    );
    expect(privately.status).toBe(403);
    expect(privately.body.error.message).toBe(
      "test.bb.minter/token is private to Minter.",
    );
    // Its backend, for the member.
    const relayed = await frameCall(
      platform.url,
      frame,
      `/api/w/${workspace}/test.bb.everywhere/relay`,
      { api: "test.bb.minter", operation: "whoami" },
    );
    expect(relayed.body).toMatchObject({
      status: 200,
      body: { via: "app", app: "everywhere", name: "Ada" },
    });
    const relayedPrivately = await frameCall(
      platform.url,
      frame,
      `/api/w/${workspace}/test.bb.everywhere/relay`,
      { api: "test.bb.minter", operation: "token", input: { label: "x" } },
    );
    expect(relayedPrivately.body).toMatchObject({ status: 403 });
    // The shell gives its frame every API, with what it may call there.
    const issued = (
      await ada.call("POST", "/shell/token", { app: "everywhere" })
    ).body.workspaces[0].apis;
    expect(Object.keys(issued).sort()).toEqual([
      "app.bb.box",
      "test.bb.everywhere",
      "test.bb.minter",
    ]);
    expect(issued["test.bb.minter"].operations.sort()).toEqual([
      "reset",
      "whoami",
    ]);
    expect(issued["test.bb.everywhere"].operations.sort()).toEqual([
      "apis",
      "relay",
      "reset",
      "revoke",
      "token",
      "whoami",
    ]);
  });

  test("is never a dependency: removal is as before, and an app with * installs with nothing else there", async () => {
    const { platform, ada } = await withTwo();
    const star = appArchive({
      id: "star",
      name: "Star",
      api: { name: "test.bb.star" },
      uses: ["*"],
    });
    const installed = await ada.call("POST", "/shell/apps", star);
    expect(installed.body).toEqual({
      app: "star",
      version: 1,
      message: "Star version 1 is live.",
    });
    const notes = appArchive({
      id: "notes",
      name: "Notes",
      api: { name: "test.bb.notes" },
    });
    const user = appArchive({
      id: "user",
      name: "User",
      uses: ["test.bb.notes"],
    });
    expect((await ada.call("POST", "/shell/apps", notes)).status).toBe(200);
    expect((await ada.call("POST", "/shell/apps", user)).status).toBe(200);
    const listed = (await ada.call("GET", "/shell/apps/installed")).body.apps;
    expect(
      listed.map((app: { id: string; dependents: string[] }) => [
        app.id,
        app.dependents,
      ]),
    ).toEqual([
      ["notes", ["user"]],
      ["star", []],
      ["user", []],
    ]);
    // Removing what a * app reaches takes only its real dependents.
    const removed = await ada.call("DELETE", "/shell/apps/notes", {
      with: ["user"],
    });
    expect(removed.body.removed).toEqual(["notes", "user"]);
    expect(
      (await ada.call("GET", "/shell/apps", undefined)).body.apps.map(
        (app: { id: string }) => app.id,
      ),
    ).toEqual(["star"]);
    void platform;
  });

  test("is the one word uses takes beside API names", () => {
    const refusedFor = (uses: unknown) => {
      const dir = join(tempDir("apps"), "apps", "x");
      mkdirSync(join(dir, "public"), { recursive: true });
      writeFileSync(join(dir, "public", "index.html"), "<h1>x</h1>");
      writeFileSync(
        join(dir, "app.json"),
        JSON.stringify({
          id: "x",
          name: "X",
          frontend: { dir: "public" },
          uses,
        }),
      );
      return loadApps(join(dir, "..")).refused;
    };
    expect(refusedFor(["*"])).toEqual([]);
    expect(refusedFor(["*", "app.bb.hello"])).toEqual([]);
    for (const wrong of [["**"], ["app.*"], "*"]) {
      expect(refusedFor(wrong)).toEqual([
        'apps/x/app.json: "uses" must be a list of API names like "app.bb.hello", or "*" for every public API in the workspace.',
      ]);
    }
  });
});
