/**
 * Machines through a real platform: the server's own computer enrolled as Machines starts, and
 * a second computer enrolled by a token, worked on by the same operations; who may use which;
 * a page refused; the daemon dialling back after Machines restarts.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isOpen, openEvents } from "../../../platform/test/events.ts";
import {
  cleanUp,
  frameCall,
  waitUntil,
} from "../../../platform/test/platform.ts";
import {
  connectAs,
  fakeComputer,
  fakeHello,
  type Machine,
  machinesPid,
  online,
  ready,
  start,
  startDaemon,
  stopDaemons,
  Via,
} from "./helpers.ts";

// Each test starts a platform of its own: it is stopped when the test ends, so that the file
// holds one block of ports at a time while the other suites of the check run beside it.
afterEach(async () => {
  await stopDaemons();
  await cleanUp();
});

/** The same work on any computer: a command, a file written and read, a folder, a job. */
const exercise = async (via: Via, machine: Machine) => {
  const id = machine.id;
  const home = machine.home!;
  const ran = await via.ok("exec.start", {
    machine: id,
    run: `r${Date.now()}`,
    command: "echo hi from $(pwd)",
    waitMs: 25_000,
  });
  expect(ran).toMatchObject({
    done: true,
    exitCode: 0,
    output: `hi from ${home}\n`,
  });
  await via.ok("files.mkdir", {
    machine: id,
    path: `${home}/work`,
    recursive: true,
  });
  const data = Buffer.from("hello\n").toString("base64");
  await via.ok("files.write", {
    machine: id,
    path: `${home}/work/a.txt`,
    data,
  });
  expect(
    await via.ok("files.read", { machine: id, path: `${home}/work/a.txt` }),
  ).toEqual({
    data,
    size: 6,
  });
  expect(
    (await via.ok("files.stat", { machine: id, path: `${home}/work/a.txt` }))
      .stat,
  ).toMatchObject({ kind: "file", size: 6 });
  expect(
    (await via.ok("files.list", { machine: id, path: `${home}/work` })).entries,
  ).toMatchObject([{ name: "a.txt", kind: "file" }]);
  expect(
    await via.call("files.read", { machine: id, path: `${home}/nothing` }),
  ).toMatchObject({
    error: { name: "NoFile" },
  });
  const job = `j${Date.now()}`;
  const begun = await via.ok("jobs.start", {
    machine: id,
    scope: "test",
    id: job,
    command: "echo one; sleep 1; echo two",
    lifeMs: 60_000,
    waitMs: 0,
  });
  expect(begun.state).toBe("running");
  const followed = await via.ok("jobs.follow", {
    machine: id,
    scope: "test",
    id: job,
    from: begun.next,
    waitMs: 10_000,
  });
  expect(followed).toMatchObject({ state: "exited", exitCode: 0 });
  expect(begun.output + followed.output).toBe("one\ntwo\n");
  // The same (scope, id) again is followed, not run twice.
  const again = await via.ok("jobs.start", {
    machine: id,
    scope: "test",
    id: job,
    command: "echo three",
    lifeMs: 60_000,
    waitMs: 5_000,
  });
  expect(again).toMatchObject({ state: "exited", output: "one\ntwo\n" });
};

