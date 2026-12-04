/**
 * Push to publish (docs/installing-apps.md, step 2, piece 11; docs/protocol/2-calls.md, "An app's
 * git repository"), with the machine's real git as the client: a push to main installs the
 * pushed commit and is accepted only if it went live, with the platform's sentence in the push's
 * output; a clone gives the source back; only the owner's token that acts as a person reaches it.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { appArchive } from "./archives.ts";
import {
  agentToken,
  checkoutStarter,
  gitClient,
  starterApp,
  withToken,
} from "./git.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  type Running,
  tempDir,
  withTwo,
} from "./platform.ts";

afterEach(cleanUp);

const start = async (env: Record<string, string> = {}) => {
  const two = await withTwo({
    apps: appsDir(fixture("apps", "everywhere")),
    env,
  });
  await two.platform.waitFor(/\[everywhere\] ready on/);
  const owner = await agentToken(two.platform, two.ada, two.workspace);
  const git = gitClient();
  return { ...two, owner, git };
};

/** The address of an app's repository. */
const repo = (platform: Running, id: string) => `${platform.url}/git/${id}.git`;

/** A folder with the starter as `jot`, committed. */
const jotFolder = async (git: ReturnType<typeof gitClient>) => {
  const dir = starterApp(checkoutStarter, "jot", "Jot");
  await git.ok(dir, ["init", "-q"]);
  await git.ok(dir, ["add", "-A"]);
  await git.ok(dir, ["commit", "-q", "-m", "Jot"]);
  return dir;
};

const commitAll = async (
  git: ReturnType<typeof gitClient>,
  dir: string,
  message: string,
) => {
  await git.ok(dir, ["add", "-A"]);
  await git.ok(dir, ["commit", "-q", "-m", message]);
  return (await git.ok(dir, ["rev-parse", "HEAD"])).trim();
};

const listed = async (
  platform: Running,
  token: string,
  workspace: string,
  id: string,
) =>
  (
    await withToken(platform, token, `/api/w/${workspace}/app.bb.box/apps.list`)
  ).body.apps.find((app: { id: string }) => app.id === id);

