/**
 * A member's own computer, through Do Code's catalog and the Machines app on a real platform: Bea
 * runs the daemon on a computer (a temporary home here), it pairs by the code it prints, through
 * the public address, on Machines' own page, and her threads work there. Unshared, nobody else sees it; shared with Ada
 * by name, Ada's thread may work there, and both are told what sharing means; read-only refuses
 * every way of changing it; and removing Bea from the workspace revokes it.
 */
import type { ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { pairDaemon, stopDaemons, Via } from "../../machines/test/helpers.ts";
import { serversComputer, withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;
let adaId: string;
let beaId: string;

type Machine = {
  id: string;
  name: string;
  owner: string;
  readOnly: boolean;
  shared: boolean;
  online?: boolean;
  report?: { home: string; platform: string };
  sharedWith?: { id: string; name: string }[];
  sharing?: string;
};

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  await serversComputer(platform, people.ada, ws);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
  adaId = (await people.ada.call("GET", "/shell/me")).body.me.id;
  beaId = (await people.bea.call("GET", "/shell/me")).body.me.id;
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await stopDaemons();
  await cleanUp();
});

const listed = async (client: Client): Promise<Machine[]> =>
  (await client.ok("machines.list", {})).machines;
const named = async (client: Client, name: string) =>
  (await listed(client)).find((one) => one.name === name);

