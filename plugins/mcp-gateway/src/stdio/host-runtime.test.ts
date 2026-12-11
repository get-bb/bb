import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { hostDigest } from "./contract.js";
import type { HostLaunch } from "./contract.js";
import { createHostRuntime } from "./host-runtime.js";
import type { HostRuntime, HostRuntimeOptions } from "./host-runtime.js";

const SERVER = fileURLToPath(
  new URL("../testing/fake-stdio-server.mjs", import.meta.url),
);
const HOST = "host_test";

const runtimes: HostRuntime[] = [];
const directories: string[] = [];

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "mcp-stdio-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function runtime(options: Partial<HostRuntimeOptions> = {}): HostRuntime {
  const created = createHostRuntime({
    baseEnv: () => ({ ...process.env, PARENT_SECRET: "from-the-daemon" }),
    resolve: () => null,
    home: tempDir(),
    graceMs: 500,
    ...options,
  });
  runtimes.push(created);
  return created;
}

function launch(
  args: string[] = [SERVER],
  env: string[] = [],
  cwd: string | null = null,
): HostLaunch {
  return { command: process.execPath, args, cwd, env };
}

const spawned: ChildProcess[] = [];
const spawns = channel("child_process");
function record(message: unknown): void {
  if (
    typeof message === "object" &&
    message !== null &&
    "process" in message &&
    message.process instanceof ChildProcess
  ) {
    spawned.push(message.process);
  }
}

beforeAll(() => spawns.subscribe(record));
afterAll(() => spawns.unsubscribe(record));

function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function start(
  host: HostRuntime,
  spec: HostLaunch,
  env: Record<string, string> = {},
  session = "session_1",
): Promise<ChildProcess> {
  const before = spawned.length;
  await host.start({
    session,
    hostId: HOST,
    launch: spec,
    digest: hostDigest(HOST, spec),
    env,
  });
  const child = spawned.at(-1);
  if (spawned.length !== before + 1 || child === undefined) {
    throw new Error("the runtime did not spawn one process");
  }
  return child;
}

function rpc(id: number, method: string, params: unknown = {}): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

async function request(
  host: HostRuntime,
  cursor: { after: number; stderr: string[] },
  id: number,
  method: string,
  params: unknown = {},
): Promise<Record<string, unknown>> {
  await host.write({
    session: "session_1",
    messages: [rpc(id, method, params)],
  });
  for (;;) {
    const read = await host.read({
      session: "session_1",
      after: cursor.after,
      waitMs: 2_000,
    });
    cursor.after = read.next;
    cursor.stderr.push(...read.stderr);
    for (const message of read.messages) {
      const parsed = JSON.parse(message) as Record<string, unknown>;
      if (parsed.id === id) return parsed;
    }
    if (read.exit !== null) throw new Error("exited");
  }
}

