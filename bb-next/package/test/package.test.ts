/**
 * The packed package, installed with npm in an empty folder outside the repository and started
 * with its one command. Run by `pnpm check:package`, which sets `BB_NEXT_PACKAGE_DIR`; the
 * two-person scenario in three browsers is the Agents UI's own browser test, run against the same
 * install.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, test } from "vitest";
import {
  alive,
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
        else files.push(entry.name);
      }
    };
    walk(modules);
    expect(packages).toEqual([`${packageName}/package.json`]);
    expect(files.filter((name) => /\.(node|wasm)$|^binding\.gyp$/.test(name))).toEqual([]);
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
      const result = run(["--port", String(port)], { BB_NEXT_DATA: data });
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
