/**
 * The worktrees a person's threads made, through Agents' catalog on a real platform with
 * Machines: each person lists and removes their own and nobody else's, a thread's reader and the
 * server's owner included, and the rules the server sweeps them by are its owner's to set. The
 * sweep reaches each worktree through a thread of whoever made it, as them. Ada is the server's
 * owner, Bea a member; the server's computer is shared with her, and both their threads work
 * there.
 */
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  cleanUp,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { stopDaemons, Via } from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

let platform: Running;
let ada: Client;
let bea: Client;
let home: string;
/** The server's computer as Machines knows it, changed by its owner, Ada. */
let computer: { id: string; name: string };
let machinesAsAda: Via;

beforeAll(async () => {
  const two = await withTwo(withComputer(echoEnv));
  platform = two.platform;
  await platform.waitFor(/\[agents\] ready/, 60_000);
  const server = await serversComputer(platform, two.ada, two.workspace, true);
  home = server.home!;
  computer = server;
  machinesAsAda = new Via(platform, two.ada, two.workspace);
  ada = new Client(platform, two.ada, two.workspace);
  bea = new Client(platform, two.bea, two.workspace);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
});

/** Run one tool in a thread by the echo model's `/tool`, as the thread's creator. */
async function tool(
  client: Client,
  threadId: string,
  name: string,
  args: unknown,
) {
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
  (
    (await client.ok("threads.create", { requestId: requestId() })) as {
      id: string;
    }
  ).id;

/** A worktree of the demo repository on `branch`, made by the thread's agent: its path. */
async function worktreeIn(client: Client, threadId: string, branch: string) {
  await tool(client, threadId, "worktree", {
    repository: `${home}/src/demo`,
    branch,
  });
  const { resources } = (await client.ok("resources.list", { threadId })) as {
    resources: { kind: string; data: { path: string } }[];
  };
  return resources.find((one) => one.kind === "worktree")!.data.path;
}

/** The demo repository in the home of the server's computer, made by Ada's thread once. */
async function demoIn(threadId: string) {
  await tool(ada, threadId, "bash", {
    command: `test -d src/demo/.git || (${[
      "mkdir -p src/demo && cd src/demo && git init -q -b main",
      "echo one > a.txt && git add a.txt",
      "git -c user.email=ada@example.com -c user.name=Ada commit -qm one",
    ].join(" && ")})`,
  });
}

type Listed = {
  worktrees: {
    machineId: string;
    machine: string;
    path: string;
    branch: string;
    thread: { id: string } | null;
  }[];
  unreachable: { machineId: string; machine: string; reason: string }[];
  rules?: Record<string, unknown>;
  lastRun?: {
    results: {
      machine: string;
      path: string;
      outcome: string;
      reason: string;
    }[];
  } | null;
};
const listOf = async (client: Client) =>
  (await client.ok("git.listWorktrees", {})) as Listed;
const pathsOf = (listed: Listed) => listed.worktrees.map((one) => one.path);

test("a person lists and removes the worktrees their threads made and nobody else's; the rules are the owner's, and the sweep reaches each as whoever made it", async () => {
  const adas = await threadOf(ada);
  await demoIn(adas);
  const adasPath = await worktreeIn(ada, adas, "adas");
  const beas = await threadOf(bea);
  const beasPath = await worktreeIn(bea, beas, "beas");
  const there = async (path: string) =>
    (
      await tool(ada, adas, "bash", {
        command: `test -d ${path} && echo there || echo gone`,
      })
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
  expect(
    (await bea.ok("threads.access", { threadId: adas })) as object,
  ).toMatchObject({
    writes: false,
  });

  // Neither removes the other's: it is not a worktree either knows, and it stays.
  const [adasOne] = adasList.worktrees;
  const [beasOne] = beasList.worktrees;
  expect(
    await bea.ok("git.removeWorktrees", {
      worktrees: [{ machineId: adasOne!.machineId, path: adasPath }],
    }),
  ).toMatchObject({
    results: [{ outcome: "failed", reason: "not a known worktree" }],
  });
  expect(
    await ada.ok("git.removeWorktrees", {
      worktrees: [{ machineId: beasOne!.machineId, path: beasPath }],
    }),
  ).toMatchObject({
    results: [{ outcome: "failed", reason: "not a known worktree" }],
  });
  expect([await there(adasPath), await there(beasPath)]).toEqual([
    "there",
    "there",
  ]);

  // The rules are the owner's: Bea is not told them, nor how they last ran, and may not set
  // them or sweep by them.
  expect(beasList).not.toHaveProperty("rules");
  expect(beasList).not.toHaveProperty("lastRun");
  expect(adasList.rules).toMatchObject({ archivedDays: null });
  for (const [op, input] of [
    ["git.setWorktreeRules", { rules: { ...adasList.rules, archivedDays: 0 } }],
    ["git.sweepWorktrees", {}],
  ] as const) {
    const { status, body } = await bea.call(op, input);
    expect([status, body.error.message], op).toEqual([
      403,
      'You need "Owner only: change what everyone shares" for this.',
    ]);
  }

  // Ada's rule takes Bea's worktree once her thread is archived, done as Bea; Ada is told
  // nothing of it, and Bea finds it gone from her list.
  await ada.ok("git.setWorktreeRules", {
    rules: { ...adasList.rules, archivedDays: 0 },
  });
  await bea.ok("threads.archive", { threadId: beas });
  expect(await ada.ok("git.sweepWorktrees", {})).toMatchObject({
    by: "now",
    results: [],
  });
  expect([await there(adasPath), await there(beasPath)]).toEqual([
    "there",
    "gone",
  ]);
  const after = await listOf(bea);
  expect(after.worktrees).toEqual([]);
  expect(after).not.toHaveProperty("lastRun");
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

test("a renamed computer keeps its worktrees: listed, removed and swept by its id; one read-only or no longer shared is listed with why it cannot be reached", async () => {
  // Only what this test makes is looked at: a test before it that failed may have left its own.
  const before = new Set([
    ...pathsOf(await listOf(ada)),
    ...pathsOf(await listOf(bea)),
  ]);
  const made = (listed: Listed) =>
    listed.worktrees.filter((one) => !before.has(one.path));
  const madePaths = (listed: Listed) => made(listed).map((one) => one.path);
  const one = await threadOf(ada);
  const two = await threadOf(ada);
  await demoIn(one);
  const beas = await threadOf(bea);
  const onePath = await worktreeIn(ada, one, "renamed-one");
  const twoPath = await worktreeIn(ada, two, "renamed-two");
  const beasPath = await worktreeIn(bea, beas, "renamed-beas");
  const there = async (path: string) =>
    (
      await tool(ada, one, "bash", {
        command: `test -d ${path} && echo there || echo gone`,
      })
    ).trim();

  // Ada renames the computer in Machines; its id stays.
  await machinesAsAda.ok("update", {
    machine: computer.id,
    name: "renamed-box",
  });
  const listed = await listOf(ada);
  expect(listed.unreachable).toEqual([]);
  expect(made(listed)).toMatchObject([
    { path: onePath, machine: "renamed-box" },
    { path: twoPath, machine: "renamed-box" },
  ]);
  const { machineId } = made(listed)[0]!;

  // Removed by its id, under its new name.
  expect(
    await ada.ok("git.removeWorktrees", {
      worktrees: [{ machineId, path: onePath }],
    }),
  ).toMatchObject({
    results: [{ path: onePath, machine: "renamed-box", outcome: "removed" }],
  });
  expect(await there(onePath)).toBe("gone");

  // Swept by the rules, as Bea.
  await ada.ok("git.setWorktreeRules", {
    rules: { ...listed.rules, archivedDays: 0 },
  });
  await bea.ok("threads.archive", { threadId: beas });
  await ada.ok("git.sweepWorktrees", {});
  expect(await there(beasPath)).toBe("gone");
  expect(madePaths(await listOf(bea))).toEqual([]);
  await ada.ok("git.setWorktreeRules", { rules: listed.rules });

  // Read-only, it cannot be reached: its worktree is still listed, as last known, and why is said.
  await machinesAsAda.ok("update", { machine: computer.id, readOnly: true });
  const readOnly = await listOf(ada);
  expect(madePaths(readOnly)).toEqual([twoPath]);
  expect(readOnly.unreachable).toEqual([
    {
      machineId,
      machine: "renamed-box",
      reason:
        '"renamed-box" is read-only, so nothing on it is looked at or removed',
    },
  ]);
  expect(
    await ada.ok("git.removeWorktrees", {
      worktrees: [{ machineId, path: twoPath }],
    }),
  ).toMatchObject({
    results: [{ path: twoPath, outcome: "failed", reason: /read-only/ }],
  });
  await machinesAsAda.ok("update", { machine: computer.id, readOnly: false });

  // No longer shared with Bea: hers is listed, and she is told why it cannot be reached.
  const later = await threadOf(bea);
  const laterPath = await worktreeIn(bea, later, "renamed-later");
  await machinesAsAda.ok("update", { machine: computer.id, shared: false });
  const unshared = await listOf(bea);
  expect(madePaths(unshared)).toEqual([laterPath]);
  expect(unshared.unreachable).toEqual([
    {
      machineId,
      machine: "renamed-box",
      reason:
        'whoever made it can no longer use "renamed-box": it was removed, or is no longer shared with them',
    },
  ]);
  await machinesAsAda.ok("update", { machine: computer.id, shared: true });
  expect(madePaths(await listOf(bea))).toEqual([laterPath]);
  expect(madePaths(await listOf(ada))).toEqual([twoPath]);
});

type Card = {
  id: string;
  kind: string;
  detail?: string;
  data: { machineId?: string; machine: string; path: string };
};
const cardsOf = async (threadId: string) =>
  ((await ada.ok("resources.list", { threadId })) as { resources: Card[] })
    .resources;

test("a thread's own worktree goes by its computer's id: after a rename its card's status, diff, commit and remove work, and one written by name is found once and written again", async () => {
  // Shared and writable again, whatever a test before it that failed left it as.
  await machinesAsAda.ok("update", {
    machine: computer.id,
    name: "card-old",
    readOnly: false,
    shared: true,
  });
  const threadId = await threadOf(ada);
  await demoIn(threadId);
  const path = await worktreeIn(ada, threadId, "card-before");
  const worktree = (await cardsOf(threadId)).find(
    (one) => one.kind === "worktree",
  )!;
  expect(worktree.data).toMatchObject({ machine: "card-old", path });
  const machineId = worktree.data.machineId!;
  expect(machineId).toEqual(expect.any(String));
  await tool(ada, threadId, "bash", { command: "echo two > a.txt" });

  // A repository on the list as one was written before ids were kept: by the name alone.
  const repository = `${home}/src/demo`;
  const { id: byName } = (await ada.ok("resources.track", {
    threadId,
    kind: "repository",
    title: "demo",
    detail: `${repository} on card-old`,
    key: `card-old:${repository}`,
    data: { machine: "card-old", path: repository },
  })) as Card;
  await ada.ok("git.status", { threadId, resourceId: byName });
  expect(
    (await cardsOf(threadId)).find((one) => one.id === byName)!.data,
  ).toEqual({
    machineId,
    machine: "card-old",
    path: repository,
  });

  // Renamed: the card's operations find it by its id, and say the name it has now.
  await machinesAsAda.ok("update", { machine: computer.id, name: "card-box" });
  const status = (await ada.ok("git.status", {
    threadId,
    resourceId: worktree.id,
  })) as {
    machine: string;
    state: { files: { path: string }[] };
  };
  expect(status.machine).toBe("card-box");
  expect(JSON.stringify(status)).toContain("a.txt");
  const { patch } = (await ada.ok("git.diff", {
    threadId,
    resourceId: worktree.id,
  })) as {
    patch: string;
  };
  expect(patch).toContain("+two");
  expect(
    await tool(ada, threadId, "commit", {
      resourceId: worktree.id,
      message: "two",
    }),
  ).toContain(`Committed`);
  expect(
    (await ada.ok("git.status", { threadId, resourceId: byName })) as {
      machine: string;
    },
  ).toMatchObject({ machine: "card-box" });
  const cards = await cardsOf(threadId);
  expect(cards.find((one) => one.id === worktree.id)).toMatchObject({
    detail: "card-before on card-box",
    data: { machineId, machine: "card-box", path },
  });
  expect(cards.find((one) => one.id === byName)!.data).toEqual({
    machineId,
    machine: "card-box",
    path: repository,
  });

  // And removed from its card.
  expect(
    await ada.ok("resources.act", {
      threadId,
      resourceId: worktree.id,
      action: "remove",
    }),
  ).toMatchObject({
    message: `Removed the worktree at ${path}. Its branch card-before was kept.`,
  });
  expect(
    (
      await tool(ada, threadId, "bash", {
        command: `test -d ${path} && echo there || echo gone`,
      })
    ).trim(),
  ).toBe("gone");
});