const INITIALIZE = {
  protocolVersion: "2025-11-25",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

describe("stdio host runtime", () => {
  it("starts the exact command, relays frames and stops the process group", async () => {
    const host = runtime();
    const child = await start(host, launch([SERVER, "--flag", "two words"]));
    const cursor = { after: 0, stderr: [] as string[] };
    const answer = await request(host, cursor, 1, "initialize", INITIALIZE);
    expect(answer.result).toMatchObject({ serverInfo: { name: "fake-stdio" } });
    expect(cursor.stderr.join("\n")).toContain(
      "fake-stdio started with --flag two words",
    );
    expect(exited(child)).toBe(false);
    await expect(host.stop({ session: "session_1" })).resolves.toEqual({
      stopped: true,
    });
    await until(() => exited(child));
    expect(host.sessions()).toEqual([]);
  });

  it("gives the process only a minimal environment and the approved values", async () => {
    const host = runtime();
    await start(host, launch([SERVER], ["API_KEY"]), { API_KEY: "k-123" });
    const cursor = { after: 0, stderr: [] as string[] };
    await request(host, cursor, 1, "initialize", INITIALIZE);
    const env = async (name: string, id: number) =>
      JSON.stringify(
        (
          await request(host, cursor, id, "tools/call", {
            name: "env",
            arguments: { name },
          })
        ).result,
      );
    expect(await env("API_KEY", 2)).toContain("k-123");
    expect(await env("PARENT_SECRET", 3)).toContain("<unset>");
    expect(await env("PATH", 4)).not.toContain("<unset>");
  });

  it("runs in the approved working directory, or the home directory", async () => {
    const home = tempDir();
    const elsewhere = tempDir();
    const host = runtime({ home });
    await start(host, launch([SERVER], [], elsewhere));
    const cursor = { after: 0, stderr: [] as string[] };
    await request(host, cursor, 1, "initialize", INITIALIZE);
    const answer = await request(host, cursor, 2, "tools/call", {
      name: "cwd",
      arguments: {},
    });
    expect(answer.result).toMatchObject({
      content: [{ type: "text", text: realpathSync(elsewhere) }],
    });
  });

  it("refuses a launch that does not match its digest, environment or file", async () => {
    const host = runtime();
    const spec = launch();
    await expect(
      host.start({
        session: "session_1",
        hostId: HOST,
        launch: { ...spec, args: [SERVER, "--other"] },
        digest: hostDigest(HOST, spec),
        env: {},
      }),
    ).rejects.toThrow(/does not match what was approved/u);
    await expect(
      host.start({
        session: "session_1",
        hostId: "another_host",
        launch: spec,
        digest: hostDigest(HOST, spec),
        env: {},
      }),
    ).rejects.toThrow(/does not match what was approved/u);
    await expect(
      host.start({
        session: "session_1",
        hostId: HOST,
        launch: spec,
        digest: hostDigest(HOST, spec),
        env: { EXTRA: "x" },
      }),
    ).rejects.toThrow(/environment does not match/u);
    const missing = { ...spec, command: "/nonexistent/server" };
    await expect(start(host, missing)).rejects.toThrow(/not an executable/u);
    if (process.platform !== "win32") {
      const notExecutable = join(tempDir(), "server.sh");
      writeFileSync(notExecutable, "#!/bin/sh\n", { mode: 0o644 });
      await expect(
        start(host, { ...spec, command: notExecutable }),
      ).rejects.toThrow(/not an executable/u);
    }
    const noDirectory = { ...spec, cwd: "/nonexistent/directory" };
    await expect(start(host, noDirectory)).rejects.toThrow(/does not exist/u);
    expect(host.sessions()).toEqual([]);
  });

  it("keeps stderr bounded and reports the exit after the last message", async () => {
    const host = runtime({ maxStderrLines: 3 });
    const child = await start(host, launch([SERVER]));
    const cursor = { after: 0, stderr: [] as string[] };
    await request(host, cursor, 1, "initialize", INITIALIZE);
    for (let index = 0; index < 6; index += 1) {
      await host.write({
        session: "session_1",
        messages: [
          rpc(10 + index, "tools/call", {
            name: "complain",
            arguments: { line: `line ${index}` },
          }),
        ],
      });
    }
    await host.write({
      session: "session_1",
      messages: [rpc(99, "tools/call", { name: "crash", arguments: {} })],
    });
    await until(() => exited(child));
    let exit = null;
    const stderr: string[] = [];
    while (exit === null) {
      const read = await host.read({
        session: "session_1",
        after: cursor.after,
        waitMs: 2_000,
      });
      cursor.after = read.next;
      stderr.push(...read.stderr);
      exit = read.exit;
    }
    expect(exit).toEqual({ code: 3, signal: null, error: null });
    expect(stderr.length).toBeLessThanOrEqual(4);
    expect(stderr.at(-1)).toBe("crashing on purpose");
    expect(stderr[0]).toMatch(/earlier lines of output were dropped/u);
  });

  it("refuses a Windows batch file, which only a shell can run", async () => {
    const host = runtime({ platform: "win32" });
    const spec = { ...launch(), command: "C:\\Program Files\\nodejs\\npx.cmd" };
    await expect(start(host, spec)).rejects.toThrow(/only through a shell/u);
    expect(host.sessions()).toEqual([]);
  });

  it("stops a process nobody reads any more", async () => {
    const host = runtime({ leaseMs: 300 });
    const child = await start(host, launch());
    await until(() => exited(child));
    expect(host.sessions()).toEqual([]);
  });

  it("refuses more processes than the machine allows", async () => {
    const host = runtime({ maxProcesses: 1 });
    await start(host, launch());
    await expect(start(host, launch(), {}, "session_2")).rejects.toThrow(
      /already runs 1/u,
    );
  });

  it("kills processes left behind by an earlier worker", async () => {
    const directory = tempDir();
    const pidFile = join(directory, "processes.json");
    const first = createHostRuntime({
      baseEnv: () => process.env,
      resolve: () => null,
      home: directory,
      pidFile,
    });
    const child = await start(first, launch());
    const second = runtime({
      pidFile,
      readIdentity: async () => ({ command: `${process.execPath} ${SERVER}` }),
    });
    await start(second, launch(), {}, "session_2");
    await until(() => exited(child));
    await first.dispose();
  });

  it("resolves a program name on the machine and checks the directory", async () => {
    const home = tempDir();
    const host = runtime({
      home,
      resolve: (command) => (command === "node" ? process.execPath : null),
    });
    await expect(host.resolve({ command: "node", cwd: null })).resolves.toEqual(
      {
        path: process.execPath,
        home,
        cwdExists: true,
        platform: process.platform,
      },
    );
    await expect(
      host.resolve({ command: "missing", cwd: "/nonexistent" }),
    ).resolves.toMatchObject({ path: null, cwdExists: false });
  });
});
