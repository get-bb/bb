/**
 * The packed package, installed with npm in an empty folder outside the repository and started
 * with its one command. Run by `pnpm check:package`, which sets `BB_NEXT_PACKAGE_DIR`; the
 * two-person scenario in three browsers is the Agents UI's own browser test, run against the same
 * install.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, test } from "vitest";
import {
  alive,
  appsDir,
  cleanUp,
  packageDir,
  packageName,
  Person,
  portBase,
  startPlatform,
  tempDir,
  waitUntil,
} from "../../platform/test/platform.ts";

if (packageDir === undefined) throw new Error("Run these with pnpm check:package.");
const installed = packageDir;
/** These tests' own platform port; startPlatform's random blocks are below it. */
const port = portBase + 24;
const echo = { ANTHROPIC_API_KEY: "" };

afterAll(cleanUp);

/** The one command, run to its end. */
const run = (args: string[], env: Record<string, string> = {}, path = process.env["PATH"]) => {
  const result = spawnSync("npx", [packageName, ...args], {
    cwd: installed,
    env: { ...process.env, ...echo, PATH: path, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
};

const childrenOf = (pid: number): number[] => {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap((task) =>
      readFileSync(`/proc/${pid}/task/${task}/children`, "utf8")
        .split(" ")
        .filter((child) => child !== "")
        .map(Number),
    );
  } catch {
    return [];
  }
};
/** A process and everything below it, read from /proc. */
const tree = (pid: number): number[] => [pid, ...childrenOf(pid).flatMap(tree)];

const free = (at: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(at, "127.0.0.1", () => server.close(() => resolve(true)));
  });

describe("the install", () => {
  test("is one package: no dependencies, no install scripts, no native or WebAssembly files", () => {
    const modules = join(installed, "node_modules");
    const packages: string[] = [];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === "package.json") packages.push(path.slice(modules.length + 1));
        else files.push(path.slice(modules.length + 1));
      }
    };
    walk(modules);
    expect(packages).toEqual([`${packageName}/package.json`]);
    // WebAssembly a page loads in the browser (Do Code's terminal) is the page's, not Node's.
    const page = new RegExp(`^${packageName}/apps/[^/]+/dist/`);
    expect(
      files.filter(
        (path) =>
          /\.node$|(^|\/)binding\.gyp$/.test(path) || (path.endsWith(".wasm") && !page.test(path)),
      ),
    ).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(modules, packageName, "package.json"), "utf8"));
    expect(manifest.dependencies).toBeUndefined();
    expect(manifest.scripts).toBeUndefined();
    expect(manifest.private).toBe(true);
  });
});

