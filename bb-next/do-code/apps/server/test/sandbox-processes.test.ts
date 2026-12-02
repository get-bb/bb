import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { afterAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

const serverDir = fileURLToPath(new URL("..", import.meta.url));
const daemonPath = fileURLToPath(new URL("../../daemon/dist/daemon.cjs", import.meta.url));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidIn = (file: string) => Number(readFileSync(file, "utf8").trim());

/**
 * A sandbox of the `process` kind is a daemon this server started and whatever that daemon
 * started. None of it may outlive the sandbox being stopped, the deployment being closed, or
 * the server being told to stop: a daemon left behind dials a server that is gone for ever.
 */
describe("the processes of a sandbox that is a daemon on this server", () => {
  const open: SandboxServer[] = [];
  afterAll(async () => {
    for (const at of open) await at.close();
  });

  /**
   * A thread with a sandbox, and in it a command still running in the background and one that
   * a command which has since ended left behind: the daemon runs each in a process group of
   * its own, so neither ends by ending the daemon's group.
   */
  const withWork = async (at: SandboxServer) => {
    const before = new Set(at.homes());
    const threadId = (await newThread(at.bb)).id;
    const left = await callTool(at.bb, threadId, "bash", {
      command: "nohup sleep 600 > /dev/null 2>&1 & echo $! > left.pid",
    });
    expect(left.call.status, String(left.call.output)).toBe("done");
    const job = await callTool(at.bb, threadId, "bash", {
      command: "echo $$ > job.pid; exec sleep 601",
      run_in_background: true,
    });
    expect(job.call.status, String(job.call.output)).toBe("done");
    const home = at.homes().find((one) => !before.has(one))!;
    await expect.poll(() => existsSync(join(home, "job.pid")), { timeout: 10_000 }).toBe(true);
    const pids = {
      daemon: pidIn(`${home}.pid`),
      left: pidIn(join(home, "left.pid")),
      job: pidIn(join(home, "job.pid")),
    };
    expect(alive(pids.daemon)).toBe(true);
    expect(alive(pids.left)).toBe(true);
    expect(alive(pids.job)).toBe(true);
    return { threadId, home, pids };
  };

  it("ends the daemon and what it started when the deployment closes, and keeps the directory", async () => {
    const at = await sandboxServer();
    open.push(at);
    const { home, pids } = await withWork(at);
    const other = await withWork(at);

    await at.close();
    // Gone by the time it has closed, not some time after.
    expect(alive(pids.daemon)).toBe(false);
    expect(alive(pids.left)).toBe(false);
    expect(alive(pids.job)).toBe(false);
    expect(Object.values(other.pids).map(alive)).toEqual([false, false, false]);
    expect(existsSync(home)).toBe(true);
    expect(existsSync(`${home}.pid`)).toBe(false);
  }, 120_000);

  it("ends them when a sandbox is stopped the ordinary way, and leaves the others running", async () => {
    const at = await sandboxServer();
    open.push(at);
    const { threadId, home, pids } = await withWork(at);
    const other = await withWork(at);
    const { resources } = await at.bb.api<{ resources: { kind: string; title: string }[] }>(
      "sawyer",
      "GET",
      `/api/v1/resources/${threadId}`,
    );
    const sandbox = resources.find((one) => one.kind === "machine")!.title;

    const released = await callTool(at.bb, threadId, "machines", {
      action: "release",
      name: sandbox,
    });
    expect(released.call.output).toContain(`Stopped ${sandbox}`);
    expect(alive(pids.daemon)).toBe(false);
    expect(alive(pids.left)).toBe(false);
    expect(alive(pids.job)).toBe(false);
    expect(existsSync(home)).toBe(true);
    expect(Object.values(other.pids).map(alive)).toEqual([true, true, true]);

    await at.close();
    expect(Object.values(other.pids).map(alive)).toEqual([false, false, false]);
  }, 120_000);
});

describe("a server that is told to stop", () => {
  let server: ChildProcess | undefined;
  let scratch = "";
  afterAll(() => {
    // Only if the test failed before the server ended: its way out ends its daemons too.
    if (server !== undefined && server.exitCode === null && server.signalCode === null) {
      server.kill("SIGTERM");
    }
    if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
  });

  it("ends its sandboxes' daemons before it exits, and exits promptly", async () => {
    scratch = mkdtempSync(join(tmpdir(), "docode-signalled-"));
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const found = (probe.address() as { port: number }).port;
        probe.close(() => resolve(found));
      });
    });
    const origin = `http://127.0.0.1:${port}`;
    const { OPENROUTER_API_KEY: _key, ...env } = process.env;
    // The Node entry, started as the browser tests start it.
    server = spawn(
      process.execPath,
      ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/node.ts"],
      {
        cwd: serverDir,
        env: {
          ...env,
          PORT: String(port),
          HOST: "127.0.0.1",
          DOCODE_DATA_DIR: join(scratch, "data"),
          DOCODE_SIGNUP: "open",
          DOCODE_BASE_URL: origin,
          DOCODE_SANDBOX_KINDS: "just-bash,process",
          DOCODE_DAEMON_PATH: daemonPath,
        },
        stdio: "ignore",
      },
    );
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
      server!.once("exit", (code, signal) => resolve({ code, signal })),
    );
    await expect
      .poll(
        () =>
          fetch(`${origin}/api/auth-methods`).then(
            (r) => r.status,
            () => 0,
          ),
        {
          timeout: 30_000,
        },
      )
      .toBe(200);

    const signedUp = await fetch(`${origin}/api/account/sign-up/email`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Ada",
        email: "ada@example.com",
        password: "correct horse battery",
      }),
    });
    expect(signedUp.status).toBe(200);
    const cookie = signedUp.headers
      .getSetCookie()
      .map((one) => one.split(";")[0])
      .join("; ");
    const add = (name: string) =>
      fetch(`${origin}/api/v1/machines`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ kind: "process", name }),
      }).then(async (response) => {
        expect(response.status, await response.clone().text()).toBe(201);
        return (await response.json()) as { externalId: string; report: { home: string } };
      });
    // Each answers once its daemon has dialled in.
    const machines = await Promise.all([add("one"), add("two")]);
    const daemons = machines.map((machine) => pidIn(`${machine.report.home}.pid`));
    expect(daemons.map(alive)).toEqual([true, true]);
    // The daemon is two processes: the one started, and the one it keeps running.
    const kept = spawnedBy(daemons);
    expect(kept.map(alive)).toEqual([true, true]);

    const asked = Date.now();
    server.kill("SIGTERM");
    expect(await exited).toEqual({ code: 0, signal: null });
    expect(Date.now() - asked).toBeLessThan(10_000);
    // Gone by the time the server has, with nothing waited for.
    expect([...daemons, ...kept].map(alive)).toEqual([false, false, false, false]);
    for (const machine of machines) expect(existsSync(machine.report.home)).toBe(true);
  }, 120_000);
});

/** The processes whose parent is one of `parents`. */
function spawnedBy(parents: number[]): number[] {
  return execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([, parent]) => parents.includes(parent!))
    .map(([pid]) => pid!);
}