describe("pushing to an app's repository", () => {
  test("the starter pushed to main is live, listed with its commit and called; a second push is version 2", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    const first = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(first.output).toContain("remote: Jot version 1 is live.");
    expect(first.code).toBe(0);
    const commit = (await git.ok(dir, ["rev-parse", "HEAD"])).trim();
    const app = await listed(platform, owner, workspace, "jot");
    expect(app).toMatchObject({ live: 1, repository: true });
    expect(app.versions[0]).toMatchObject({
      n: 1,
      source: "git",
      commit,
      state: "ready",
    });
    const added = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.local.jot/add`,
      { text: "pushed" },
    );
    expect(added.status).toBe(200);

    appendFileSync(join(dir, "public", "app.js"), "\n// two\n");
    const second = await commitAll(git, dir, "Two");
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(pushed.code).toBe(0);
    expect(pushed.output).toContain("remote: Jot version 2 is live.");
    const after = await listed(platform, owner, workspace, "jot");
    expect(after.live).toBe(2);
    expect(after.versions[0]).toMatchObject({ n: 2, commit: second });
    // Its data came along: the same app, a new version.
    const notes = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.local.jot/list`,
    );
    expect(notes.body.notes.map((note: { text: string }) => note.text)).toEqual(
      ["pushed"],
    );
  });

  test("a push that does not start is rejected with what it printed: main does not move, and version 1 still serves", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    const push = () =>
      git.run(dir, [
        ...git.auth(owner),
        "push",
        repo(platform, "jot"),
        "HEAD:main",
      ]);
    expect((await push()).code).toBe(0);
    const good = (await git.ok(dir, ["rev-parse", "HEAD"])).trim();
    writeFileSync(
      join(dir, "server.js"),
      'console.log("the disk is on fire");\nprocess.exit(3);\n',
    );
    await commitAll(git, dir, "Broken");
    const pushed = await push();
    expect(pushed.code).not.toBe(0);
    expect(pushed.output).toContain("remote: Jot version 2 did not go live:");
    expect(pushed.output).toContain("Version 1 is live again.");
    expect(pushed.output).toContain("remote: the disk is on fire");
    expect(pushed.output).toContain("[remote rejected] HEAD -> main");
    // main is where it was, and version 1 answers.
    const remote = await git.ok(dir, [
      ...git.auth(owner),
      "ls-remote",
      repo(platform, "jot"),
      "refs/heads/main",
    ]);
    expect(remote.split("\t")[0]).toBe(good);
    const app = await listed(platform, owner, workspace, "jot");
    expect(app.live).toBe(1);
    expect(app.versions[0]).toMatchObject({ n: 2, state: "refused" });
    expect(
      (
        await withToken(
          platform,
          owner,
          `/api/w/${workspace}/app.local.jot/list`,
        )
      ).status,
    ).toBe(200);
  });

  test("refused before anything starts: an id that is not the repository's name, dependencies with no node_modules, deleting main", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    const other = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "other"),
      "HEAD:main",
    ]);
    expect(other.code).not.toBe(0);
    expect(other.output).toContain(
      'remote: app.json: its id is "jot", and this is the repository of "other". Push it to the repository named for its id, or change the id.',
    );
    expect(await listed(platform, owner, workspace, "jot")).toBeUndefined();
    expect(await listed(platform, owner, workspace, "other")).toBeUndefined();

    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ type: "module", dependencies: { zod: "^4" } }),
    );
    await commitAll(git, dir, "A dependency");
    const missing = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(missing.code).not.toBe(0);
    expect(missing.output).toContain(
      'remote: package.json: it names dependencies (zod), and there is no node_modules beside it. Have the box install them: add "build": ["npm install"] to app.json (["npm ci"] with a package-lock.json). Or send node_modules with it.',
    );
    // Nothing was started: no version was numbered.
    expect(await listed(platform, owner, workspace, "jot")).toBeUndefined();

    await git.ok(dir, ["reset", "-q", "--hard", "HEAD~1"]);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    const deleting = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      ":main",
    ]);
    expect(deleting.code).not.toBe(0);
    expect(deleting.output).toContain(
      "remote: Deleting main is refused: it is what Jot is installed from.",
    );
    expect((await listed(platform, owner, workspace, "jot")).live).toBe(1);
  });

  test("other branches and tags are kept, and nothing is installed from them", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    appendFileSync(join(dir, "public", "app.js"), "\n// a try\n");
    const tried = await commitAll(git, dir, "A try");
    await git.ok(dir, ["tag", "v2"]);
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:refs/heads/try",
      "v2",
    ]);
    expect(pushed.code).toBe(0);
    expect(pushed.output).toContain(
      "remote: Only main is installed: try, v2 are kept, and nothing is installed from them.",
    );
    const refs = await git.ok(dir, [
      ...git.auth(owner),
      "ls-remote",
      repo(platform, "jot"),
    ]);
    expect(refs).toContain(`${tried}\trefs/heads/try`);
    expect(refs).toContain("refs/tags/v2");
    const app = await listed(platform, owner, workspace, "jot");
    expect(app.versions.map((version: { n: number }) => version.n)).toEqual([
      1,
    ]);
  });

  test("a forced push to main is a push like another, and the same files again change nothing", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    await git.ok(dir, ["commit", "-q", "--amend", "-m", "Jot, said again"]);
    const same = await git.run(dir, [
      ...git.auth(owner),
      "push",
      "--force",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(same.code).toBe(0);
    expect(same.output).toContain(
      "remote: Jot version 1 is already live with these files.",
    );
    appendFileSync(join(dir, "public", "app.js"), "\n// rewritten\n");
    await git.ok(dir, ["add", "-A"]);
    await git.ok(dir, ["commit", "-q", "--amend", "-m", "Jot, rewritten"]);
    const forced = await git.run(dir, [
      ...git.auth(owner),
      "push",
      "--force",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(forced.code).toBe(0);
    expect(forced.output).toContain("remote: Jot version 2 is live.");
    expect((await listed(platform, owner, workspace, "jot")).live).toBe(2);
  });

  test("two pushes at once take their turn: the second sees main where the first left it", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    const second = join(tempDir("jot-second"), "jot");
    await git.ok(dirname(second), [
      ...git.auth(owner),
      "clone",
      "-q",
      repo(platform, "jot"),
      second,
    ]);
    appendFileSync(join(dir, "public", "app.js"), "\n// from the first\n");
    await commitAll(git, dir, "First");
    appendFileSync(join(second, "public", "app.js"), "\n// from the second\n");
    await commitAll(git, second, "Second");
    // And another app at the same time: installs are one at a time across apps too.
    const pad = starterApp(checkoutStarter, "pad", "Pad");
    await git.ok(pad, ["init", "-q"]);
    await commitAll(git, pad, "Pad");
    const [a, b, c] = await Promise.all(
      [dir, second, pad].map((folder) =>
        git.run(folder, [
          ...git.auth(owner),
          "push",
          repo(platform, folder === pad ? "pad" : "jot"),
          "HEAD:main",
        ]),
      ),
    );
    expect(c!.code).toBe(0);
    expect(c!.output).toContain("remote: Pad version 1 is live.");
    // One of the two went live as version 2; the other found main moved, and nothing changed.
    const [won, lost] = a!.code === 0 ? [a!, b!] : [b!, a!];
    expect(won.code).toBe(0);
    expect(won.output).toContain("remote: Jot version 2 is live.");
    expect(lost.code).not.toBe(0);
    expect(lost.output).toContain(
      "remote: main moved since you fetched it: fetch, rebase or merge, and push again.",
    );
    const app = await listed(platform, owner, workspace, "jot");
    expect(app.live).toBe(2);
    expect(app.versions.map((version: { n: number }) => version.n)).toEqual([
      2, 1,
    ]);
  });

  test("a large push is streamed: the platform never holds it", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    const megabytes = 160;
    mkdirSync(join(dir, "public", "big"));
    for (let i = 0; i < megabytes / 16; i++)
      writeFileSync(
        join(dir, "public", "big", `${i}.bin`),
        randomBytes(16 * 1024 * 1024),
      );
    await commitAll(git, dir, "Large");
    const peak = () =>
      Number(
        /VmHWM:\s+(\d+) kB/.exec(
          readFileSync(`/proc/${platform.child.pid}/status`, "utf8"),
        )![1],
      ) * 1024;
    const before = peak();
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(pushed.output).toContain("remote: Jot version 1 is live.");
    // It went through the platform twice (the push, then its files to the installer), and the
    // platform grew by far less than either.
    expect(peak() - before).toBeLessThan((megabytes / 2) * 1024 * 1024);
    // And back out again.
    const copy = join(tempDir("jot-large"), "jot");
    await git.ok(dirname(copy), [
      ...git.auth(owner),
      "clone",
      "-q",
      repo(platform, "jot"),
      copy,
    ]);
    expect(readFileSync(join(copy, "public", "big", "0.bin")).length).toBe(
      16 * 1024 * 1024,
    );
    expect(peak() - before).toBeLessThan((megabytes / 2) * 1024 * 1024);
    expect((await listed(platform, owner, workspace, "jot")).live).toBe(1);
  }, 180_000);
});

