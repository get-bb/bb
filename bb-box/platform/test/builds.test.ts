/**
 * Builds (docs/installing-apps.md, step 3, "Builds"; docs/protocol/1-manifest.md, `build`): what
 * is pushed or uploaded is built on the server, in the new version's own folder, before it is
 * checked and started; the build's lines reach a push as it runs and are kept with the version;
 * a build that fails, runs out of time or is stopped changes nothing that is live and leaves
 * nothing behind; over the raw route and MCP, its refusal carries the end of what it printed.
 *
 * Nothing here needs the internet: the apps' dependencies are tarballs beside them (built.ts).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import { builtApp, builtArchive, stayingScript } from "./built.ts";
import { agentToken, gitClient, withToken } from "./git.ts";
import {
  alive,
  appsDir,
  cleanUp,
  fixture,
  type Person,
  type Running,
  startPlatform,
  tempDir,
  waitUntil,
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

/** A folder, made a repository with everything in it committed. */
const committed = async (git: ReturnType<typeof gitClient>, dir: string) => {
  await git.ok(dir, ["init", "-q"]);
  await git.ok(dir, ["add", "-A"]);
  await git.ok(dir, ["commit", "-q", "-m", "Shouter"]);
  return dir;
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

/** Calls the built app's `hello`, as an agent does. */
const hello = (
  platform: Running,
  token: string,
  workspace: string,
  id = "shouter",
) => withToken(platform, token, `/api/w/${workspace}/test.bb.${id}/hello`);

/** The folders a version may have left in the data folder: its versions and what is unpacking. */
const versionFolders = (platform: Running, id: string) => {
  const at = join(platform.dataDir, "versions", id);
  return {
    versions: existsSync(at) ? readdirSync(at).sort() : [],
    incoming: readdirSync(join(platform.dataDir, "versions")).filter((name) =>
      name.startsWith("."),
    ),
  };
};

/** An upload on the Apps page, asked for as lines: what was said, and how it ended. */
const uploadLines = async (person: Person, archive: Uint8Array) => {
  const response = await fetch(`${person.url}/shell/apps`, {
    method: "POST",
    headers: {
      origin: person.url,
      cookie: person.cookieHeader(),
      "content-type": "application/gzip",
      accept: "application/x-ndjson",
    },
    body: archive as Uint8Array<ArrayBuffer>,
  });
  const lines = (await response.text())
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, any>);
  return {
    status: response.status,
    type: response.headers.get("content-type"),
    said: lines
      .filter((line) => "say" in line)
      .map((line) => line["say"] as string),
    end: lines.at(-1)!,
  };
};

/** The raw route an agent installs with: the `.tgz` as the body, with a token. */
const rawInstall = async (
  platform: Running,
  token: string,
  workspace: string,
  archive: Uint8Array,
) => {
  const response = await fetch(
    `${platform.url}/api/w/${workspace}/raw/box/install`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/gzip",
      },
      body: archive as Uint8Array<ArrayBuffer>,
    },
  );
  return { status: response.status, body: (await response.json()) as any };
};

/** How many builds the platform has begun, by what it printed. */
const buildsBegun = (platform: Running, id = "shouter") =>
  platform
    .output()
    .split("\n")
    .filter((line) => line.startsWith(`[${id} build] Building `)).length;

/** The two process ids a staying build wrote, once it has. */
const stayingPids = async (file: string) => {
  await waitUntil(
    () => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"),
    60_000,
  );
  return readFileSync(file, "utf8").trim().split(" ").map(Number);
};

