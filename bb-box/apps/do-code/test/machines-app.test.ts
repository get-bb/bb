/**
 * Do Code on computers of the Machines app, through a real platform with both backends: a thread
 * works on a computer of its starter's (the owner's: the server's own, whose home is a temporary
 * folder here), or on none. The prober fixture (apps/machines/test) stands in for Computers
 * settings: to share a computer, and to enroll one for a member.
 */
import { testSleeper } from "../../../tools/test-sleeper.ts";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  tempDir,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  heldDaemon,
  machinesApp,
  online,
  proberApp,
  ready,
  startDaemon,
  stopDaemons,
  Via,
} from "../../machines/test/helpers.ts";
import {
  Client,
  doCodeApp,
  echoEnv,
  requestId,
  settled,
  toolsOf,
  type View,
} from "./helpers.ts";

// Each test starts a platform of its own: it is stopped when the test ends, so that the file
// holds one block of ports at a time while the other suites of the check run beside it.
afterEach(async () => {
  await stopDaemons();
  await cleanUp();
});

const start = async (env: Record<string, string> = {}) => {
  const home = tempDir("home");
  const two = await withTwo({
    apps: appsDir(doCodeApp, machinesApp, proberApp),
    env: { ...echoEnv, HOME: home, ...env },
  });
  await two.platform.waitFor(/\[do-code\] ready/, 60_000);
  const viaAda = new Via(two.platform, two.ada, two.workspace);
  await ready(viaAda);
  const server = await online(viaAda, (one) => one.server);
  return {
    ...two,
    server,
    viaAda,
    viaBea: new Via(two.platform, two.bea, two.workspace),
    people: { ada: two.ada, bea: two.bea },
    ada: new Client(two.platform, two.ada, two.workspace),
    bea: new Client(two.platform, two.bea, two.workspace),
  };
};