describe("cloning", () => {
  test("the owner's clone gives the files back; changed in a second folder and pushed, it is the next version", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await jotFolder(git);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    const copy = join(tempDir("jot-copy"), "jot");
    await git.ok(dirname(copy), [
      ...git.auth(owner),
      "clone",
      "-q",
      repo(platform, "jot"),
      copy,
    ]);
    for (const file of ["app.json", "api.json", "server.js", "public/app.js"])
      expect(readFileSync(join(copy, file), "utf8")).toBe(
        readFileSync(join(dir, file), "utf8"),
      );
    // Another agent, another computer: clone, change, push.
    writeFileSync(
      join(copy, "app.json"),
      JSON.stringify({
        ...JSON.parse(readFileSync(join(copy, "app.json"), "utf8")),
        name: "Jotter",
      }),
    );
    await commitAll(git, copy, "Renamed");
    const pushed = await git.run(copy, [
      ...git.auth(owner),
      "push",
      "origin",
      "HEAD:main",
    ]);
    expect(pushed.code).toBe(0);
    expect(pushed.output).toContain("remote: Jotter version 2 is live.");
    expect((await listed(platform, owner, workspace, "jot")).name).toBe(
      "Jotter",
    );
  });

  test("an app that was uploaded has no repository, and a clone says so; a first push replaces it", async () => {
    const { platform, workspace, owner, git, ada } = await start();
    const upload = await ada.call(
      "POST",
      "/shell/apps",
      appArchive({ id: "jot", name: "Jot", api: { name: "app.local.jot" } }),
    );
    expect(upload.status).toBe(200);
    const into = tempDir("jot-none");
    const cloned = await git.run(into, [
      ...git.auth(owner),
      "clone",
      repo(platform, "jot"),
    ]);
    expect(cloned.code).not.toBe(0);
    expect(cloned.output).toContain(
      "remote: Jot has no repository here: it was uploaded or came with bb box, and nothing was pushed to it.",
    );
    const nothing = await git.run(into, [
      ...git.auth(owner),
      "clone",
      repo(platform, "nobody"),
    ]);
    expect(nothing.output).toContain(
      "remote: There is no app nobody here, and no repository of it. Push to this address to install it.",
    );
    const dir = await jotFolder(git);
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(pushed.output).toContain("remote: Jot version 2 is live.");
    const app = await listed(platform, owner, workspace, "jot");
    expect(
      app.versions.map((version: { source: string }) => version.source),
    ).toEqual(["git", "upload"]);
  });
});

