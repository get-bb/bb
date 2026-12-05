// What is saved about a computer is its id: each thing below saves a computer, the computer is
// renamed, and every thread forgets what it was told of its machines, as one loaded again later
// has; then the thing saved is used, and finds the computer by its id under its name now.
import type { ThreadState } from "@bb-box/agents-protocol";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScheduleSummary } from "../schedules/contract.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
  toolsOf,
} from "./helpers.ts";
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
      {
        sql: "UPDATE agents_computers SET name = ? WHERE id = ?",
        params: [name, id],
      },
    ]);
    const until = Date.now() + 30_000;
    while (!(await bb.evictThread(threadId))) {
      if (Date.now() > until) throw new Error("The thread never came to rest");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const bash = (
    threadId: string,
    command: string,
    machine: string,
    user = "sawyer",
  ) => callTool(bb, threadId, "bash", { command, machine }, user);

  it("a command that was refused, or had no computer to run on, says it did not run", async () => {
    const desk = await ownComputer(bb, "desk-r");
    const thread = await newThread(bb);
    // One that ran and failed ran.
    const ran = await bash(thread.id, "exit 3", "desk-r");
    expect(ran.call).toMatchObject({ status: "error" });
    expect(ran.call.notRun).toBeUndefined();

    // No computer by that name.
    const nowhere = await bash(thread.id, "touch here", "no-such-box");
    expect(nowhere.call).toMatchObject({ status: "error", notRun: true });

    // A read-only computer refuses it.
    await bb.platform.db.batch([
      {
        sql: "UPDATE agents_computers SET read_only = 1 WHERE id = ?",
        params: [desk.machine.id],
      },
    ]);
    await rename(desk.machine.id, "desk-r", thread.id);
    const refused = await bash(thread.id, "touch written", "desk-r");
    expect(refused.call.output).toContain("read-only");
    expect(refused.call).toMatchObject({ status: "error", notRun: true });
    expect(existsSync(join(desk.home, "written"))).toBe(false);
    // So is a call it never got to: switched off, or not a tool at all.
    const unknown = await callTool(bb, thread.id, "no_such_tool", {});
    expect(unknown.call).toMatchObject({ status: "error", notRun: true });
  });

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
      (
        await bb.api<{ schedules: ScheduleSummary[] }>(
          "sawyer",
          "GET",
          "/api/v1/schedules",
        )
      ).schedules;
    const made = (await list()).find((one) => one.threadId === thread.id)!;
    expect(made.check).toMatchObject({
      computer: "desk-s",
      computerId: desk.machine.id,
    });

    await rename(desk.machine.id, "desk-s2", thread.id);
    const tried = await bb.api<{ text: string }>(
      "sawyer",
      "POST",
      `/api/v1/schedules/${made.id}/check`,
    );
    expect(tried.text).toContain("The check ran and printed");
    expect(tried.text).toContain("here");
    expect(
      (await list()).find((one) => one.id === made.id)!.check,
    ).toMatchObject({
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
    expect(started.call.output).toContain(
      'Started in the background as b1 on "desk-c"',
    );

    await rename(desk.machine.id, "desk-c2", thread.id);
    const shown = await callTool(bb, thread.id, "background", {
      action: "output",
      id: "b1",
    });
    expect(shown.call.status).toBe("done");
    expect(shown.call.output).toContain("b1 is still running");
    const stopped = await callTool(bb, thread.id, "background", {
      action: "stop",
      id: "b1",
    });
    expect(stopped.call.status).toBe("done");
    expect(stopped.call.output).toContain("Stopped b1");
  });

  it("a secret asked for is saved on its computer after a rename", async () => {
    const desk = await ownComputer(bb, "desk-k");
    const thread = await newThread(bb);
    await callTool(bb, thread.id, "machines", {
      action: "use",
      name: "desk-k",
    });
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
    expect(readFileSync(join(desk.home, ".env"), "utf8")).toContain(
      "API_KEY='sk-renamed'",
    );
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

  it("a worktree removed is forgotten on its computer alone, not at the same path on another", async () => {
    const one = await ownComputer(bb, "desk-w1");
    const two = await ownComputer(bb, "desk-w2");
    const thread = await newThread(bb);
    // A repository called the same on each: a worktree of either on the same branch has the
    // same path on both.
    const made: { resourceId: string; path: string }[] = [];
    for (const desk of [one, two]) {
      await bash(
        thread.id,
        `mkdir -p same && cd same && git init -q -b main && echo a > a && git add a && git -c user.email=a@b.c -c user.name=A commit -qm one`,
        desk.machine.name,
      );
      const tool = await callTool(bb, thread.id, "worktree", {
        repository: join(desk.home, "same"),
        branch: "same-path",
        machine: desk.machine.name,
      });
      made.push(
        JSON.parse(String(tool.call.output)) as {
          resourceId: string;
          path: string;
        },
      );
    }
    const [first, second] = made;
    expect(second!.path).toBe(first!.path);
    const listed = async () =>
      (
        await bb.api<{ worktrees: { machineId: string; path: string }[] }>(
          "sawyer",
          "GET",
          "/api/v1/worktrees",
        )
      ).worktrees
        .filter((worktree) => worktree.path === first!.path)
        .map((worktree) => worktree.machineId)
        .sort();
    expect(await listed()).toEqual([one.machine.id, two.machine.id].sort());

    await bb.api(
      "sawyer",
      "POST",
      `/api/v1/resources/${thread.id}/${first!.resourceId}/actions/remove`,
    );
    // The stand-ins share one disk: the other's worktree is put back where it was, as it would
    // still be on a computer of its own (from its home: the thread stood in it).
    await callTool(bb, thread.id, "machines", {
      action: "use",
      name: two.machine.name,
    });
    await bash(
      thread.id,
      `git -C ${join(two.home, "same")} worktree add -q ${first!.path} -b again`,
      two.machine.name,
    );
    expect(await listed()).toEqual([two.machine.id]);
  });

  it("a deleted thread's worktree taken off its list is kept, though another at the same path is still on it", async () => {
    const one = await ownComputer(bb, "desk-t1");
    const two = await ownComputer(bb, "desk-t2");
    const thread = await newThread(bb);
    const made: { resourceId: string; path: string }[] = [];
    for (const desk of [one, two]) {
      await bash(
        thread.id,
        `mkdir -p kept && cd kept && git init -q -b main && echo a > a && git add a && git -c user.email=a@b.c -c user.name=A commit -qm one`,
        desk.machine.name,
      );
      const tool = await callTool(bb, thread.id, "worktree", {
        repository: join(desk.home, "kept"),
        branch: "kept-path",
        machine: desk.machine.name,
      });
      made.push(
        JSON.parse(String(tool.call.output)) as {
          resourceId: string;
          path: string;
        },
      );
    }
    const [first, second] = made;
    expect(second!.path).toBe(first!.path);
    // The second is taken off the list, a person keeping it; work left in the first keeps it
    // when the thread goes.
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/resources/${thread.id}/${second!.resourceId}`,
    );
    await bash(
      thread.id,
      `echo draft > ${first!.path}/draft.txt`,
      one.machine.name,
    );
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${thread.id}`);

    const listed = (
      await bb.api<{
        worktrees: { machineId: string; path: string; kept?: boolean }[];
      }>("sawyer", "GET", "/api/v1/worktrees")
    ).worktrees.filter((worktree) => worktree.path === first!.path);
    expect(
      Object.fromEntries(
        listed.map((worktree) => [worktree.machineId, worktree.kept ?? false]),
      ),
    ).toEqual({ [one.machine.id]: false, [two.machine.id]: true });
  });

  it("a new thread is put on the computer picked for it, by its id, in the folder picked", async () => {
    const desk = await ownComputer(bb, "desk-p");
    const thread = await newThread(bb);
    mkdirSync(join(desk.home, "project"));
    await rename(desk.machine.id, "desk-p2", thread.id);
    const sent = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${thread.id}/messages`,
      {
        text: `/tool bash ${JSON.stringify({ command: "pwd" })}`,
        requestId: "picked",
        // The page knew it as desk-p; it is called something else now.
        where: {
          machineId: desk.machine.id,
          machine: "desk-p",
          path: join(desk.home, "project"),
        },
      },
    );
    expect(sent.status, await sent.clone().text()).toBeLessThan(300);
    const state = await bb.follow(
      "sawyer",
      thread.id,
      (next) => settled(next) && toolsOf(next).length > 0,
    );
    expect(toolsOf(state).at(-1)!.output).toContain(join(desk.home, "project"));
    expect(state.messages.find((one) => one.role === "user")!.where).toEqual({
      machineId: desk.machine.id,
      machine: "desk-p2",
      path: join(desk.home, "project"),
    });

    // One the person cannot use is said so, and the message is not sent.
    const other = await newThread(bb);
    const gone = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${other.id}/messages`,
      {
        text: "here",
        requestId: "gone",
        where: { machineId: "own-nothing", machine: "old-box" },
      },
    );
    expect(gone.status).toBe(503);
    expect(((await gone.json()) as { error: string }).error).toContain(
      'This thread can no longer use "old-box"',
    );
  });

  describe("the computer picked is taken with the thread's first message alone", () => {
    const on = async (threadId: string) =>
      (
        await bb.op<{ machine: { name: string } | null }>(
          "sawyer",
          "machines.current",
          {
            threadId,
          },
        )
      ).machine?.name ?? null;
    const send = (threadId: string, body: object) =>
      bb.request(
        "sawyer",
        "POST",
        `/api/v1/threads/${threadId}/messages`,
        body,
      );
    /** A new thread's first message, picking `name`'s computer, run to its end. */
    const launch = async (name: string) => {
      const desk = await ownComputer(bb, name);
      const thread = await newThread(bb);
      const body = {
        text: `/tool bash ${JSON.stringify({ command: "pwd" })}`,
        requestId: `launch-${name}`,
        where: { machineId: desk.machine.id, machine: name },
      };
      const sent = await send(thread.id, body);
      expect(sent.status, await sent.clone().text()).toBeLessThan(300);
      await bb.follow(
        "sawyer",
        thread.id,
        (next) => settled(next) && toolsOf(next).length > 0,
      );
      expect(await on(thread.id)).toBe(name);
      return { thread, desk, body, answer: await sent.json() };
    };

    it("not from one refused: the next is still the first", async () => {
      const desk = await ownComputer(bb, "desk-b1");
      const thread = await newThread(bb);
      const before = await on(thread.id);
      expect(before).not.toBe("desk-b1");
      const where = { machineId: desk.machine.id, machine: "desk-b1" };
      // Its file is not on the server.
      const refused = await send(thread.id, {
        text: "here",
        requestId: "refused",
        where,
        files: [
          {
            id: `u${"f".repeat(32)}`,
            name: "plan.md",
            mimeType: "text/markdown",
            size: 3,
          },
        ],
      });
      expect(refused.status).toBe(400);
      expect(await on(thread.id)).toBe(before);
      const first = await send(thread.id, {
        text: "here",
        requestId: "first",
        where,
      });
      expect(first.status, await first.clone().text()).toBeLessThan(300);
      expect(await on(thread.id)).toBe("desk-b1");
    });

    it("not from the first sent again after its agent moved it", async () => {
      const { thread, body, answer } = await launch("desk-b2");
      await ownComputer(bb, "desk-b3");
      await callTool(bb, thread.id, "machines", {
        action: "use",
        name: "desk-b3",
      });
      expect(await on(thread.id)).toBe("desk-b3");
      const again = await send(thread.id, body);
      expect(await again.json()).toEqual(answer);
      expect(await on(thread.id)).toBe("desk-b3");
    });

    it("not from a later message, which is refused", async () => {
      const { thread } = await launch("desk-b4");
      const other = await ownComputer(bb, "desk-b5");
      const later = await send(thread.id, {
        text: "there",
        requestId: "later",
        where: { machineId: other.machine.id, machine: "desk-b5" },
      });
      expect(later.status).toBe(409);
      expect(((await later.json()) as { error: string }).error).toBe(
        "A thread is put on a computer with its first message. After that, its agent changes the computer it works on.",
      );
      expect(await on(thread.id)).toBe("desk-b4");
    });
  });

  describe("a thread never moves to another computer by itself", () => {
    const current = (user: string, threadId: string) =>
      bb.op<{
        machine: { name: string } | null;
        lost: { id: string; name: string | null; reason: string } | null;
      }>(user, "machines.current", { threadId });
    /** A thread of `user`'s put on `desk` with its first message, which runs `pwd` there. */
    const launch = async (
      user: string,
      desk: { id: string; name: string },
      home: string,
    ) => {
      const thread = await newThread(bb, user);
      const sent = await bb.request(
        user,
        "POST",
        `/api/v1/threads/${thread.id}/messages`,
        {
          text: `/tool bash ${JSON.stringify({ command: "pwd" })}`,
          requestId: `on-${desk.name}`,
          where: { machineId: desk.id, machine: desk.name },
        },
      );
      expect(sent.status, await sent.clone().text()).toBeLessThan(300);
      const state = await bb.follow(
        user,
        thread.id,
        (next) => settled(next) && toolsOf(next).length > 0,
      );
      expect(toolsOf(state).at(-1)!.output).toContain(home);
      return thread;
    };

    it("not when the computer it is on stops being shared with whoever started it", async () => {
      const lab = await ownComputer(bb, "lab-u");
      await bb.platform.db.batch([
        {
          sql: "UPDATE agents_computers SET shared = 1 WHERE id = ?",
          params: [lab.machine.id],
        },
      ]);
      const thread = await launch("maya", lab.machine, lab.home);
      await bb.platform.db.batch([
        {
          sql: "UPDATE agents_computers SET shared = 0 WHERE id = ?",
          params: [lab.machine.id],
        },
      ]);
      const after = await callTool(
        bb,
        thread.id,
        "bash",
        { command: "pwd" },
        "maya",
      );
      expect(after.call).toMatchObject({ status: "error", notRun: true });
      expect(after.call.output).toBe(
        'Nothing ran. This thread works on "lab-u", which is no longer shared with Maya. A thread does not move to another computer by itself: tell the person, who can have it shared or paired again, or start a thread on another.',
      );
      expect(await current("maya", thread.id)).toMatchObject({
        machine: null,
        lost: { id: lab.machine.id, name: "lab-u", reason: "unshared" },
      });
      // Shared again, it is the thread's computer again.
      await bb.platform.db.batch([
        {
          sql: "UPDATE agents_computers SET shared = 1 WHERE id = ?",
          params: [lab.machine.id],
        },
      ]);
      const back = await callTool(
        bb,
        thread.id,
        "bash",
        { command: "pwd" },
        "maya",
      );
      expect(back.call.output).toContain(lab.home);
      expect(await current("maya", thread.id)).toMatchObject({
        machine: { name: "lab-u" },
        lost: null,
      });
    });

    it("not when its starter's own computer is removed, by the name it had last", async () => {
      const desk = await ownComputer(bb, "desk-u");
      const thread = await launch("sawyer", desk.machine, desk.home);
      await rename(desk.machine.id, "desk-u2", thread.id);
      const renamed = await callTool(bb, thread.id, "bash", { command: "pwd" });
      expect(renamed.call.output).toContain(desk.home);
      await bb.platform.db.batch([
        {
          sql: "DELETE FROM agents_computers WHERE id = ?",
          params: [desk.machine.id],
        },
      ]);
      const after = await callTool(bb, thread.id, "bash", { command: "pwd" });
      expect(after.call).toMatchObject({ status: "error", notRun: true });
      expect(after.call.output).toContain(
        'This thread works on "desk-u2", which is no longer among Sawyer\'s computers: it was removed.',
      );
      expect(await current("sawyer", thread.id)).toMatchObject({
        machine: null,
        lost: { id: desk.machine.id, name: "desk-u2", reason: "removed" },
      });
    });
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
        await bb.api<{
          places: { name: string; machine?: string; machineId?: string }[];
        }>("sawyer", "GET", "/api/v1/memory?scope=person")
      ).places.find((one) => one.name === "desk-repo");
    expect(await placeOf()).toMatchObject({
      machine: "desk-m",
      machineId: desk.machine.id,
    });

    await rename(desk.machine.id, "desk-m2", thread.id);
    const made = await callTool(bb, thread.id, "worktree", {
      repository: repo,
      branch: "renamed",
      machine: "desk-m2",
    });
    expect(made.call.status).toBe("done");
    expect(made.call.output).toContain("The setup command");
    expect(await placeOf()).toMatchObject({
      machine: "desk-m2",
      machineId: desk.machine.id,
    });
  });
});