/** Run one tool in a thread by the echo model's `/tool`, and the call once it has ended. */
async function tool(
  client: Client,
  threadId: string,
  name: string,
  args: unknown,
) {
  const view = await client.follow(threadId);
  const before = toolsOf(view.state!).length;
  await client.ok("threads.send", {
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
async function thread(client: Client) {
  const made = (await client.ok("threads.create", {
    requestId: requestId(),
  })) as { id: string };
  return made.id;
}

let laptop: Awaited<ReturnType<typeof pairDaemon>>;
let machine: Machine;
/** Its id in Machines, for the calls an app's backend and Machines' page make there. */
const key = () => machine.id.slice("machines:".length);
/** Machines' own page, as Bea or Ada: where a computer is paired and looked after. */
const page = (person: "ada" | "bea") => new Via(platform, people[person], ws);

describe("a member's own computer", () => {
  test("pairs by the code its daemon prints, through the public address, and her thread runs there", async () => {
    // The line she runs, from the server's public address; the script it fetches is served there.
    const install = await page("bea").pageOk("install", {});
    expect(install).toEqual({
      command: `curl -fsSL ${platform.url}/open/machines/install.sh | sh`,
      server: `${platform.url}/open/machines`,
    });
    const script = await (await fetch(`${install.server}/install.sh`)).text();
    expect(script).toContain(`curl -fsSL "${install.server}/daemon.js"`);

    laptop = await pairDaemon(install.server, "--name", "bea-laptop");
    // The page it sends her to is Machines', in the shell.
    expect(laptop.verifyUrl).toBe(
      `${platform.url}/a/machines/pair?code=${laptop.code}`,
    );
    expect(
      await page("bea").pageOk("pairing.get", { code: laptop.code }),
    ).toMatchObject({
      code: laptop.code,
      name: "bea-laptop",
      home: laptop.home,
      readOnly: false,
    });
    expect(
      await page("bea").pageOk("pairing.confirm", { code: laptop.code }),
    ).toMatchObject({
      name: "bea-laptop",
      owner: beaId,
      shared: false,
    });
    // Do Code lists it among her machines.
    machine = (await named(bea, "bea-laptop"))!;
    expect(machine).toMatchObject({ owner: `user:${beaId}`, shared: false });
    // A code works once.
    expect(
      (await page("bea").page("pairing.get", { code: laptop.code })).body,
    ).toMatchObject({
      error: {
        name: "NotFound",
        message: "That code is not valid or has expired.",
      },
    });
    // Its daemon collects its token and connects.
    await waitUntil(
      async () => (await named(bea, "bea-laptop"))?.online === true,
      30_000,
    );
    expect(await named(bea, "bea-laptop")).toMatchObject({
      report: { home: laptop.home },
      sharedWith: [],
    });

    // Her next thread works on it: her own computer comes before anything shared with her.
    const hers = await thread(bea);
    expect(await tool(bea, hers, "bash", { command: "pwd" })).toMatchObject({
      status: "done",
      output: `${laptop.home}\n`,
    });
  });

  test("unshared, nobody else sees it; shared with Ada by name, her thread may work there, and both are told what sharing means", async () => {
    // Not the owner, not anyone: not listed, not changed, not removed, not named by a thread.
    expect(await named(ada, "bea-laptop")).toBe(undefined);
    for (const [op, input] of [
      ["update", { machine: key(), name: "mine" }],
      ["share", { machine: key(), member: adaId, shared: true }],
      ["delete", { machine: key() }],
    ] as const) {
      expect((await page("ada").page(op, input)).body, op).toMatchObject({
        error: { name: "NotFound" },
      });
    }
    const adas = await thread(ada);
    const refused = await tool(ada, adas, "bash", {
      command: "pwd",
      machine: "bea-laptop",
    });
    expect(refused.status).toBe("error");
    expect(String(refused.output)).toContain(
      'There is no machine called "bea-laptop"',
    );

    // Shared with Ada: what it means, said to Bea as she shares it.
    const shared = await page("bea").pageOk("share", {
      machine: key(),
      member: adaId,
      shared: true,
    });
    expect(shared.sharedWith).toEqual([adaId]);
    expect((await named(bea, "bea-laptop"))?.sharedWith).toEqual([
      { id: adaId, name: "Ada" },
    ]);
    expect(shared.sharing).toBe(
      `Sharing bea-laptop lets whoever it is shared with run commands there, through the apps they use, as the user its program was started by (home ${laptop.home}): they can read and change whatever that user can.`,
    );
    // Ada sees it, is not told whom else it is shared with, and may not change it.
    expect(await named(ada, "bea-laptop")).toMatchObject({
      sharedWith: [],
      shared: false,
    });
    expect(
      (await page("ada").page("update", { machine: key(), name: "mine" })).body,
    ).toMatchObject({
      error: {
        name: "Denied",
        message: "Only whoever bea-laptop belongs to may change it.",
      },
    });
    // Her thread works there when it names it; her threads still work on her own by default.
    expect(
      await tool(ada, adas, "bash", { command: "pwd", machine: "bea-laptop" }),
    ).toMatchObject({
      status: "done",
      output: `${laptop.home}\n`,
    });
  });

  test("read-only, from Bea's choice or the daemon's own, refuses every way of changing it, and still reads", async () => {
    const adas = await thread(ada);
    const on = { machine: "bea-laptop" };
    expect(
      await tool(ada, adas, "write", {
        path: "note.txt",
        content: "kept\n",
        ...on,
      }),
    ).toMatchObject({ status: "done" });
    await page("bea").pageOk("update", { machine: key(), readOnly: true });
    // Through Do Code's tools, in Ada's thread.
    for (const [name, args] of [
      ["bash", { command: "touch ro", ...on }],
      ["write", { path: "ro.txt", content: "x", ...on }],
    ] as const) {
      const call = await tool(ada, adas, name, args);
      expect(call.status, name).toBe("error");
      expect(String(call.output), name).toContain("read-only");
    }
    const read = await tool(ada, adas, "read", { path: "note.txt", ...on });
    expect(read).toMatchObject({ status: "done" });
    expect(String(read.output)).toContain("kept");
    // And every writing operation of Machines' own, from an app's backend for Ada.
    const viaAda = new Via(platform, people.ada, ws);
    const at = (path: string) => `${laptop.home}/${path}`;
    const writing: [string, Record<string, unknown>][] = [
      ["exec.start", { run: "ro", command: "true", waitMs: 0 }],
      [
        "jobs.start",
        { scope: "ro", id: "ro", command: "true", lifeMs: 60_000, waitMs: 0 },
      ],
      ["files.write", { path: at("ro.txt"), data: "" }],
      ["files.mkdir", { path: at("ro"), recursive: true }],
      ["files.remove", { path: at(".bb-box"), recursive: true, force: true }],
      ["files.rename", { path: at(".bb-box"), to: at("moved") }],
      ["files.stage", { path: at("ro.txt"), size: 1 }],
    ];
    for (const [op, input] of writing) {
      expect(
        await viaAda.call(op, { machine: key(), ...input }),
        op,
      ).toMatchObject({
        error: { name: "ReadOnly", message: "bea-laptop is read-only." },
      });
    }
    expect(
      (await viaAda.ok("files.stat", { machine: key(), path: laptop.home }))
        .stat,
    ).toMatchObject({ kind: "directory" });
    await page("bea").pageOk("update", { machine: key(), readOnly: false });
    expect(
      await tool(ada, adas, "bash", { command: "echo writable", ...on }),
    ).toMatchObject({
      status: "done",
      output: "writable\n",
    });

    // A daemon started read-only: so it pairs, and nobody here can lift it.
    const install = await page("bea").pageOk("install", {});
    const reader = await pairDaemon(
      install.server,
      "--name",
      "bea-reader",
      "--read-only",
    );
    expect(
      await page("bea").pageOk("pairing.get", { code: reader.code }),
    ).toMatchObject({
      readOnly: true,
    });
    const paired = await page("bea").pageOk("pairing.confirm", {
      code: reader.code,
    });
    expect(paired.readOnly).toBe(true);
    await waitUntil(
      async () => (await named(bea, "bea-reader"))?.online === true,
      30_000,
    );
    await page("bea").pageOk("update", { machine: paired.id, readOnly: false });
    expect((await named(bea, "bea-reader"))?.readOnly).toBe(true);
    const hers = await thread(bea);
    const ran = await tool(bea, hers, "bash", {
      command: "true",
      machine: "bea-reader",
    });
    expect(ran.status).toBe("error");
    expect(String(ran.output)).toContain("read-only");
  });

  test("removing Bea from the workspace revokes her computers", async () => {
    expect(
      (await people.ada.call("DELETE", `/shell/members/${beaId}`)).status,
    ).toBe(200);
    // Her daemon is told, and forgets its credentials.
    await waitUntil(
      () => /removed from your account/.test(laptop.output()),
      30_000,
    );
    expect(await named(ada, "bea-laptop")).toBe(undefined);
    const adas = await thread(ada);
    const refused = await tool(ada, adas, "bash", {
      command: "pwd",
      machine: "bea-laptop",
    });
    expect(refused.status).toBe("error");
    expect(String(refused.output)).toContain(
      'There is no machine called "bea-laptop"',
    );
  });
});
