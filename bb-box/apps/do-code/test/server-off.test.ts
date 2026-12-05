/**
 * Do Code on a server whose own computer is turned off (`BB_MACHINES_SERVER_COMPUTER=0`), through
 * a real platform with Do Code and Machines: the owner has no computer until she pairs one. A
 * thread is made and answered all the same; what needs a machine says to pair a computer in
 * Machines; once she has one, the same thread works there. On a server that had its computer,
 * a thread that worked there says why nothing runs, and no new thread is given it.
 */
import { afterEach, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  restartPort,
  startPlatform,
  tempDir,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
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

afterEach(async () => {
  await stopDaemons();
  await cleanUp();
});

const OFF = { BB_MACHINES_SERVER_COMPUTER: "0" };
const NO_MACHINE =
  "This thread has no machine to work on: the person who started it has no computer here. They can pair one of their own in the Machines app, or have one shared with them; this thread then works on it.";
const OFF_WORDS =
  "server is the computer bb box runs on, and this server is set to run no commands there (BB_MACHINES_SERVER_COMPUTER=0).";
const MACHINE_TOOLS = ["bash", "edit", "read", "write"];

/** Run one tool by the echo model's `/tool`, and the call once it has ended. */
const tool = async (
  client: Client,
  view: View,
  name: string,
  args: unknown,
) => {
  const before = view.state === undefined ? 0 : toolsOf(view.state).length;
  await client.ok("threads.send", {
    threadId: view.threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (found) => settled(found) && toolsOf(found).length > before,
    60_000,
  );
  return toolsOf(state).at(-1)!;
};

/** What the agent answers to `text`: the words of its reply. */
const answer = async (client: Client, view: View, text: string) => {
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

/** A computer of Ada's, enrolled and online: her laptop. */
const pairLaptop = async (via: Via) => {
  const enrolled = await via.ok("enroll", {
    name: "ada-laptop",
    requestId: "ada-laptop",
  });
  const laptop = startDaemon(enrolled.server, enrolled.token);
  await online(via, (one) => one.id === enrolled.machine.id);
  return laptop;
};

test("on a server whose own computer is turned off, the owner has no computer: her thread is answered, says to pair one in Machines, and works on the one she pairs", async () => {
  const two = await withTwo({
    apps: appsDir(doCodeApp, machinesApp, proberApp),
    env: { ...echoEnv, HOME: tempDir("home"), ...OFF },
  });
  await two.platform.waitFor(/\[do-code\] ready/, 60_000);
  const ada = new Client(two.platform, two.ada, two.workspace);
  const via = new Via(two.platform, two.ada, two.workspace);
  await ready(via);
  // Nothing to pick on the new thread's page.
  expect(await ada.ok("machines.list", {})).toMatchObject({ machines: [] });

  const made = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(made.id);
  expect(await answer(ada, view, "hello")).toContain("hello");
  const offered = await answer(ada, view, "/tools");
  for (const name of MACHINE_TOOLS)
    expect(offered).not.toMatch(new RegExp(`\\b${name}\\b`));
  expect(await answer(ada, view, "/prompt machines")).toContain(
    "the person who started this thread can pair a computer of their own in the Machines app, or have one shared with them, and this thread then works on it.",
  );
  // Asked for anyway, a command does not run, and says what to do.
  expect(await tool(ada, view, "bash", { command: "pwd" })).toMatchObject({
    status: "error",
    notRun: true,
    output: NO_MACHINE,
  });

  // Once she pairs one, the same thread works there.
  const laptop = await pairLaptop(via);
  expect(await tool(ada, view, "bash", { command: "pwd" })).toMatchObject({
    status: "done",
    output: `${laptop.home}\n`,
  });
});

test("a server that had its computer, started with it turned off: a thread that worked there says why nothing runs, and a new thread is not given it", async () => {
  const home = tempDir("home");
  const dataDir = tempDir("data");
  const apps = appsDir(doCodeApp, machinesApp, proberApp);
  const first = await withTwo({
    apps,
    dataDir,
    env: { ...echoEnv, HOME: home },
    port: restartPort,
    hold: true,
  });
  await first.platform.waitFor(/\[do-code\] ready/, 60_000);
  const before = new Client(first.platform, first.ada, first.workspace);
  await online(
    new Via(first.platform, first.ada, first.workspace),
    (one) => one.server,
    false,
    60_000,
  );
  const there = await before.ok("threads.create", { requestId: requestId() });
  expect(
    await tool(before, await before.follow(there.id), "bash", {
      command: "pwd",
    }),
  ).toMatchObject({ status: "done" });
  await first.platform.stop();

  const off = await startPlatform({
    apps,
    dataDir,
    env: { ...echoEnv, HOME: home, ...OFF },
    port: restartPort,
    hold: true,
  });
  await off.waitFor(/\[do-code\] ready/, 60_000);
  const ada = new Client(off, first.ada, first.workspace);
  const via = new Via(off, first.ada, first.workspace);
  await ready(via);

  // The thread that worked there: nothing runs, and it says why. Its card is told the same.
  const settledThere = await ada.follow(there.id);
  expect(
    await tool(ada, settledThere, "bash", { command: "pwd" }),
  ).toMatchObject({
    status: "error",
    notRun: true,
    output: `Nothing ran: ${OFF_WORDS}`,
  });
  expect(
    await ada.ok("machines.current", { threadId: there.id }),
  ).toMatchObject({ machine: { name: "server", off: OFF_WORDS }, lost: null });

  // A new thread is not given it: she has no machine, and is told why the server's is none.
  const made = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(made.id);
  const told = await answer(ada, view, "/prompt machines");
  expect(told).toContain("You have no machine to work on");
  expect(told).toContain(OFF_WORDS);
  expect(await tool(ada, view, "bash", { command: "pwd" })).toMatchObject({
    status: "error",
    notRun: true,
    output: NO_MACHINE,
  });
  // Named, it says why nothing runs there.
  expect(
    await tool(ada, view, "bash", { command: "pwd", machine: "server" }),
  ).toMatchObject({ output: `Nothing ran: ${OFF_WORDS}` });

  // With a computer of her own, a new thread is given that one, not the server's, older as it is.
  const laptop = await pairLaptop(via);
  const next = await ada.ok("threads.create", { requestId: requestId() });
  expect(
    await tool(ada, await ada.follow(next.id), "bash", { command: "pwd" }),
  ).toMatchObject({ status: "done", output: `${laptop.home}\n` });
});
