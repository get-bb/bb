import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import { afterAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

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
