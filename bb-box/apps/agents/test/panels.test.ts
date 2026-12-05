/**
 * A thread's panels on a computer in Machines, through Agents' catalog on a real platform: a
 * terminal echoes what is typed; a repository taken into a worktree shows what changed there in
 * its status and diff, and its files are listed, searched and read; a command left running in
 * the background is followed by its end, which Machines says on its topic and Agents follows
 * (not by looking: a command whose end is said is looked at every ten minutes); and a daemon
 * dials back after Machines starts again, and the end of a command it ran meanwhile still comes.
 */
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  machinesPid,
  pairDaemon,
  stopDaemons,
  Via,
} from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let home: string;
let threadId: string;

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await platform.waitFor(/\[agents\] ready/, 60_000);
  home = (await serversComputer(platform, people.ada, ws)).home!;
  ada = new Client(platform, people.ada, ws);
  threadId = (
    (await ada.ok("threads.create", { requestId: requestId() })) as {
      id: string;
    }
  ).id;
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
});

/** Run one tool in the thread by the echo model's `/tool`, and the call once it has ended. */
async function tool(name: string, args: unknown) {
  const view = await ada.follow(threadId);
  const before = toolsOf(view.state!).length;
  await ada.ok("threads.send", {
    threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
    60_000,
  );
  return toolsOf(state).at(-1)!;
}
async function bash(command: string, more: Record<string, unknown> = {}) {
  const call = await tool("bash", { command, ...more });
  expect(call.status, String(call.output)).toBe("done");
  return String(call.output);
}
/** The row the thread is given when a command left running ends. */
const endedRow = (state: ThreadState, job: string) =>
  state.messages
    .flatMap((message) => message.parts)
    .find(
      (part) =>
        part.type === "row" &&
        part.kind.endsWith("ended") &&
        (part as { data?: { id?: string } }).data?.id === job,
    );
/** Start a command in the background, and the id the thread calls it by. */
async function background(command: string, machine?: string) {
  const output = await bash(command, {
    run_in_background: true,
    ...(machine === undefined ? {} : { machine }),
  });
  const job = /\b(b\d+)\b/.exec(output)?.[1];
  expect(job, output).toBeDefined();
  return job!;
}

describe("a thread's panels on a computer in Machines", () => {
  test("a terminal echoes what is typed, and runs it", async () => {
    const opened = await ada.ok("machines.terminalOpen", {
      threadId,
      cols: 80,
      rows: 24,
    });
    expect(opened).toMatchObject({ cols: 80, rows: 24, exit: null, cwd: home });
    const { terminalId } = opened as { terminalId: string };
    await ada.ok("machines.terminalWrite", {
      threadId,
      terminalId,
      data: "echo hi-$((6*7))\n",
    });
    let seen = "";
    let after = 0;
    await waitUntil(async () => {
      const read = await ada.ok("machines.terminalRead", {
        threadId,
        terminalId,
        after,
        waitMs: 2000,
      });
      seen += Buffer.from(read.data, "base64").toString();
      after = read.next;
      return seen.includes("hi-42");
    }, 30_000);
    // What was typed is echoed back, and what it printed follows.
    expect(seen).toContain("echo hi-$((6*7))");
    await ada.ok("machines.terminalResize", {
      threadId,
      terminalId,
      cols: 100,
      rows: 30,
    });
    expect(
      (await ada.ok("machines.terminalList", { threadId })).terminals,
    ).toMatchObject([{ terminalId, cols: 100, rows: 30 }]);
    await ada.ok("machines.terminalClose", { threadId, terminalId });
    expect(
      (await ada.ok("machines.terminalList", { threadId })).terminals,
    ).toEqual([]);
    expect(
      await ada.call("machines.terminalRead", { threadId, terminalId }),
    ).toMatchObject({
      status: 422,
      body: { error: { message: "There is no such terminal" } },
    });
  });

  test("a repository taken into a worktree shows what changed there; its files are listed, searched and read", async () => {
    await bash(
      [
        "mkdir -p src/demo && cd src/demo && git init -q -b main",
        "echo one > a.txt && git add a.txt",
        "git -c user.email=ada@example.com -c user.name=Ada commit -qm one",
      ].join(" && "),
    );
    const made = await tool("worktree", {
      repository: `${home}/src/demo`,
      branch: "change",
    });
    expect(made.status, String(made.output)).toBe("done");
    const { resources } = await ada.ok("resources.list", { threadId });
    const worktree = (
      resources as { id: string; kind: string; data: { path: string } }[]
    ).find((one) => one.kind === "worktree")!;
    expect(worktree).toBeDefined();
    const path = worktree.data.path;
    await bash(`cd ${path} && echo two >> a.txt && echo new > b.txt`);

    const status = await ada.ok("git.status", {
      threadId,
      resourceId: worktree.id,
    });
    expect(status).toMatchObject({ path });
    expect(
      (status.files as { path: string }[]).map((file) => file.path).sort(),
    ).toEqual(["a.txt", "b.txt"]);
    const { patch } = await ada.ok("git.diff", {
      threadId,
      resourceId: worktree.id,
    });
    expect(patch).toContain("+two");
    expect(patch).toContain("b/b.txt");
    expect(
      await ada.ok("git.fileAt", {
        threadId,
        resourceId: worktree.id,
        path: "a.txt",
        rev: "base",
      }),
    ).toMatchObject({ text: "one\n", exists: true });

    const listed = await ada.ok("machines.listDir", { threadId, path });
    expect(
      (listed.entries as { name: string }[]).map((one) => one.name),
    ).toEqual(expect.arrayContaining(["a.txt", "b.txt"]));
    const found = await ada.ok("machines.search", {
      threadId,
      path,
      query: "b.txt",
    });
    expect(JSON.stringify(found.entries)).toContain("b.txt");
    expect(
      await ada.ok("machines.readFile", { threadId, path: `${path}/b.txt` }),
    ).toMatchObject({
      text: "new\n",
    });
  });

  test("a command left running ends, Machines says so on its topic, and the thread is told at once", async () => {
    const started = Date.now();
    const job = await background("sleep 4; echo slept");
    const view = await ada.follow(threadId);
    const state = await view.until(
      (one) => endedRow(one, job) !== undefined,
      60_000,
    );
    // Told well within the ten minutes a command whose end is said waits to be looked at.
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(endedRow(state, job)).toMatchObject({
      data: { status: "done", exitCode: 0 },
    });
  });

  test("a daemon dials back after Machines starts again, and the end of its command still comes", async () => {
    // Paired on Machines' page, as Ada.
    const page = new Via(platform, people.ada, ws);
    const { server } = await page.pageOk("install", {});
    const laptop = await pairDaemon(server, "--name", "ada-laptop");
    await page.pageOk("pairing.confirm", { code: laptop.code });
    const machine = async () =>
      (
        (await ada.ok("machines.list", {})).machines as {
          name: string;
          online: boolean;
        }[]
      ).find((one) => one.name === "ada-laptop");
    await waitUntil(async () => (await machine())?.online === true, 30_000);

    const job = await background("sleep 20; echo slept", "ada-laptop");
    const before = machinesPid(platform);
    process.kill(before, "SIGKILL");
    await waitUntil(() => {
      try {
        return machinesPid(platform) !== before;
      } catch {
        return false;
      }
    }, 60_000);
    await waitUntil(
      async () => (await machine().catch(() => undefined))?.online === true,
      60_000,
    );

    const view = await ada.follow(threadId);
    const state = await view.until(
      (one) => endedRow(one, job) !== undefined,
      90_000,
    );
    expect(endedRow(state, job)).toMatchObject({
      data: { status: "done", exitCode: 0, machine: "ada-laptop" },
    });
    expect(laptop.output()).not.toContain("removed");
  });
});
