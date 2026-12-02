import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Bb, callTool, newThread } from "@do-code/builtin-plugins/test/helpers.ts";
import type { Resource } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

/**
 * What settling, archiving and deleting a thread do to the sandbox it started, from the
 * operations a person calls down to the daemon's process and the sandbox's directory.
 */
describe("a thread's sandbox as the thread is settled, put away and deleted", () => {
  let at: SandboxServer;
  let bb: Bb;

  beforeAll(async () => {
    at = await sandboxServer();
    bb = at.bb;
  }, 120_000);
  afterAll(() => at.close());

  const machineOf = async (threadId: string) =>
    (
      await bb.api<{ resources: Resource[] }>("sawyer", "GET", `/api/v1/resources/${threadId}`)
    ).resources.find((one) => one.kind === "machine")!;
  /** A thread with a sandbox running, and in it a repository with work nobody committed. */
  const started = async () => {
    const before = new Set(at.homes());
    const threadId = (await newThread(bb)).id;
    const made = await callTool(bb, threadId, "bash", {
      command: [
        "mkdir proj && cd proj && git init -q -b main && echo one > a.txt && git add -A",
        "git -c user.email=a@b.c -c user.name=n commit -qm first && echo two >> a.txt",
      ].join(" && "),
    });
    expect(made.call.status).toBe("done");
    const home = at.homes().find((one) => !before.has(one))!;
    expect(at.running(home)).toBe(true);
    // What is lost is told of the directories on the thread's list.
    const sandbox = (await machineOf(threadId)).title;
    await bb.api("sawyer", "POST", `/api/v1/resources/${threadId}`, {
      kind: "repository",
      title: "proj",
      key: `${sandbox}:${join(home, "proj")}`,
      data: { machine: sandbox, path: join(home, "proj") },
    });
    return { threadId, home };
  };
  const op = async <T>(threadId: string, name: string, input: object = {}): Promise<T> => {
    const { call } = await callTool(bb, threadId, "machine_op", { op: name, input });
    expect(call.status, String(call.output)).toBe("done");
    return JSON.parse(String(call.output)) as T;
  };
  const days = (n: number) => Date.now() + n * 24 * 60 * 60_000;

  it("stops the sandbox when the owner settles, and starts it with its files at the next message", async () => {
    const { threadId, home } = await started();
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/settle`, { settled: true });
    await expect.poll(() => at.running(home), { timeout: 20_000 }).toBe(false);
    await expect
      .poll(async () => (await machineOf(threadId)).state, { timeout: 20_000 })
      .toMatchObject({
        power: "stopped",
        by: "settle",
        lost: [{ path: join(home, "proj"), uncommitted: 1, unpushed: null }],
      });

    // A person writes again: the thread is no longer settled, and its sandbox is back as it was.
    const again = await callTool(bb, threadId, "bash", { command: "cat proj/a.txt" });
    expect(again.call.output).toContain("two");
    expect(at.running(home)).toBe(true);
    await expect
      .poll(async () => (await machineOf(threadId)).state, { timeout: 20_000 })
      .toMatchObject({ power: "running" });
    // Used since, so the days it was to be kept no longer count: it is only ever idle.
    const { deleted } = await op<{ deleted: string[] }>(threadId, "sweep", { now: days(8) });
    expect(deleted).toEqual([]);
    expect(existsSync(home)).toBe(true);
  }, 120_000);

  it("deletes a settled thread's sandbox once the days it is kept are over, and says what went with it", async () => {
    const { threadId, home } = await started();
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/settle`, { settled: true });
    await expect.poll(() => at.running(home), { timeout: 20_000 }).toBe(false);
    await expect
      .poll(async () => (await machineOf(threadId)).state, { timeout: 20_000 })
      .toMatchObject({ power: "stopped" });
    const name = (await machineOf(threadId)).title;

    expect(await op(threadId, "sweep", { now: days(6) })).toEqual({ stopped: [], deleted: [] });
    expect(existsSync(home)).toBe(true);
    expect(await op(threadId, "sweep", { now: days(8) })).toEqual({ stopped: [], deleted: [name] });
    expect(existsSync(home)).toBe(false);
    expect((await machineOf(threadId)).state).toMatchObject({
      power: "deleted",
      lost: [{ path: join(home, "proj"), uncommitted: 1, unpushed: null }],
    });
  }, 120_000);

  it("stops the sandbox when the thread is archived, and leaves deleting it to whoever cleans up", async () => {
    const { threadId, home } = await started();
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/archive`, {});
    await expect.poll(() => at.running(home), { timeout: 20_000 }).toBe(false);
    expect(existsSync(home)).toBe(true);
    await expect
      .poll(async () => (await machineOf(threadId)).state, { timeout: 20_000 })
      .toMatchObject({ power: "stopped", by: "settle" });
  }, 120_000);

  it("forgets the times of a sandbox the thread removed, so no wake-up is left due for it", async () => {
    const { threadId, home } = await started();
    const machine = await machineOf(threadId);
    const machineId = (machine.data as { machineId: string }).machineId;
    // Used, so the thread is to look at it again once it has been idle a while.
    expect(
      (await op<{ usedAt: number | null }>(threadId, "noteUse", { machineId })).usedAt,
    ).not.toBeNull();
    const removed = await callTool(bb, threadId, "machines", {
      action: "remove",
      name: machine.title,
    });
    expect(String(removed.call.output)).toContain("Deleted");
    await expect.poll(() => existsSync(home), { timeout: 20_000 }).toBe(false);
    // Its time was due forever once it had passed, and a sweep could never clear it: the thread
    // was woken several times a second. The next sweep forgets it.
    expect(await op(threadId, "sweep", { now: days(1) })).toEqual({ stopped: [], deleted: [] });
    expect(
      (await op<{ usedAt: number | null }>(threadId, "noteUse", { machineId })).usedAt,
    ).toBeNull();
  }, 120_000);

  it("deletes the sandbox with its thread", async () => {
    const { threadId, home } = await started();
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${threadId}`);
    await expect.poll(() => existsSync(home), { timeout: 20_000 }).toBe(false);
    expect(at.running(home)).toBe(false);
  }, 120_000);
});