describe("Machines", () => {
  test("the server's computer enrolls itself, is the owner's, and is worked on", async () => {
    const { platform, ada, bea, workspace, home } = await start();
    const viaAda = new Via(platform, ada, workspace);
    const server = await online(viaAda, (one) => one.server);
    const { me } = (await ada.call("GET", "/shell/me")).body;
    expect(server).toMatchObject({
      owner: me.id,
      shared: false,
      readOnly: false,
      home,
    });
    // Home is browser UI as box, not Machines' own frame. Its only route lists the
    // signed-in member's items and cannot be turned into a pairing or command call.
    expect(
      (await ada.call("POST", "/shell/items/machines")).body,
    ).toMatchObject({
      summary: "1 of 1 online",
      items: [{ label: server.name, detail: "Online" }],
    });
    expect((await bea.call("POST", "/shell/items/machines")).body).toEqual({
      summary: "0 of 0 online",
      items: [],
    });
    expect(
      (
        await ada.call("POST", "/shell/items/machines", {
          operation: "pairing.confirm",
        })
      ).body.items,
    ).toBeDefined();
    await exercise(viaAda, server);

    // A page lists computers, and is refused commands, files and jobs: they go through its app.
    const listed = await viaAda.page("list", {});
    expect(listed.status).toBe(200);
    const refused = await viaAda.page("exec.start", {
      machine: server.id,
      run: "page",
      command: "id",
      waitMs: 0,
    });
    expect(refused).toMatchObject({
      status: 422,
      body: { error: { name: "Denied" } },
    });
    expect(
      (
        await viaAda.page("files.read", {
          machine: server.id,
          path: `${home}/x`,
        })
      ).body,
    ).toMatchObject({ error: { name: "Denied" } });

    // A member does not see it, and is refused on it, until its owner shares it.
    const viaBea = new Via(platform, bea, workspace);
    expect((await viaBea.ok("list", {})).machines).toEqual([]);
    const stat = { machine: server.id, path: home };
    expect(await viaBea.call("files.stat", stat)).toMatchObject({
      error: { name: "NotFound" },
    });
    expect(
      await viaBea.call("update", { machine: server.id, shared: true }),
    ).toMatchObject({
      error: { name: "NotFound" },
    });
    await viaAda.ok("update", { machine: server.id, shared: true });
    expect((await viaBea.ok("files.stat", stat)).stat).toMatchObject({
      kind: "directory",
    });
    // She may use it; changing it is still its owner's.
    expect(
      await viaBea.call("update", { machine: server.id, readOnly: true }),
    ).toMatchObject({
      error: { name: "Denied" },
    });
    // Read-only refuses commands and changes, and still reads.
    await viaAda.ok("update", { machine: server.id, readOnly: true });
    expect(
      await viaBea.call("exec.start", {
        machine: server.id,
        run: "ro",
        command: "true",
        waitMs: 0,
      }),
    ).toMatchObject({ error: { name: "ReadOnly" } });
    expect((await viaBea.ok("files.stat", stat)).stat).toMatchObject({
      kind: "directory",
    });
    await viaAda.ok("update", {
      machine: server.id,
      shared: false,
      readOnly: false,
    });
    expect(await viaBea.call("files.stat", stat)).toMatchObject({
      error: { name: "NotFound" },
    });
  });

  test("a second computer enrolled by token is worked on the same way, and dials back after Machines restarts", async () => {
    const { platform, ada, bea, workspace } = await start();
    const viaBea = new Via(platform, bea, workspace);
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaBea);
    const enrolled = await viaBea.ok("enroll", {
      name: "bea-laptop",
      requestId: "r1",
    });
    expect(enrolled.server).toBe(`${platform.url}/open/machines`);
    // The same request gives the same machine, with a new token; the first is no longer good.
    const again = await viaBea.ok("enroll", {
      name: "bea-laptop",
      requestId: "r1",
    });
    expect(again.machine.id).toBe(enrolled.machine.id);
    const daemon = startDaemon(again.server, again.token);
    const laptop = await online(
      viaBea,
      (one) => one.id === enrolled.machine.id,
    );
    expect(laptop).toMatchObject({
      name: "bea-laptop",
      home: daemon.home,
      server: false,
    });
    await exercise(viaBea, laptop);
    // Its owner's alone: unseen by the server's owner, until shared.
    expect(await viaAda.call("get", { machine: laptop.id })).toMatchObject({
      error: { name: "NotFound" },
    });
    // A spent token is spent.
    const spent = await fetch(`${enrolled.server}/api/computers/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: again.token, home: "/tmp" }),
    });
    expect(spent.status).toBe(403);

    // A job left running while Machines is killed is followed after it is back.
    const begun = await viaBea.ok("jobs.start", {
      machine: laptop.id,
      scope: "restart",
      id: "slow",
      command: "sleep 4; echo done",
      lifeMs: 60_000,
      waitMs: 0,
    });
    expect(begun.state).toBe("running");
    const before = machinesPid(platform);
    process.kill(before, "SIGKILL");
    await waitUntil(() => {
      try {
        return machinesPid(platform) !== before;
      } catch {
        return false;
      }
    }, 30_000);
    await online(viaBea, (one) => one.id === laptop.id, false, 60_000);
    const followed = await viaBea.ok("jobs.follow", {
      machine: laptop.id,
      scope: "restart",
      id: "slow",
      from: begun.next,
      waitMs: 15_000,
    });
    expect(followed).toMatchObject({
      state: "exited",
      exitCode: 0,
      output: "done\n",
    });
    // And so does the server's own computer.
    await online(viaAda, (one) => one.server, false, 60_000);

    // Removed by its member: its daemon is told, and forgets its token.
    await viaBea.ok("delete", { machine: laptop.id });
    await waitUntil(() => daemon.child.exitCode !== null, 20_000);
    expect(daemon.output()).toMatch(/removed/);
  });

  test("an app's own computer is refused to another app's backend", async () => {
    const { platform, ada, workspace, home } = await start();
    const prober = new Via(platform, ada, workspace, "prober");
    const other = new Via(platform, ada, workspace, "other");
    await ready(prober);
    const enrolled = await prober.ok(
      "enroll",
      { name: "probe-box", requestId: "p1" },
      true,
    );
    expect(enrolled.machine).toMatchObject({ app: "prober" });
    expect(enrolled.machine.owner).toBeUndefined();
    startDaemon(enrolled.server, enrolled.token);
    const box = await online(
      prober,
      (one) => one.id === enrolled.machine.id,
      true,
    );
    // The prober works on it for a member it names; as itself, it may not run anything.
    await exercise(prober, box);
    expect(
      await prober.call(
        "exec.start",
        { machine: box.id, run: "x", command: "id", waitMs: 0 },
        true,
      ),
    ).toMatchObject({ error: { name: "Denied" } });
    // Another app's backend does not see it, for the owner or as itself.
    expect(
      await other.call("files.stat", { machine: box.id, path: home }),
    ).toMatchObject({
      error: { name: "NotFound" },
    });
    expect(await other.call("get", { machine: box.id }, true)).toMatchObject({
      error: { name: "NotFound" },
    });
    expect((await other.ok("list", {}, true)).machines).toEqual([]);
  });

  test("a value split across two polls stays masked by Agents' masker", async () => {
    const { platform, ada, workspace } = await start();
    const via = new Via(platform, ada, workspace);
    const server = await online(via, (one) => one.server);
    const value = "s3cr3t-value-of-forty-characters-long-ok";
    const { output, chunks, polls } = await via.prober("mask", {
      machine: server.id,
      home: server.home,
      value,
    });
    // It came in two polls, each with part of the value.
    expect(polls.length).toBeGreaterThanOrEqual(2);
    expect(polls.join("")).toBe(`${value}\n`);
    expect(output).toBe("‹TOKEN›\n");
    expect(chunks.join("")).toBe("‹TOKEN›\n");
  });

  test.runIf(process.env.BB_BOX_EXTENDED === "1")(
    "what a call costs",
    async () => {
      const { platform, ada, workspace, home } = await start();
      const via = new Via(platform, ada, workspace);
      const server = await online(via, (one) => one.server);
      writeFileSync(join(home, "probe.txt"), "x".repeat(1024));
      const { report } = await via.prober("measure", {
        machine: server.id,
        quiet: 6,
        held: 20,
      });
      console.log(
        `What a call to Machines costs (ms), on this machine now:\n${JSON.stringify(JSON.parse(report), null, 2)}`,
      );
    },
  );

  test("the topic computers tells whoever may see a computer that it changed, and one who no longer may that it is gone", async () => {
    const { platform, ada, bea, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaAda);
    const adaId = (await ada.call("GET", "/shell/me")).body.me.id as string;
    const beaId = (await bea.call("GET", "/shell/me")).body.me.id as string;
    /** A page of the prober's for a person, following a key of `computers`. */
    const follow = async (person: typeof ada, key: string) => {
      const token = await person.frameToken("prober");
      const live = await openEvents(platform.port, workspace, token);
      if (!isOpen(live)) throw new Error(JSON.stringify(live));
      const answer = await frameCall(
        platform.url,
        token,
        `/api/w/${workspace}/subscribe`,
        {
          connection: live.connection,
          topic: `app.bb.machines/computers/${key}`,
        },
      );
      const heard = () =>
        live.messages
          .filter((message) => message["event"] !== undefined)
          .map(
            (message) =>
              `${message["event"]["type"]} ${message["event"]["machine"]}`,
          );
      return { status: answer.status, heard };
    };
    // Her own key alone.
    expect((await follow(bea, adaId)).status).not.toBe(200);
    const adas = await follow(ada, adaId);
    const beas = await follow(bea, beaId);
    expect(adas.status).toBe(200);
    expect(beas.status).toBe(200);

    const fake = await fakeComputer(viaAda, "told-box");
    await waitUntil(() => adas.heard().includes(`changed ${fake.id}`), 10_000);
    await viaAda.ok("share", { machine: fake.id, member: beaId, shared: true });
    await waitUntil(() => beas.heard().includes(`changed ${fake.id}`), 10_000);
    const count = (heard: string[]) =>
      heard.filter((one) => one === `changed ${fake.id}`).length;
    const [adaBefore, beaBefore] = [count(adas.heard()), count(beas.heard())];
    // Online: both are told.
    const daemon = await connectAs(fake.server, fake.token);
    daemon.socket.send(JSON.stringify(fakeHello(fake.home)));
    await waitUntil(
      () => count(adas.heard()) > adaBefore && count(beas.heard()) > beaBefore,
      10_000,
    );
    // Unshared: Bea is told it is gone; Ada that it changed.
    await viaAda.ok("share", {
      machine: fake.id,
      member: beaId,
      shared: false,
    });
    await waitUntil(() => beas.heard().includes(`removed ${fake.id}`), 10_000);
    await viaAda.ok("delete", { machine: fake.id });
    await waitUntil(() => adas.heard().includes(`removed ${fake.id}`), 10_000);
    // An app's own computer is nobody's page's.
    const own = await viaAda.ok(
      "enroll",
      { name: "app-box", requestId: "own" },
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(
      [...adas.heard(), ...beas.heard()].some((one) =>
        one.endsWith(own.machine.id),
      ),
    ).toBe(false);
    daemon.socket.close();
  });

  test("a page manages its member's computers itself: list, get, enroll, rename, share, read-only, update, remove, install, pairing", async () => {
    const { platform, ada, bea, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaAda);
    const adaId = (await ada.call("GET", "/shell/me")).body.me.id as string;
    const ok = async (via: Via, op: string, input: unknown) => {
      const answered = await via.page(op, input);
      expect(answered.status, `${op}: ${JSON.stringify(answered.body)}`).toBe(
        200,
      );
      return answered.body;
    };
    const made = await ok(viaBea, "enroll", {
      name: "page-box",
      requestId: "page",
    });
    const machine = made.machine.id as string;
    expect(
      (await ok(viaBea, "list", {})).machines.map((one: Machine) => one.id),
    ).toEqual([machine]);
    await ok(viaBea, "get", { machine });
    await ok(viaBea, "update", { machine, name: "renamed", readOnly: true });
    await ok(viaBea, "update", { machine, readOnly: false, shared: true });
    await ok(viaBea, "share", { machine, member: adaId, shared: true });
    await ok(viaBea, "share", { machine, member: adaId, shared: false });
    await ok(viaBea, "daemon.update", { machine });
    await ok(viaBea, "install", {});
    expect(
      (await viaBea.page("pairing.get", { code: "AAAA-AAAA" })).body,
    ).toMatchObject({
      error: { name: "NotFound" },
    });
    // The workspace's owner removes it, shared with her, from her page.
    await ok(viaAda, "delete", { machine });
    expect((await ok(viaBea, "list", {})).machines).toEqual([]);
  });
});
