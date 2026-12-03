import { existsSync } from "node:fs";
import { join } from "node:path";
import { callTool, newThread, settled } from "@do-code/builtin-plugins/test/helpers.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type SandboxServer, sandboxServer } from "./sandbox-server.ts";

/**
 * A sub-thread works where its parent does, and where the parent has no sandbox yet it is given
 * one of its own. It is in nobody's list of threads, so the only moment that sandbox can be
 * deleted is when the thread that started it is.
 */
describe("the sandbox a sub-thread was given", () => {
  let at: SandboxServer;
  beforeAll(async () => {
    at = await sandboxServer();
  }, 60_000);
  afterAll(() => at.close());

  it("is deleted, with the sub-thread, when the thread that started it is deleted", async () => {
    const { bb } = at;
    const parent = await newThread(bb);
    const task = `/tool bash ${JSON.stringify({ command: "echo solo > solo.txt" })}`;
    const { call } = await callTool(bb, parent.id, "subthread", {
      action: "start",
      title: "Solo",
      task,
    });
    const child = /Started sub-thread (\S+),/.exec(call.output ?? "")![1]!;
    const state = await bb.follow(
      "sawyer",
      child,
      (now) => settled(now) && now.resources.some((one) => one.kind === "machine"),
    );
    // The sandbox is the sub-thread's own: the thread that started it has none.
    expect(state.resources.filter((one) => one.kind === "machine")).toMatchObject([
      { ownership: "owned" },
    ]);
    expect(at.homes()).toHaveLength(1);
    const home = at.homes()[0]!;
    expect(existsSync(join(home, "solo.txt"))).toBe(true);
    expect(at.running(home)).toBe(true);

    await bb.api("sawyer", "DELETE", `/api/v1/threads/${parent.id}`);
    expect((await bb.request("sawyer", "GET", `/api/v1/threads/${child}`)).status).toBe(404);
    // Its daemon is stopped and its directory removed, as a deleted thread's own sandbox is.
    await expect.poll(() => at.homes(), { timeout: 20_000 }).toEqual([]);
    expect(existsSync(home)).toBe(false);
    expect(at.running(home)).toBe(false);
  }, 90_000);
});
