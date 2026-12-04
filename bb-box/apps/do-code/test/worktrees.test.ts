/**
 * The worktrees a person's threads made, through Do Code's catalog on a real platform with
 * Machines: each person lists and removes their own and nobody else's, a thread's reader and the
 * server's owner included, and the rules the server sweeps them by are its owner's to set. The
 * sweep reaches each worktree through a thread of whoever made it, as them. Ada is the server's
 * owner, Bea a member; the server's computer is shared with her, and both their threads work
 * there.
 */
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, expect, test } from "vitest";
import { cleanUp, type Running, withTwo } from "../../../platform/test/platform.ts";
import { stopDaemons } from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

let platform: Running;
let ada: Client;
let bea: Client;
let home: string;

beforeAll(async () => {
  const two = await withTwo(withComputer(echoEnv));
  platform = two.platform;
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  home = (await serversComputer(platform, two.ada, two.workspace, true)).home!;
  ada = new Client(platform, two.ada, two.workspace);
  bea = new Client(platform, two.bea, two.workspace);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
});

/** Run one tool in a thread by the echo model's `/tool`, as the thread's creator. */
async function tool(client: Client, threadId: string, name: string, args: unknown) {
  const view = await client.follow(threadId);
  const before = view.state === undefined ? 0 : toolsOf(view.state).length;
  await client.ok("threads.send", {
    threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  const state = await view.until(
    (one: ThreadState) => settled(one) && toolsOf(one).length > before,
    60_000,
  );
  const call = toolsOf(state).at(-1)!;
  expect(call.status, String(call.output)).toBe("done");
  return String(call.output);
}

const threadOf = async (client: Client) =>
  ((await client.ok("threads.create", { requestId: requestId() })) as { id: string }).id;

/** A worktree of the demo repository on `branch`, made by the thread's agent: its path. */
async function worktreeIn(client: Client, threadId: string, branch: string) {
  await tool(client, threadId, "worktree", { repository: `${home}/src/demo`, branch });
  const { resources } = (await client.ok("resources.list", { threadId })) as {
    resources: { kind: string; data: { path: string } }[];
  };
  return resources.find((one) => one.kind === "worktree")!.data.path;
}

type Listed = {
  worktrees: { machineId: string; path: string; branch: string; thread: { id: string } | null }[];
  unreachable: unknown[];
  rules: Record<string, unknown>;
  lastRun: { results: { path: string; outcome: string; reason: string }[] } | null;
};
const listOf = async (client: Client) => (await client.ok("git.listWorktrees", {})) as Listed;
const pathsOf = (listed: Listed) => listed.worktrees.map((one) => one.path);

test("a person lists and removes the worktrees their threads made and nobody else's; the rules are the owner's, and the sweep reaches each as whoever made it", async () => {
  const adas = await threadOf(ada);
  await tool(ada, adas, "bash", {
    command: [
      "mkdir -p src/demo && cd src/demo && git init -q -b main",
      "echo one > a.txt && git add a.txt",
      "git -c user.email=ada@example.com -c user.name=Ada commit -qm one",
    ].join(" && "),
  });
  const adasPath = await worktreeIn(ada, adas, "adas");
  const beas = await threadOf(bea);
  const beasPath = await worktreeIn(bea, beas, "beas");
  const there = async (path: string) =>
    (
      await tool(ada, adas, "bash", { command: `test -d ${path} && echo there || echo gone` })
    ).trim();

  // Each sees her own, with its thread, and not the other's: Bea reads Ada's thread, and Ada is
  // the server's owner.
  const adasList = await listOf(ada);
  expect(adasList.worktrees).toMatchObject([
    { path: adasPath, branch: "adas", thread: { id: adas } },
  ]);
  expect(adasList.unreachable).toEqual([]);
  const beasList = await listOf(bea);
  expect(beasList.worktrees).toMatchObject([
    { path: beasPath, branch: "beas", thread: { id: beas } },
  ]);
  expect((await bea.ok("threads.access", { threadId: adas })) as object).toMatchObject({
    writes: false,
  });

  // Neither removes the other's: it is not a worktree either knows, and it stays.
  const [adasOne] = adasList.worktrees;
  const [beasOne] = beasList.worktrees;
  expect(
    await bea.ok("git.removeWorktrees", {
      worktrees: [{ machineId: adasOne!.machineId, path: adasPath }],
    }),
  ).toMatchObject({ results: [{ outcome: "failed", reason: "not a known worktree" }] });
  expect(
    await ada.ok("git.removeWorktrees", {
      worktrees: [{ machineId: beasOne!.machineId, path: beasPath }],
    }),
  ).toMatchObject({ results: [{ outcome: "failed", reason: "not a known worktree" }] });
  expect([await there(adasPath), await there(beasPath)]).toEqual(["there", "there"]);

  // The rules are the owner's: Bea may read them, not set them or sweep by them.
  for (const [op, input] of [
    ["git.setWorktreeRules", { rules: { ...beasList.rules, archivedDays: 0 } }],
    ["git.sweepWorktrees", {}],
  ] as const) {
    const { status, body } = await bea.call(op, input);
    expect([status, body.error.message], op).toEqual([
      403,
      'You need "Owner only: change what everyone shares" for this.',
    ]);
  }

  // Ada's rule takes Bea's worktree once her thread is archived, done as Bea; Ada is told
  // nothing of it, and Bea is.
  await ada.ok("git.setWorktreeRules", { rules: { ...adasList.rules, archivedDays: 0 } });
  await bea.ok("threads.archive", { threadId: beas });
  expect(await ada.ok("git.sweepWorktrees", {})).toMatchObject({ by: "now", results: [] });
  expect([await there(adasPath), await there(beasPath)]).toEqual(["there", "gone"]);
  const after = await listOf(bea);
  expect(after.worktrees).toEqual([]);
  expect(after.lastRun?.results).toMatchObject([
    { path: beasPath, outcome: "removed", reason: "archived" },
  ]);
  expect((await listOf(ada)).lastRun?.results).toEqual([]);

  // Ada removes her own.
  expect(
    await ada.ok("git.removeWorktrees", {
      worktrees: [{ machineId: adasOne!.machineId, path: adasPath }],
    }),
  ).toMatchObject({ results: [{ path: adasPath, outcome: "removed" }] });
  expect(await there(adasPath)).toBe("gone");
  expect(pathsOf(await listOf(ada))).toEqual([]);
});