describe("an app the box builds", () => {
  test("pushed: built on the server before it goes live, the pusher sees the build's lines before the last sentence, and the backend loads its dependency", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await committed(git, builtApp());
    const pushed = await git.run(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "shouter"),
      "HEAD:main",
    ]);
    expect(pushed.code).toBe(0);
    const lines = pushed.output.split("\n");
    const at = (text: string) =>
      lines.findIndex((line) => line.startsWith(`remote: ${text}`));
    expect(at("Building Shouter version 1.")).toBeGreaterThan(-1);
    expect(at("$ npm install")).toBeGreaterThan(at("Building Shouter"));
    expect(at("added 2 packages")).toBeGreaterThan(at("$ npm install"));
    expect(at("$ node build.mjs")).toBeGreaterThan(at("added 2 packages"));
    expect(at("made the page and the catalog of version 1")).toBeGreaterThan(
      at("$ node build.mjs"),
    );
    expect(at("Shouter version 1 is live.")).toBeGreaterThan(
      at("made the page and the catalog"),
    );
    // The backend imports what npm installed; the page and the catalog are the build's.
    const called = await hello(platform, owner, workspace);
    expect(called.status).toBe(200);
    expect(called.body).toEqual({ version: "1", said: "HELLO!" });
    expect(
      await (await fetch(`${platform.url}/apps/shouter/`)).text(),
    ).toContain("<h1>Shouter 1</h1>");
    const app = await listed(platform, owner, workspace, "shouter");
    expect(app.live).toBe(1);
    expect(app.versions[0]).toMatchObject({
      n: 1,
      source: "git",
      state: "ready",
    });
    expect(app.versions[0].build).toContain("$ npm install");
    expect(app.versions[0].build).toContain(
      "made the page and the catalog of version 1",
    );
    // Built in the version's own folder, never in the repository.
    const version = join(platform.dataDir, "versions", "shouter", "1");
    expect(existsSync(join(version, "node_modules", "shout"))).toBe(true);
    expect(existsSync(join(version, "dist", "index.html"))).toBe(true);
    const tree = execFileSync(
      "git",
      [
        "--git-dir",
        join(platform.dataDir, "git", "shouter.git"),
        "ls-tree",
        "-r",
        "--name-only",
        "main",
      ],
      { encoding: "utf8" },
    );
    expect(tree).not.toContain("node_modules");
    expect(tree).not.toContain("dist/");
  });

  test("uploaded on the Apps page and sent to the raw route: built and live, the same files already live, and the page asked for lines hears the build", async () => {
    const { platform, ada, workspace, owner } = await start();
    const first = await ada.call("POST", "/shell/apps", builtArchive());
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      app: "shouter",
      version: 1,
      message: "Shouter version 1 is live.",
    });
    expect((await hello(platform, owner, workspace)).body).toEqual({
      version: "1",
      said: "HELLO!",
    });
    // The same files are the same version: nothing is built.
    const same = await ada.call("POST", "/shell/apps", builtArchive());
    expect(same.body.message).toBe(
      "Shouter version 1 is already live with these files.",
    );
    expect(buildsBegun(platform)).toBe(1);

    const lines = await uploadLines(ada, builtArchive({ version: "2" }));
    expect(lines.status).toBe(200);
    expect(lines.type).toContain("application/x-ndjson");
    expect(lines.said[0]).toBe("Building Shouter version 2.");
    expect(lines.said).toContain("$ npm install");
    expect(lines.said).toContain("made the page and the catalog of version 2");
    expect(lines.said.at(-1)).toBe("Shouter version 2 is built.");
    expect(lines.end).toEqual({
      done: {
        app: "shouter",
        version: 2,
        message: "Shouter version 2 is live.",
      },
    });

    const raw = await rawInstall(
      platform,
      owner,
      workspace,
      builtArchive({ version: "3" }),
    );
    expect(raw.status).toBe(200);
    expect(raw.body).toEqual({
      app: "shouter",
      version: 3,
      message: "Shouter version 3 is live.",
    });
    expect((await hello(platform, owner, workspace)).body).toEqual({
      version: "3",
      said: "HELLO!",
    });
    const app = await listed(platform, owner, workspace, "shouter");
    expect(
      app.versions.map((version: { n: number; state: string }) => [
        version.n,
        version.state,
      ]),
    ).toEqual([
      [3, "ready"],
      [2, "ready"],
      [1, "ready"],
    ]);
    for (const version of app.versions)
      expect(version.build).toContain("added 2 packages");
  });

  test("a build that fails is refused with the end of what it printed; the live version answers all the while, and nothing of the new one is left", async () => {
    const { platform, ada, workspace, owner } = await start();
    expect((await ada.call("POST", "/shell/apps", builtArchive())).status).toBe(
      200,
    );
    const failing = builtArchive({
      version: "2",
      build: ["npm install", "node build.mjs", "node fail.mjs"],
      files: {
        "fail.mjs": `for (let i = 1; i <= 50; i++) {
  console.log(\`line \${i}\`);
  await new Promise((resolve) => setTimeout(resolve, 30));
}
console.error("the disk is on fire");
process.exit(3);
`,
      },
    });
    let calls = 0;
    let building = true;
    const answering = (async () => {
      while (building) {
        const called = await hello(platform, owner, workspace);
        expect(called.status).toBe(200);
        expect(called.body.version).toBe("1");
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    const refused = await ada.call("POST", "/shell/apps", failing);
    building = false;
    await answering;
    expect(calls).toBeGreaterThan(5);
    expect(refused.status).toBe(422);
    expect(refused.body.error.name).toBe("BuildFailed");
    const message = refused.body.error.message as string;
    expect(
      message.startsWith(
        'Shouter version 2 was not built: "node fail.mjs" exited with code 3. Version 1 is still live. It printed:\n',
      ),
    ).toBe(true);
    // Its end: the last 40 lines.
    expect(message).toContain("line 50\nthe disk is on fire");
    expect(message).not.toContain("line 11\n");
    expect(message.split("\n").length).toBe(41);
    // Recorded refused, with all it printed kept; its files are gone, and only version 1's left.
    const app = await listed(platform, owner, workspace, "shouter");
    expect(app.live).toBe(1);
    expect(app.versions[0]).toMatchObject({
      n: 2,
      state: "refused",
      output:
        'Shouter version 2 was not built: "node fail.mjs" exited with code 3. Version 1 is still live.',
    });
    expect(app.versions[0].build).toContain("line 1\n");
    expect(app.versions[0].build).toContain("$ npm install");
    expect(versionFolders(platform, "shouter")).toEqual({
      versions: ["1"],
      incoming: [],
    });
    expect((await hello(platform, owner, workspace)).body.version).toBe("1");
  });

  test("an app with no build, whose package.json names dependencies and has no node_modules, is refused with how to have the box build it", async () => {
    const { platform, ada, workspace, owner } = await start();
    const refused = await ada.call(
      "POST",
      "/shell/apps",
      builtArchive({
        manifest: { build: undefined, frontend: undefined, api: undefined },
      }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe(
      'package.json: it names dependencies (shout), and there is no node_modules beside it. Have the box install them: add "build": ["npm install"] to app.json (["npm ci"] with a package-lock.json). Or send node_modules with it.',
    );
    expect(await listed(platform, owner, workspace, "shouter")).toBeUndefined();
    expect(buildsBegun(platform)).toBe(0);
    // A build that installs nothing is told to.
    const unbuilt = await ada.call(
      "POST",
      "/shell/apps",
      builtArchive({
        build: ["node build.mjs"],
        manifest: { frontend: undefined },
      }),
    );
    expect(unbuilt.status).toBe(422);
    expect(unbuilt.body.error.message).toContain(
      "Cannot find package 'pagekit'",
    );
    const noModules = await ada.call(
      "POST",
      "/shell/apps",
      builtArchive({
        version: "3",
        build: ["node --version"],
        manifest: { frontend: undefined, api: undefined },
      }),
    );
    expect(noModules.status).toBe(400);
    expect(noModules.body.error.message).toBe(
      'package.json: it names dependencies (shout), and its build left no node_modules beside it. Install them in the build: "npm install" (or "npm ci" with a package-lock.json) among its commands.',
    );
  });

  test("a build past its time is stopped with every process it started, and refused", async () => {
    const { platform, ada } = await start({ BB_BOX_BUILD_SECONDS: "3" });
    const pids = join(tempDir("pids"), "pids");
    const refused = await ada.call(
      "POST",
      "/shell/apps",
      builtArchive({
        build: [`node stay.mjs ${pids}`],
        files: { "stay.mjs": stayingScript },
      }),
    );
    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({ name: "BuildFailed" });
    expect(refused.body.error.message).toBe(
      `Shouter version 1 was not built: "node stay.mjs ${pids}" was still running when the build's 3 seconds were up: it was stopped, with everything it started. Shouter is not installed. It printed:\n$ node stay.mjs ${pids}\nstaying, with a child`,
    );
    const [script, child] = readFileSync(pids, "utf8")
      .trim()
      .split(" ")
      .map(Number);
    // Gone by the time it is said: the answer waits for them.
    expect(alive(script!)).toBe(false);
    expect(alive(child!)).toBe(false);
    expect(versionFolders(platform, "shouter")).toEqual({
      versions: [],
      incoming: [],
    });
  });

  test("the platform stopping mid-build stops it, with every process it started; killed, it leaves none either, and its next start records the version refused", async () => {
    const pidsDir = tempDir("pids");
    const staying = (name: string) =>
      builtArchive({
        build: [`node stay.mjs ${join(pidsDir, name)}`],
        files: { "stay.mjs": stayingScript },
      });
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      const { platform, ada } = await start();
      const answer = ada
        .call("POST", "/shell/apps", staying(signal))
        .catch(() => undefined);
      const [script, child] = await stayingPids(join(pidsDir, signal));
      expect(alive(script!) && alive(child!)).toBe(true);
      await platform.stop(signal);
      await waitUntil(() => !alive(script!) && !alive(child!), 10_000);
      const answered = await answer;
      if (signal === "SIGTERM") {
        // It answered before it closed.
        expect(answered?.status).toBe(422);
        expect(answered?.body.error.message).toContain(
          "Shouter version 1 was not built: bb box was stopping.",
        );
      }
      const again = await startPlatform({
        dataDir: platform.dataDir,
        apps: appsDir(fixture("apps", "everywhere")),
      });
      await again.waitFor(/\[everywhere\] ready on/);
      const db = new DatabaseSync(join(again.dataDir, "platform.sqlite"), {
        readOnly: true,
      });
      const row = db
        .prepare("select state, output from versions where app = 'shouter'")
        .get() as { state: string; output: string };
      db.close();
      expect(row.state).toBe("refused");
      expect(row.output).toContain(
        signal === "SIGTERM"
          ? "bb box was stopping."
          : "bb box stopped while it was being built.",
      );
      expect(versionFolders(again, "shouter")).toEqual({
        versions: [],
        incoming: [],
      });
      await again.stop();
    }
  });

  test("the build's environment is made for it: none of the platform's secrets, node and npm beside the platform's Node first, a home and a cache in the data folder, devDependencies installed", async () => {
    const { platform, ada, owner, workspace } = await start({
      ANTHROPIC_API_KEY: "sk-ant-not-for-builds",
      DOCODE_SECRET: "docode-not-for-builds",
      BB_EVERYWHERE_SECRET: "an-app-variable",
      BB_BOX_GITHUB_CLIENT_ID: "Iv1.not-for-builds",
      BB_BOX_GITHUB_CLIENT_SECRET: "github-secret-not-for-builds",
      NODE_ENV: "production",
      npm_config_omit: "dev",
      npm_config_production: "true",
    });
    const installed = await ada.call(
      "POST",
      "/shell/apps",
      builtArchive({
        build: ["npm install", "node build.mjs", "node env.mjs"],
        files: {
          "env.mjs": `import { execSync } from "node:child_process";
console.log("ENV " + JSON.stringify(process.env));
console.log("NPM " + execSync("command -v npm", { encoding: "utf8" }).trim());
console.log("NODE " + process.execPath);
`,
        },
      }),
    );
    // pagekit, a devDependency, was installed: the page was made with it.
    expect(installed.status).toBe(200);
    const build = (await listed(platform, owner, workspace, "shouter"))
      .versions[0].build as string;
    const line = (prefix: string) =>
      build
        .split("\n")
        .find((text) => text.startsWith(prefix))!
        .slice(prefix.length);
    const env = JSON.parse(line("ENV ")) as Record<string, string>;
    const names = Object.keys(env);
    for (const value of [
      "sk-ant-not-for-builds",
      "docode-not-for-builds",
      "an-app-variable",
      "Iv1.not-for-builds",
      "github-secret-not-for-builds",
    ])
      expect(JSON.stringify(env)).not.toContain(value);
    expect(names.filter((name) => name.startsWith("BB_"))).toEqual([]);
    expect(names).not.toContain("NODE_ENV");
    expect(names).not.toContain("npm_config_omit");
    expect(names).not.toContain("npm_config_production");
    expect(env["HOME"]).toBe(join(platform.dataDir, "builds", "home"));
    expect(env["npm_config_cache"]).toBe(
      join(platform.dataDir, "builds", "cache"),
    );
    const nodeDir = dirname(line("NODE "));
    expect(env["PATH"]!.split(":")[0]).toBe(nodeDir);
    expect(line("NPM ")).toBe(join(nodeDir, "npm"));
    expect(nodeDir).toBe(dirname(process.execPath));
  });

  test("going back runs what was built then, without building; installing again from the repository builds anew", async () => {
    const { platform, workspace, owner, git } = await start();
    const dir = await committed(git, builtApp());
    const push = () =>
      git.ok(dir, [
        ...git.auth(owner),
        "push",
        repo(platform, "shouter"),
        "HEAD:main",
      ]);
    await push();
    execFileSync("sh", ["-c", "echo 2 > version.txt"], { cwd: dir });
    await git.ok(dir, ["commit", "-qam", "Two"]);
    await push();
    expect(buildsBegun(platform)).toBe(2);
    const back = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.bb.box/apps.makeLive`,
      { app: "shouter", version: 1 },
    );
    expect(back.body).toEqual({
      app: "shouter",
      version: 1,
      message: "Shouter version 1 is live.",
    });
    expect(buildsBegun(platform)).toBe(2);
    expect((await hello(platform, owner, workspace)).body).toEqual({
      version: "1",
      said: "HELLO!",
    });

    const removed = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.bb.box/apps.remove`,
      { app: "shouter", with: [] },
    );
    expect(removed.status).toBe(200);
    const again = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.bb.box/apps.installAgain`,
      { app: "shouter" },
    );
    expect(again.body).toEqual({
      app: "shouter",
      version: 3,
      message: "Shouter version 3 is live.",
    });
    expect(buildsBegun(platform)).toBe(3);
    expect((await hello(platform, owner, workspace)).body).toEqual({
      version: "2",
      said: "HELLO!",
    });
    const app = await listed(platform, owner, workspace, "shouter");
    expect(app.versions[0].build).toContain(
      "made the page and the catalog of version 2",
    );
  });

  test("install again over MCP whose build fails is a tool error with the end of what it printed", async () => {
    const { platform, workspace, owner, git } = await start();
    // The build fails once a file is in its home: the same commit, built again, then fails.
    const dir = await committed(
      git,
      builtApp({
        build: ["npm install", "node build.mjs", "node gate.mjs"],
        files: {
          "gate.mjs": `import { existsSync } from "node:fs";
if (existsSync(process.env.HOME + "/closed")) {
  console.log("the gate is closed");
  process.exit(4);
}
`,
        },
      }),
    );
    await git.ok(dir, [
      ...git.auth(owner),
      "push",
      repo(platform, "shouter"),
      "HEAD:main",
    ]);
    const removed = await withToken(
      platform,
      owner,
      `/api/w/${workspace}/app.bb.box/apps.remove`,
      { app: "shouter", with: [] },
    );
    expect(removed.status).toBe(200);
    const home = join(platform.dataDir, "builds", "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "closed"), "");

    const client = new Client({ name: "bb-box-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${platform.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${owner}` } },
      }),
    );
    try {
      const described = (await client.callTool({
        name: "describe_api",
        arguments: { api: "app.bb.box", operation: "apps.installAgain" },
      })) as { structuredContent: any };
      expect(JSON.stringify(described.structuredContent)).toContain(
        "BuildFailed",
      );
      const refused = (await client.callTool({
        name: "call_operation",
        arguments: {
          api: "app.bb.box",
          operation: "apps.installAgain",
          input: { app: "shouter" },
        },
      })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
        structuredContent: any;
      };
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent.error.name).toBe("BuildFailed");
      expect(refused.content[0]!.text).toBe(
        'BuildFailed: Shouter version 2 was not built: "node gate.mjs" exited with code 4. Shouter is not installed. It printed:\n' +
          refused.structuredContent.error.message.split("It printed:\n")[1],
      );
      expect(refused.content[0]!.text).toContain(
        "$ node gate.mjs\nthe gate is closed",
      );
    } finally {
      await client.close();
    }
    const app = await listed(platform, owner, workspace, "shouter");
    expect(app.live).toBe(null);
    expect(app.versions[0]).toMatchObject({ n: 2, state: "refused" });
  });

  test("a member's push is refused before anything is built", async () => {
    const { platform, bea, workspace, git } = await start();
    const member = await agentToken(platform, bea, workspace, "thread th_bea");
    const dir = await committed(git, builtApp());
    const pushed = await git.run(dir, [
      ...git.auth(member),
      "push",
      repo(platform, "shouter"),
      "HEAD:main",
    ]);
    expect(pushed.code).not.toBe(0);
    expect(pushed.output).toContain(
      'remote: Only the owner has "Install and remove apps", and Bea is not the owner.',
    );
    expect(buildsBegun(platform)).toBe(0);
    expect(existsSync(join(platform.dataDir, "versions", "shouter"))).toBe(
      false,
    );
  });

  test("a second install of the same app waits for the first's build, and is told so; another app's build runs meanwhile", async () => {
    const { platform, ada, owner, workspace } = await start();
    const slow = (version: string, id = "shouter", name = "Shouter") =>
      builtArchive({
        id,
        name,
        version,
        build: [
          "npm install",
          "node build.mjs",
          'node -e "setTimeout(() => {}, 1500)"',
        ],
      });
    const first = uploadLines(ada, slow("1"));
    await platform.waitFor(
      /\[shouter build\] Building Shouter version 1\./,
      60_000,
    );
    const second = uploadLines(ada, slow("2"));
    const other = uploadLines(ada, slow("1", "yeller", "Yeller"));
    // The other app is built beside the first, not after it.
    await platform.waitFor(
      /\[yeller build\] Building Yeller version 1\./,
      60_000,
    );
    expect(platform.output()).not.toContain("Shouter version 1 is live.");
    const [one, two, three] = await Promise.all([first, second, other]);
    expect(one.end).toEqual({
      done: {
        app: "shouter",
        version: 1,
        message: "Shouter version 1 is live.",
      },
    });
    expect(two.said[0]).toBe(
      "Another install of Shouter is under way: this one waits its turn.",
    );
    expect(two.said[1]).toBe("Building Shouter version 2.");
    expect(two.end).toEqual({
      done: {
        app: "shouter",
        version: 2,
        message: "Shouter version 2 is live.",
      },
    });
    expect(three.end.done.message).toBe("Yeller version 1 is live.");
    expect((await hello(platform, owner, workspace)).body.version).toBe("2");
  });

  test("a push whose build prints nothing for longer than a proxy waits on a silent connection still goes live: git keeps the connection alive", async () => {
    // A proxy in front that cuts a connection on which nothing has passed for 7 seconds.
    let target = 0;
    const cut: string[] = [];
    const proxy = createServer((client: Socket) => {
      const upstream = connect(target, "127.0.0.1");
      let quiet: NodeJS.Timeout | undefined;
      const heard = () => {
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          cut.push("cut");
          client.destroy();
          upstream.destroy();
        }, 7000);
      };
      heard();
      client.on("data", heard);
      upstream.on("data", heard);
      client.pipe(upstream);
      upstream.pipe(client);
      const end = () => {
        clearTimeout(quiet);
        client.destroy();
        upstream.destroy();
      };
      client.on("close", end);
      upstream.on("close", end);
      client.on("error", end);
      upstream.on("error", end);
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as { port: number }).port;
    try {
      const { platform, owner, git } = await start({
        BB_BOX_HOSTS: `127.0.0.1:${proxyPort}`,
      });
      target = platform.port;
      const dir = await committed(
        git,
        builtApp({
          build: [
            "npm install",
            "node build.mjs",
            'node -e "setTimeout(() => {}, 15000)"',
          ],
        }),
      );
      const pushed = await git.run(dir, [
        ...git.auth(owner),
        "push",
        `http://127.0.0.1:${proxyPort}/git/shouter.git`,
        "HEAD:main",
      ]);
      expect(pushed.output).toContain("remote: Shouter version 1 is live.");
      expect(pushed.code).toBe(0);
      expect(cut).toEqual([]);
    } finally {
      proxy.close();
    }
  });

  test("a pusher who goes away mid-build calls it off: every process of it stops, nothing goes live, and nothing of it is left", async () => {
    const { platform, owner, workspace, git } = await start();
    const pids = join(tempDir("pids"), "pids");
    const dir = await committed(
      git,
      builtApp({
        build: [`node stay.mjs ${pids}`],
        files: { "stay.mjs": stayingScript },
      }),
    );
    const pusher = spawn(
      "git",
      [...git.auth(owner), "push", repo(platform, "shouter"), "HEAD:main"],
      { cwd: dir, env: git.env, stdio: "ignore", detached: true },
    );
    const [script, child] = await stayingPids(pids);
    // Ctrl-C, as a person stops a push.
    process.kill(-pusher.pid!, "SIGINT");
    await waitUntil(() => !alive(script!) && !alive(child!), 30_000);
    // The app is never listed (it was never live), so its record is read where it is kept.
    const row = () => {
      const db = new DatabaseSync(join(platform.dataDir, "platform.sqlite"), {
        readOnly: true,
      });
      try {
        return db
          .prepare("select state, output from versions where app = 'shouter'")
          .get() as { state: string; output: string } | undefined;
      } finally {
        db.close();
      }
    };
    await waitUntil(() => row()?.state === "refused", 30_000);
    expect(row()).toEqual({
      state: "refused",
      output:
        "Shouter version 1 was not built: whoever sent it went away first.",
    });
    expect(versionFolders(platform, "shouter")).toEqual({
      versions: [],
      incoming: [],
    });
    expect(await listed(platform, owner, workspace, "shouter")).toBeUndefined();
  });
});