describe("who may", () => {
  test("only the owner's token that acts as a person: as a bearer token or as the password; never a member, a frame's token, a cookie or nothing", async () => {
    const { platform, workspace, owner, git, ada, bea } = await start();
    const dir = await jotFolder(git);
    // As the password, with any user name: what git asks a person for.
    const withPassword = new URL(repo(platform, "jot"));
    withPassword.username = "anyone";
    withPassword.password = owner;
    const pushed = await git.run(dir, ["push", withPassword.href, "HEAD:main"]);
    expect(pushed.output).toContain("remote: Jot version 1 is live.");

    const member = await agentToken(platform, bea, workspace);
    const refused = await git.run(dir, [
      ...git.auth(member),
      "ls-remote",
      repo(platform, "jot"),
    ]);
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      'remote: Only the owner has "Install and remove apps", and Bea is not the owner.',
    );

    const info = `${repo(platform, "jot")}/info/refs?service=git-upload-pack`;
    const none = await fetch(info);
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe(
      'Basic realm="bb box", charset="UTF-8"',
    );
    // git asks for a name and password, and here no one can answer.
    const asked = await git.run(dir, ["ls-remote", repo(platform, "jot")]);
    expect(asked.code).not.toBe(0);
    expect(asked.output).toMatch(
      /could not read Username|Authentication failed/,
    );

    const cookie = await fetch(info, {
      headers: { cookie: ada.cookieHeader() },
    });
    expect(cookie.status).toBe(401);
    const frame = await fetch(info, {
      headers: {
        authorization: `Bearer ${await ada.frameToken("everywhere")}`,
      },
    });
    expect(frame.status).toBe(403);
    expect(await frame.text()).toBe(
      "A frame's token does not reach git: use a token that acts as a person.\n",
    );
    const ok = await fetch(info, {
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe(
      "application/x-git-upload-pack-advertisement",
    );
    // The same door at app.bb.box's raw route, as discovery names it.
    const viaRaw = await fetch(
      `${platform.url}/api/w/${workspace}/raw/box/git/jot.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${owner}` } },
    );
    expect(viaRaw.status).toBe(200);
    const apis = await fetch(`${platform.url}/api/w/${workspace}/apis`, {
      headers: { authorization: `Bearer ${owner}` },
    });
    const box = (await apis.json()).apis.find(
      (api: { name: string }) => api.name === "app.bb.box",
    );
    expect(
      box.raw.find((route: { prefix: string }) => route.prefix === "/git"),
    ).toMatchObject({
      holds: true,
      path: `/api/w/${workspace}/raw/box/git`,
    });
  });

  test("a machine with no git: the door says so, and the rest of the platform is unchanged", async () => {
    const { platform, workspace, owner } = await start({
      PATH: dirname(process.execPath),
    });
    const door = await fetch(
      `${repo(platform, "jot")}/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${owner}` } },
    );
    expect(door.status).toBe(503);
    expect(await door.text()).toBe(
      "This bb box cannot serve git: the machine it runs on has no git 2.11 or later with git http-backend. Send the packed folder to the raw route /install of app.bb.box instead.\n",
    );
    expect(
      (
        await withToken(
          platform,
          owner,
          `/api/w/${workspace}/app.bb.box/apps.list`,
        )
      ).status,
    ).toBe(200);
  });
});