/** Run one tool by the echo model's `/tool`, and the call once it has ended. */
const tool = async (
  client: Client,
  view: View,
  name: string,
  args: unknown,
  timeoutMs = 60_000,
) => {
  const before = view.state === undefined ? 0 : toolsOf(view.state).length;
  await client.ok("threads.send", {
    threadId: view.threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (found) => settled(found) && toolsOf(found).length > before,
    timeoutMs,
  );
  return toolsOf(state).at(-1)!;
};

/** What the agent answers to `text`: the words of its reply. */
const answer = async (client: Client, view: View, text: string) => {
  // Answered once the message is there with a reply after it.
  const before = (await client.ok("threads.state", { threadId: view.threadId }))
    .messages.length;
  await client.ok("threads.send", {
    threadId: view.threadId,
    text,
    requestId: requestId(),
  });
  const state = await view.until(
    (found) => settled(found) && found.messages.length >= before + 2,
    60_000,
  );
  return state.messages
    .at(-1)!
    .parts.map((part) => (part.type === "text" ? part.text : ""))
    .join("");
};
const MACHINE_TOOLS = ["bash", "edit", "read", "write"];

test("the owner's thread runs commands, and reads, writes and edits files, on the server's computer", async () => {
  const { ada, server } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const echoed = await tool(ada, view, "bash", { command: "echo hi; pwd" });
  expect(echoed, JSON.stringify(echoed)).toMatchObject({ status: "done" });
  expect(String(echoed.output)).toBe(`hi\n${server.home}\n`);
  expect(
    await tool(ada, view, "write", {
      path: "notes.txt",
      content: "one\ntwo\n",
    }),
  ).toMatchObject({ status: "done" });
  expect(existsSync(join(server.home!, "notes.txt"))).toBe(true);
  const edited = await tool(ada, view, "edit", {
    path: "notes.txt",
    edits: [{ oldText: "two", newText: "three" }],
  });
  expect(edited).toMatchObject({ status: "done" });
  const read = await tool(ada, view, "read", { path: "notes.txt" });
  expect(read).toMatchObject({ status: "done" });
  expect(String(read.output)).toContain("one\nthree");
});

test.runIf(process.env.BB_BOX_EXTENDED === "1")(
  "a command of two minutes is followed to its end",
  async () => {
    const { ada } = await start({ DOCODE_FOREGROUND_MS: "200000" });
    const thread = await ada.ok("threads.create", { requestId: requestId() });
    const view = await ada.follow(thread.id);
    const call = await tool(
      ada,
      view,
      "bash",
      { command: "sleep 120; echo done" },
      200_000,
    );
    expect(call).toMatchObject({ status: "done" });
    expect(String(call.output)).toBe("done\n");
  },
  300_000,
);

test("a command stopped while it starts does not run", async () => {
  const { ada, server } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const mark = join(server.home!, "late");
  await ada.ok("threads.send", {
    threadId: thread.id,
    text: `/tool bash ${JSON.stringify({ command: `sleep 2; touch ${mark}` })}`,
    requestId: requestId(),
  });
  // Stopped as soon as the call is there, while its command is being started.
  await view.until((found) => toolsOf(found).length > 0, 30_000);
  await ada.ok("threads.stop", { threadId: thread.id });
  await view.until(
    (found) => !found.busy && toolsOf(found)[0]?.status !== "running",
    30_000,
  );
  await new Promise((resolve) => setTimeout(resolve, 4000));
  expect(existsSync(mark)).toBe(false);
});

test("a fast command with 5 MB of output is answered with its end, saying how much is left out", async () => {
  const { ada } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const call = await tool(ada, view, "bash", {
    command:
      "echo begin; head -c 5000000 /dev/zero | tr '\\0' a; echo; echo end",
  });
  expect(call).toMatchObject({ status: "done" });
  const output = String(call.output);
  expect(output.length).toBeLessThan(200_000);
  // As the daemon follows any job: past 1 MiB unread, only the end, and how much was left out.
  expect(output).toMatch(/^\n?\[\d+ bytes of output are not shown here\]\n/);
  expect(output.trimEnd().endsWith("end")).toBe(true);
});

test("a member reads the owner's thread and does not reach its computer, shared with her or not; her own thread there works", async () => {
  const { ada, bea, viaAda, server } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  expect(await tool(ada, view, "bash", { command: "echo mine" })).toMatchObject(
    { status: "done" },
  );
  // Bea reads it: the call and what it printed.
  const theirs = await bea.follow(thread.id);
  await theirs.until((state) =>
    toolsOf(state).some((call) => call.output === "mine\n"),
  );
  // Its terminal, files and repository are Ada's alone, whether or not the computer is shared
  // with Bea: sharing is for threads of her own.
  // A look is refused in words about looking; opening a terminal, which acts, about writing.
  const LOOK = "Only Ada, who created this thread, can look at its machine.";
  const WRITE = "Only Ada, who created this thread, can write in it.";
  const reach = async () => {
    for (const [op, input, words] of [
      ["machines.terminalOpen", { cols: 80, rows: 24 }, WRITE],
      ["machines.terminalList", {}, LOOK],
      ["machines.listDir", { path: server.home }, LOOK],
      ["machines.search", { query: "x" }, LOOK],
      ["machines.readFile", { path: `${server.home}/.profile` }, LOOK],
      ["git.status", {}, LOOK],
      ["git.diff", {}, LOOK],
      ["git.fileAt", { path: "a", rev: "head" }, LOOK],
    ] as const) {
      const answered = await bea.call(op, { threadId: thread.id, ...input });
      expect(answered.status, op).toBe(422);
      expect(answered.body.error.message, op).toBe(words);
    }
  };
  await reach();
  await viaAda.ok("update", { machine: server.id, shared: true });
  await reach();
  // Ada still reaches it.
  expect(
    await ada.ok("machines.terminalList", { threadId: thread.id }),
  ).toEqual({ terminals: [] });
  // A thread of Bea's own works on the computer shared with her.
  const hers = await bea.ok("threads.create", { requestId: requestId() });
  const there = await bea.follow(hers.id);
  expect(
    await tool(bea, there, "bash", { command: "echo hers; pwd" }),
  ).toMatchObject({
    status: "done",
    output: `hers\n${server.home}\n`,
  });
});

test("a command a member's thread left running on a computer shared with her stops when she is removed", async () => {
  const { bea, viaAda, server, people } = await start();
  await viaAda.ok("update", { machine: server.id, shared: true });
  const hers = await bea.ok("threads.create", { requestId: requestId() });
  const there = await bea.follow(hers.id);
  const { command, alive, cleanUp: stopOwn } = testSleeper(2743);

  try {
    const started = await tool(bea, there, "bash", {
      command,
      run_in_background: true,
    });
    expect(String(started.output)).toContain("Started in the background as b1");
    await expect.poll(alive).toBe(true);
    // Do Code can no longer act for her once she is removed, so Machines stops it.
    const member = (await people.bea.call("GET", "/shell/me")).body.me
      .id as string;
    expect(
      (await people.ada.call("DELETE", `/shell/members/${member}`)).status,
    ).toBe(200);
    await waitUntil(() => !alive(), 30_000);
  } finally {
    stopOwn();
  }
});

test("a member with no computer and none shared has a thread with no machine", async () => {
  const { bea } = await start();
  const thread = await bea.ok("threads.create", { requestId: requestId() });
  const view = await bea.follow(thread.id);
  // The agent answers, with no tool that needs a machine, and says how to get one.
  const offered = await answer(bea, view, "/tools");
  expect(offered).toMatch(/^The tools offered:/);
  for (const name of MACHINE_TOOLS)
    expect(offered).not.toMatch(new RegExp(`\\b${name}\\b`));
  const told = await answer(bea, view, "/prompt machines");
  expect(told).toContain("You have no machine to work on");
  expect(told).toContain(
    "pair a computer of their own in the Machines app, or have one shared with them",
  );
  expect(await answer(bea, view, "hello")).toContain("hello");
  expect(toolsOf(view.state!)).toEqual([]);
});

test("a member's thread works on a computer of hers, else on one shared with her, and the agent is told each is a person's own", async () => {
  const { bea, viaAda, viaBea, server } = await start();
  // Shared by the owner, the server's computer is her threads' machine.
  await viaAda.ok("update", { machine: server.id, shared: true });
  const first = await bea.ok("threads.create", { requestId: requestId() });
  const there = await bea.follow(first.id);
  expect(await tool(bea, there, "bash", { command: "pwd" })).toMatchObject({
    status: "done",
    output: `${server.home}\n`,
  });
  // Once she has one of her own, a thread she starts works there.
  const enrolled = await viaBea.ok("enroll", {
    name: "bea-laptop",
    requestId: "bea-1",
  });
  const laptop = startDaemon(enrolled.server, enrolled.token);
  await online(viaBea, (one) => one.id === enrolled.machine.id);
  const second = await bea.ok("threads.create", { requestId: requestId() });
  const hers = await bea.follow(second.id);
  expect(await tool(bea, hers, "bash", { command: "pwd" })).toMatchObject({
    status: "done",
    output: `${laptop.home}\n`,
  });
  // The first goes on where it settled.
  expect(await tool(bea, there, "bash", { command: "pwd" })).toMatchObject({
    output: `${server.home}\n`,
  });
  // What the agent is told of each is the same, and true: a person's own computer, the one the
  // thread works on, to look at before touching; the server's no different from her laptop.
  const ADVICE =
    "it has someone's files and logins on it: look before you touch, and consider a worktree instead of working in their checkout";
  const onServer = await answer(bea, there, "/prompt machines");
  expect(onServer).toContain(
    `- server: a person's own computer, the one this thread works on; ${ADVICE}`,
  );
  expect(onServer).toContain(
    "Calls run on server unless you pass `machine` to name another.",
  );
  const onLaptop = await answer(bea, hers, "/prompt machines");
  expect(onLaptop).toContain(
    `- bea-laptop: a person's own computer, the one this thread works on; ${ADVICE}`,
  );
  expect(onLaptop).toContain(
    `- server: a person's own computer: use it only when it is named, by a person or by what you remember about where their work lives; ${ADVICE}`,
  );
  for (const told of [onServer, onLaptop])
    expect(told).not.toContain("started empty");
});

test("a command for a computer whose program is not running does not run, and says so", async () => {
  const { bea, viaBea } = await start();
  const enrolled = await viaBea.ok("enroll", {
    name: "bea-desk",
    requestId: "bea-desk",
  });
  const desk = startDaemon(enrolled.server, enrolled.token);
  await online(viaBea, (one) => one.id === enrolled.machine.id);
  const thread = await bea.ok("threads.create", { requestId: requestId() });
  const view = await bea.follow(thread.id);
  expect(await tool(bea, view, "bash", { command: "pwd" })).toMatchObject({
    status: "done",
    output: `${desk.home}\n`,
  });
  desk.child.kill("SIGTERM");
  await waitUntil(async () => {
    const { output } = await viaBea.call("list", {});
    return output.machines.some(
      (one: { id: string; online: boolean }) =>
        one.id === enrolled.machine.id && !one.online,
    );
  }, 30_000);
  expect(await tool(bea, view, "bash", { command: "pwd" })).toMatchObject({
    status: "error",
    notRun: true,
    output:
      "Nothing ran: bea-desk is offline. Nothing runs there until its program is running again.",
  });
});

test("the owner signs up on a fresh server and sends at once: her command waits for the server's computer, and runs there", async () => {
  // Its daemon is held back until a moment after she has sent.
  const home = tempDir("home");
  writeFileSync(join(home, "held"), "");
  const two = await withTwo({
    apps: appsDir(doCodeApp, machinesApp, proberApp),
    env: { ...echoEnv, HOME: home, BB_MACHINES_SERVER_DAEMON: heldDaemon },
  });
  await two.platform.waitFor(/\[do-code\] ready/, 60_000);
  const ada = new Client(two.platform, two.ada, two.workspace);
  const via = new Via(two.platform, two.ada, two.workspace);
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const sent = tool(ada, view, "bash", { command: "echo hi; pwd" });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  const { output } = await via.call("list", {});
  expect(
    output.machines.filter((one: { online: boolean }) => one.online),
  ).toEqual([]);
  rmSync(join(home, "held"));
  const echoed = await sent;
  expect(echoed, JSON.stringify(echoed)).toMatchObject({ status: "done" });
  expect(String(echoed.output)).toBe(`hi\n${home}\n`);
});
