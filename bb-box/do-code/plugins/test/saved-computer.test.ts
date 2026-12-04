// What is saved about a computer is its id: each thing below saves a computer, the computer is
// renamed, and every thread forgets what it was told of its machines, as one loaded again later
// has; then the thing saved is used, and finds the computer by its id under its name now.
import type { ThreadState } from "@do-code/protocol";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScheduleSummary } from "../schedules/contract.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";
import { ownComputer } from "./stand-in-computer.ts";

describe("what is saved about a computer is its id", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment();
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  /**
   * Rename a computer, and unload the thread, so that it forgets what it was told of its
   * machines, as one loaded again later has: once it has finished what it was doing.
   */
  const rename = async (id: string, name: string, threadId: string) => {
    await bb.platform.db.batch([
      { sql: "UPDATE docode_computers SET name = ? WHERE id = ?", params: [name, id] },
    ]);
    const until = Date.now() + 30_000;
    while (!(await bb.evictThread(threadId))) {
      if (Date.now() > until) throw new Error("The thread never came to rest");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const bash = (threadId: string, command: string, machine: string, user = "sawyer") =>
    callTool(bb, threadId, "bash", { command, machine }, user);

  it("a scheduled check runs on its computer after a rename", async () => {
    const desk = await ownComputer(bb, "desk-s");
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "schedule", {
      action: "create",
      schedule: "every 1d",
      prompt: "Look at the inbox",
      check: "echo here",
      computer: "desk-s",
    });
    const list = async () =>
      (await bb.api<{ schedules: ScheduleSummary[] }>("sawyer", "GET", "/api/v1/schedules"))
        .schedules;
    const made = (await list()).find((one) => one.threadId === thread.id)!;
    expect(made.check).toMatchObject({ computer: "desk-s", computerId: desk.machine.id });

    await rename(desk.machine.id, "desk-s2", thread.id);
    const tried = await bb.api<{ text: string }>(
      "sawyer",
      "POST",
      `/api/v1/schedules/${made.id}/check`,
    );
    expect(tried.text).toContain("The check ran and printed");
    expect(tried.text).toContain("here");
    expect((await list()).find((one) => one.id === made.id)!.check).toMatchObject({
      computer: "desk-s2",
      computerId: desk.machine.id,
    });
  });

  it("a background command is looked at and stopped on its computer after a rename", async () => {
    const desk = await ownComputer(bb, "desk-c");
    const thread = await newThread(bb);
    const started = await callTool(bb, thread.id, "bash", {
      command: "echo first; sleep 60; echo finished",
      run_in_background: true,
      machine: "desk-c",
    });
    expect(started.call.output).toContain('Started in the background as b1 on "desk-c"');

    await rename(desk.machine.id, "desk-c2", thread.id);
    const shown = await callTool(bb, thread.id, "background", { action: "output", id: "b1" });
    expect(shown.call.status).toBe("done");
    expect(shown.call.output).toContain("b1 is still running");
    const stopped = await callTool(bb, thread.id, "background", { action: "stop", id: "b1" });
    expect(stopped.call.status).toBe("done");
    expect(stopped.call.output).toContain("Stopped b1");
  });

  it("a secret asked for is saved on its computer after a rename", async () => {
    const desk = await ownComputer(bb, "desk-k");
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "machines", { action: "use", name: "desk-k" });
    await callTool(bb, thread.id, "request_secret", {
      secrets: [{ name: "API_KEY", description: "The key" }],
      purpose: "To call the API.",
    });
    const [request] = (await stateOf(thread.id)).requests;

    await rename(desk.machine.id, "desk-k2", thread.id);
    const answered = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/secrets/${thread.id}/requests/${request!.id}`,
      { keep: false, values: { API_KEY: "sk-renamed" } },
    );
    expect(answered.status, await answered.clone().text()).toBe(200);
    expect(readFileSync(join(desk.home, ".env"), "utf8")).toContain("API_KEY='sk-renamed'");
  });

  it("an access request is answered for its computer after a rename", async () => {
    const box = await ownComputer(bb, "maya-box", "maya");
    // Read by its computer's owner, who answers.
    const thread = await newThread(bb, "sawyer", { private: false });
    await callTool(bb, thread.id, "machines", {
      action: "request",
      name: "maya-box",
      reason: "To read the logs.",
    });
    const [request] = (await stateOf(thread.id)).requests;

    await rename(box.machine.id, "maya-box2", thread.id);
    const answered = await bb.request(
      "maya",
      "POST",
      `/api/v1/machines/${thread.id}/requests/${request!.id}`,
      { action: "allow" },
    );
    expect(answered.status, await answered.clone().text()).toBe(200);
    const ran = await bash(thread.id, "echo on-maya", "maya-box2");
    expect(ran.call.status).toBe("done");
    expect(ran.call.output).toContain("on-maya");
  });

  it("a place is matched by its computer's id after a rename, and saved again with the name it has now", async () => {
    const desk = await ownComputer(bb, "desk-m");
    const thread = await newThread(bb);
    const repo = join(desk.home, "repo");
    await bash(
      thread.id,
      `mkdir -p repo && cd repo && git init -q -b main && echo a > a && git add a && git -c user.email=a@b.c -c user.name=A commit -qm one`,
      "desk-m",
    );
    await callTool(bb, thread.id, "places", {
      action: "save",
      name: "desk-repo",
      machine: "desk-m",
      path: repo,
      setup: "echo set > set-up.txt",
    });
    const placeOf = async () =>
      (
        await bb.api<{ places: { name: string; machine?: string; machineId?: string }[] }>(
          "sawyer",
          "GET",
          "/api/v1/memory?scope=person",
        )
      ).places.find((one) => one.name === "desk-repo");
    expect(await placeOf()).toMatchObject({ machine: "desk-m", machineId: desk.machine.id });

    await rename(desk.machine.id, "desk-m2", thread.id);
    const made = await callTool(bb, thread.id, "worktree", {
      repository: repo,
      branch: "renamed",
      machine: "desk-m2",
    });
    expect(made.call.status).toBe("done");
    expect(made.call.output).toContain("The setup command");
    expect(await placeOf()).toMatchObject({ machine: "desk-m2", machineId: desk.machine.id });
  });
});