describe("removing and deleting data", () => {
  test("a removed app keeps its repository: a push installs it again, and so does install again; delete data deletes it", async () => {
    const { platform, workspace, owner, git, ada } = await start();
    const dir = await jotFolder(git);
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    const box = (operation: string, input: unknown) =>
      withToken(
        platform,
        owner,
        `/api/w/${workspace}/app.bb.box/${operation}`,
        input,
      );
    expect((await box("apps.remove", { app: "jot", with: [] })).status).toBe(
      200,
    );
    expect(await listed(platform, owner, workspace, "jot")).toMatchObject({
      live: null,
      repository: true,
    });
    // Install again: the tip of main.
    const again = await box("apps.installAgain", { app: "jot" });
    expect(again.body).toEqual({
      app: "jot",
      version: 2,
      message: "Jot version 2 is live.",
    });
    const tip = (await git.ok(dir, ["rev-parse", "HEAD"])).trim();
    expect(
      (await listed(platform, owner, workspace, "jot")).versions[0],
    ).toMatchObject({
      n: 2,
      source: "git",
      commit: tip,
    });
    // Removed again, a push installs it again.
    expect((await box("apps.remove", { app: "jot", with: [] })).status).toBe(
      200,
    );
    appendFileSync(join(dir, "public", "app.js"), "\n// back\n");
    await commitAll(git, dir, "Back");
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "jot"),
      "HEAD:main",
    ]);
    expect(pushed.output).toContain("remote: Jot version 3 is live.");
    // Delete data takes the repository with it.
    expect((await box("apps.remove", { app: "jot", with: [] })).status).toBe(
      200,
    );
    const deleted = await ada.call("DELETE", "/shell/apps/jot/data");
    expect(deleted.body).toEqual({
      app: "jot",
      version: null,
      message: "The data of Jot and its repository are deleted.",
    });
    expect(existsSync(join(platform.dataDir, "git", "jot.git"))).toBe(false);
    expect(await listed(platform, owner, workspace, "jot")).toBeUndefined();
    const cloned = await git.run(tempDir("jot-gone"), [
      ...git.auth(owner),
      "clone",
      repo(platform, "jot"),
    ]);
    expect(cloned.output).toContain("remote: There is no app jot here");
  });
});

describe("the guide", () => {
  test("its commands, as the box serves it, deploy the starter and clone it back", async () => {
    const { platform, workspace, owner, git } = await start();
    const served = await fetch(
      `${platform.url}/api/w/${workspace}/raw/box/guide.md`,
      { headers: { authorization: `Bearer ${owner}` } },
    );
    const guide = await served.text();
    const blocks = [
      .../## Deploying\n([\s\S]*?)\n## /
        .exec(guide)![1]!
        .matchAll(/```sh\n([\s\S]*?)```/g),
    ].map((match) => match[1]!);
    // The first block, then the flag that gives git the token, as outside Do Code.
    const first = blocks[0]!
      .split("\n")
      .filter((line) => !line.startsWith("git push"));
    const flagged = blocks.find(
      (block) => block.includes("push") && block.includes("extraHeader"),
    )!;
    const cloning = blocks.find((block) => block.includes(" clone "))!;
    const work = tempDir("guide-work");
    mkdirSync(join(work, "my-app"));
    execFileSync("tar", ["-xzf", checkoutStarter, "-C", join(work, "my-app")]);
    const pushed = spawnSync(
      "bash",
      ["-ec", `${first.join("\n")}\n${flagged}`],
      {
        cwd: work,
        env: { ...git.env, BB_BOX_TOKEN: owner },
        encoding: "utf8",
      },
    );
    expect(pushed.stderr).toContain("remote: Notes version 1 is live.");
    expect(pushed.status).toBe(0);
    const clone = tempDir("guide-clone");
    execFileSync("bash", ["-ec", cloning], {
      cwd: clone,
      env: { ...git.env, BB_BOX_TOKEN: owner },
      stdio: "ignore",
    });
    expect(readFileSync(join(clone, "notes", "app.json"), "utf8")).toBe(
      readFileSync(join(work, "my-app", "app.json"), "utf8"),
    );
  });
});