describe("the command", () => {
  test("--help and --version", () => {
    const help = run(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain(`Usage: ${packageName} [--port <n>]`);
    expect(help.out).toContain("BB_NEXT_DATA");
    const version = run(["--version"]);
    expect(version.code).toBe(0);
    const manifest = JSON.parse(
      readFileSync(join(installed, "node_modules", packageName, "package.json"), "utf8"),
    );
    expect(version.out).toBe(`${manifest.version}\n`);
    const bare = run(["--port"]);
    expect(bare.code).toBe(2);
    expect(bare.err).toBe("--port needs a number, as in --port 4500.\n");
    const wrong = run(["--prot", "5"]);
    expect(wrong.code).toBe(2);
    expect(wrong.err).toBe(`${packageName} does not take "--prot". See ${packageName} --help.\n`);
  });

  // Any Node older than 24 on this machine (nvm's folder); skipped where there is none.
  const nvm = join(homedir(), ".nvm/versions/node");
  const older = (() => {
    try {
      return readdirSync(nvm)
        .filter((version) => Number(version.slice(1).split(".")[0]) < 24)
        .map((version) => join(nvm, version, "bin"))
        .filter((bin) => statSync(join(bin, "node")).isFile())[0];
    } catch {
      return undefined;
    }
  })();
  test.skipIf(older === undefined)("an older Node is told it needs Node 24", () => {
    const result = run(["--version"], {}, `${older}:${process.env["PATH"]}`);
    expect(result.code).toBe(1);
    expect(result.err).toMatch(
      new RegExp(`^${packageName} needs Node 24 or newer, and this is Node 2[0-3]\\.`),
    );
  });

  test("a port that is taken is one sentence and exit code 1", async () => {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(port, "127.0.0.1", resolve));
    try {
      const data = tempDir("taken");
      // --port=<n> is --port <n>.
      const result = run([`--port=${port}`], { BB_NEXT_DATA: data });
      expect(result.code).toBe(1);
      expect(result.err).toBe(
        `Port ${port} is in use by another program. ` +
          `Start with --port <n> (or PORT=<n>) to use another.\n`,
      );
      expect(result.out).toBe("");
      // Nothing was started: no data was written.
      expect(readdirSync(data)).toEqual([]);
    } finally {
      holder.close();
    }
  });

  test("Agents data of another layout is refused with what to do, and left as it was", () => {
    const data = tempDir("old");
    const folder = join(data, "apps", "agents");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "agents.sqlite");
    const db = new DatabaseSync(file);
    db.exec(firstLayout);
    db.exec("insert into requests values ('m', 'threads.create', 'r', 'x')");
    db.close();
    const before = readFileSync(file);
    const result = run(["--port", String(port)], { BB_NEXT_DATA: data });
    expect(result.code).toBe(1);
    expect(result.err).toBe(
      `The Agents data in ${folder} was written by another version of ${packageName}, which ` +
        `this one cannot read. Delete that folder to start Agents again with no threads ` +
        `(accounts and members are kept), or set BB_NEXT_DATA to another folder.\n`,
    );
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(data)).toEqual(["apps"]);

    // The bundled Agents, put in another apps folder, is still the bundled Agents.
    const linked = tempDir("linked");
    symlinkSync(
      join(installed, "node_modules", packageName, "apps", "agents"),
      join(linked, "agents"),
    );
    expect(run(["--port", String(port)], { BB_NEXT_DATA: data, BB_NEXT_APPS: linked }).code).toBe(
      1,
    );
  });

  test("a data folder it cannot use is one sentence naming the file, and exit code 1", () => {
    const refused = (data: string, sentence: string | RegExp) => {
      const result = run(["--port", String(port)], { BB_NEXT_DATA: data });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      // One line: no stack.
      expect(result.err.split("\n")).toHaveLength(2);
      if (typeof sentence === "string") expect(result.err).toBe(`${sentence}\n`);
      else expect(result.err).toMatch(sentence);
    };
    const garbage = "this is not a database, it is a line of text ".repeat(100);
    const rest = "Move it away to start with no accounts, or set BB_NEXT_DATA to another folder.";

    const notAFolder = join(tempDir("file"), "data");
    writeFileSync(notAFolder, "x");
    refused(
      notAFolder,
      `${notAFolder} is a file, not a folder. Move it away, or set BB_NEXT_DATA to another folder.`,
    );

    const readOnly = tempDir("read-only");
    chmodSync(readOnly, 0o555);
    try {
      refused(
        readOnly,
        `${readOnly} cannot be written to (EACCES). Make it writable, or set BB_NEXT_DATA to ` +
          `another folder.`,
      );
    } finally {
      chmodSync(readOnly, 0o700);
    }

    const notADatabase = tempDir("garbage");
    writeFileSync(join(notADatabase, "platform.sqlite"), garbage);
    refused(
      notADatabase,
      `${join(notADatabase, "platform.sqlite")} cannot be used (file is not a database). ${rest}`,
    );

    // A real database cut short.
    const damaged = tempDir("damaged");
    const file = join(damaged, "platform.sqlite");
    const db = new DatabaseSync(file);
    db.exec("create table t (x text); create table u (y text);");
    for (let i = 0; i < 200; i++) db.exec(`insert into t values ('${"y".repeat(200)}')`);
    db.close();
    truncateSync(file, 8192);
    refused(
      damaged,
      new RegExp(`^${file} cannot be used \\(database disk image is malformed\\)\\. `),
    );

    const agents = tempDir("agents-garbage");
    mkdirSync(join(agents, "apps", "agents"), { recursive: true });
    writeFileSync(join(agents, "apps", "agents", "agents.sqlite"), garbage);
    refused(
      agents,
      `${join(agents, "apps", "agents", "agents.sqlite")} cannot be used (file is not a ` +
        `database). Move it away to start Agents again with no threads (accounts and members ` +
        `are kept), or set BB_NEXT_DATA to another folder.`,
    );

    const key = tempDir("key");
    writeFileSync(join(key, "signing-key.json"), "{");
    refused(
      key,
      `${join(key, "signing-key.json")} cannot be read as a signing key. Move it away to make a new one.`,
    );
  });

  test("with BB_NEXT_APPS holding other apps, the bundled Agents' data is not checked", async () => {
    const data = tempDir("other-apps");
    mkdirSync(join(data, "apps", "agents"), { recursive: true });
    const db = new DatabaseSync(join(data, "apps", "agents", "agents.sqlite"));
    db.exec(firstLayout);
    db.close();
    const platform = await startPlatform({ dataDir: data, apps: appsDir(), port, env: echo });
    expect(platform.output()).toContain("bb next platform at");
    await platform.stop("SIGINT");
  });

  test("one data folder, one platform: a second is refused while the first runs", async () => {
    const data = tempDir("twice");
    const first = await startPlatform({ dataDir: data, port, env: echo });
    await first.waitFor(/\[agents\] ready/);
    const lock = JSON.parse(readFileSync(join(data, "platform.lock"), "utf8"));
    expect(tree(first.child.pid!)).toContain(lock.pid);
    expect(lock.port).toBe(port);

    const second = run(["--port", String(port + 5)], { BB_NEXT_DATA: data });
    expect(second.code).toBe(1);
    expect(second.err).toBe(
      `Another bb next is already using ${data}, on port ${port} (process ${lock.pid}): ` +
        `open that one, or set BB_NEXT_DATA to another folder.\n`,
    );
    expect(second.out).toBe("");
    // The first carries on, and still holds the folder; its setup link still works (a second
    // copy used to write a new setup token over it).
    expect(
      (await new Person(first.url).signUp("Ada", "ada@example.com", { setup: first.setupToken! }))
        .status,
    ).toBe(200);
    expect(JSON.parse(readFileSync(join(data, "platform.lock"), "utf8")).pid).toBe(lock.pid);

    // Freed when it stops; then the folder is anyone's.
    await first.stop("SIGINT");
    expect(existsSync(join(data, "platform.lock"))).toBe(false);
    const again = await startPlatform({ dataDir: data, port, env: echo });
    await again.stop("SIGINT");
  });

  test("a lock left by a platform that is gone is taken over", async () => {
    const data = tempDir("stale");
    const lock = join(data, "platform.lock");
    // A process id nothing has, and then a live one that is not a platform (as after a restart
    // of the computer): nothing answers on its port, and the lock is old.
    for (const pid of [2 ** 22 + 1, process.pid]) {
      writeFileSync(lock, JSON.stringify({ pid, port: port + 5 }));
      const old = new Date(Date.now() - 10 * 60 * 1000);
      utimesSync(lock, old, old);
      const platform = await startPlatform({ dataDir: data, port, env: echo });
      expect(JSON.parse(readFileSync(lock, "utf8")).pid).not.toBe(pid);
      await platform.stop("SIGINT");
      expect(existsSync(lock)).toBe(false);
    }
  });
});

