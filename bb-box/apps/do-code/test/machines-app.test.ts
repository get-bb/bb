/**
 * Do Code on a computer of the Machines app (`DOCODE_SANDBOX=machines`), through a real platform
 * with both backends: a thread the owner starts works on the server's own computer, whose home is
 * a temporary folder here. The prober fixture (apps/machines/test) stands in for the owner's
 * Computers settings, to share the computer.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { appsDir, cleanUp, tempDir, withTwo } from "../../../platform/test/platform.ts";
import {
  machinesApp,
  online,
  proberApp,
  ready,
  stopDaemons,
  Via,
} from "../../machines/test/helpers.ts";
import { Client, doCodeApp, echoEnv, requestId, settled, toolsOf, type View } from "./helpers.ts";

afterAll(async () => {
  await stopDaemons();
  await cleanUp();
});

const start = async (env: Record<string, string> = {}) => {
  const home = tempDir("home");
  const two = await withTwo({
    apps: appsDir(doCodeApp, machinesApp, proberApp),
    env: { ...echoEnv, DOCODE_SANDBOX: "machines", HOME: home, ...env },
  });
  await two.platform.waitFor(/\[do-code\] ready/, 60_000);
  const viaAda = new Via(two.platform, two.ada, two.workspace);
  await ready(viaAda);
  const server = await online(viaAda, (one) => one.server);
  return {
    ...two,
    server,
    viaAda,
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

test("the owner's thread runs commands, and reads, writes and edits files, on the server's computer", async () => {
  const { ada, server } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const echoed = await tool(ada, view, "bash", { command: "echo hi; pwd" });
  expect(echoed, JSON.stringify(echoed)).toMatchObject({ status: "done" });
  expect(String(echoed.output)).toBe(`hi\n${server.home}\n`);
  expect(
    await tool(ada, view, "write", { path: "notes.txt", content: "one\ntwo\n" }),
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

test("a command of two minutes is followed to its end", async () => {
  const { ada } = await start({ DOCODE_FOREGROUND_MS: "200000" });
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const call = await tool(ada, view, "bash", { command: "sleep 120; echo done" }, 200_000);
  expect(call).toMatchObject({ status: "done" });
  expect(String(call.output)).toBe("done\n");
}, 300_000);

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
  await view.until((found) => !found.busy && toolsOf(found)[0]?.status !== "running", 30_000);
  await new Promise((resolve) => setTimeout(resolve, 4000));
  expect(existsSync(mark)).toBe(false);
});

test("a fast command with 5 MB of output is answered with its end, saying how much is left out", async () => {
  const { ada } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const call = await tool(ada, view, "bash", {
    command: "echo begin; head -c 5000000 /dev/zero | tr '\\0' a; echo; echo end",
  });
  expect(call).toMatchObject({ status: "done" });
  const output = String(call.output);
  expect(output.length).toBeLessThan(200_000);
  // As the daemon follows any job: past 1 MiB unread, only the end, and how much was left out.
  expect(output).toMatch(/^\n?\[\d+ bytes of output are not shown here\]\n/);
  expect(output.trimEnd().endsWith("end")).toBe(true);
});

test("a member in the owner's shared thread is refused on the computer until it is shared", async () => {
  const { ada, bea, viaAda, server } = await start();
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  expect(await tool(ada, view, "bash", { command: "echo mine" })).toMatchObject({ status: "done" });
  const theirs = await bea.follow(thread.id);
  const refused = await tool(bea, theirs, "bash", { command: "echo hers" });
  expect(refused.status).toBe("error");
  expect(String(refused.output)).toMatch(/no such computer that you may use/);
  await viaAda.ok("update", { machine: server.id, shared: true });
  const allowed = await tool(bea, theirs, "bash", { command: "echo hers" });
  expect(allowed).toMatchObject({ status: "done", output: "hers\n" });
});