describe("stopping", () => {
  for (const [how, signal] of [
    ["Ctrl-C", "SIGINT"],
    ["closing the terminal", "SIGHUP"],
  ] as const) {
    test(`${how} stops the platform and every backend, frees the ports, and it starts again on the same data`, async () => {
      const data = tempDir("stop");
      const first = await startPlatform({ dataDir: data, port, env: echo });
      const backendPort = Number(
        (await first.waitFor(/\[agents\] ready on 127\.0\.0\.1:(\d+)/))[1],
      );
      expect(first.setupToken).toBeDefined();
      const ada = new Person(first.url);
      expect(
        (await ada.signUp("Ada", "ada@example.com", { setup: first.setupToken! })).status,
      ).toBe(200);
      const processes = tree(first.child.pid!);
      // npx, its shell, the platform, the supervisor, the backend's shell and the backend.
      expect(processes.length).toBeGreaterThanOrEqual(5);
      await first.stop(signal);
      await waitUntil(() => !processes.some(alive), 10_000);
      expect(await free(port)).toBe(true);
      expect(await free(backendPort)).toBe(true);
      expect(existsSync(join(data, "platform.lock"))).toBe(false);

      const again = await startPlatform({ dataDir: data, port, env: echo });
      await again.waitFor(/\[agents\] ready/);
      expect(again.setupToken).toBeUndefined();
      expect(again.output()).not.toContain("/setup/");
      const back = new Person(again.url);
      expect((await back.signIn("ada@example.com")).status).toBe(200);
      expect((await back.call("GET", "/shell/me")).body.me.name).toBe("Ada");
      await again.stop("SIGINT");
    });
  }
});

/** The Agents store as its first version wrote it (b1e451ea76): no requests.input, no marks. */
const firstLayout = `
  create table threads (
    id text primary key, conversation integer not null, title text not null,
    titled integer not null, created_by_id text not null, created_by_name text not null,
    created_at integer not null, updated_at integer not null,
    messages integer not null default 0, pending integer not null default 0
  );
  create table messages (
    id text primary key, thread text not null references threads (id), seq integer not null,
    author_kind text not null, author_id text, author_name text, text text not null,
    state text not null, rev integer not null, created_at integer not null, reply_to text,
    answered integer not null default 1, unique (thread, seq)
  );
  create table requests (
    member text not null, op text not null, request_id text not null, result text not null,
    primary key (member, op, request_id)
  );
`;
