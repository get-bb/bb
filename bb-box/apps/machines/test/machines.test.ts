/**
 * Machines through a real platform: the server's own computer enrolled as Machines starts, and
 * a second computer enrolled by a token, worked on by the same operations; who may use which;
 * a page refused; the daemon dialling back after Machines restarts.
 */
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { cleanUp, waitUntil } from "../../../platform/test/platform.ts";
import {
  connectAs,
  connectRaw,
  fakeComputer,
  fakeHello,
  type Machine,
  machinesDataDir,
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
  expect(ran).toMatchObject({ done: true, exitCode: 0, output: `hi from ${home}\n` });
  await via.ok("files.mkdir", { machine: id, path: `${home}/work`, recursive: true });
  const data = Buffer.from("hello\n").toString("base64");
  await via.ok("files.write", { machine: id, path: `${home}/work/a.txt`, data });
  expect(await via.ok("files.read", { machine: id, path: `${home}/work/a.txt` })).toEqual({
    data,
    size: 6,
  });
  expect(
    (await via.ok("files.stat", { machine: id, path: `${home}/work/a.txt` })).stat,
  ).toMatchObject({ kind: "file", size: 6 });
  expect((await via.ok("files.list", { machine: id, path: `${home}/work` })).entries).toMatchObject(
    [{ name: "a.txt", kind: "file" }],
  );
  expect(await via.call("files.read", { machine: id, path: `${home}/nothing` })).toMatchObject({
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
    expect(server).toMatchObject({ owner: me.id, shared: false, readOnly: false, home });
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
    expect(refused).toMatchObject({ status: 422, body: { error: { name: "Denied" } } });
    expect(
      (await viaAda.page("files.read", { machine: server.id, path: `${home}/x` })).body,
    ).toMatchObject({ error: { name: "Denied" } });

    // A member does not see it, and is refused on it, until its owner shares it.
    const viaBea = new Via(platform, bea, workspace);
    expect((await viaBea.ok("list", {})).machines).toEqual([]);
    const stat = { machine: server.id, path: home };
    expect(await viaBea.call("files.stat", stat)).toMatchObject({ error: { name: "NotFound" } });
    expect(await viaBea.call("update", { machine: server.id, shared: true })).toMatchObject({
      error: { name: "NotFound" },
    });
    await viaAda.ok("update", { machine: server.id, shared: true });
    expect((await viaBea.ok("files.stat", stat)).stat).toMatchObject({ kind: "directory" });
    // She may use it; changing it is still its owner's.
    expect(await viaBea.call("update", { machine: server.id, readOnly: true })).toMatchObject({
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
    expect((await viaBea.ok("files.stat", stat)).stat).toMatchObject({ kind: "directory" });
    await viaAda.ok("update", { machine: server.id, shared: false, readOnly: false });
    expect(await viaBea.call("files.stat", stat)).toMatchObject({ error: { name: "NotFound" } });
  });

  test("a second computer enrolled by token is worked on the same way, and dials back after Machines restarts", async () => {
    const { platform, ada, bea, workspace } = await start();
    const viaBea = new Via(platform, bea, workspace);
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaBea);
    const enrolled = await viaBea.ok("enroll", { name: "bea-laptop", requestId: "r1" });
    expect(enrolled.server).toBe(`${platform.url}/open/machines`);
    // The same request gives the same machine, with a new token; the first is no longer good.
    const again = await viaBea.ok("enroll", { name: "bea-laptop", requestId: "r1" });
    expect(again.machine.id).toBe(enrolled.machine.id);
    const daemon = startDaemon(again.server, again.token);
    const laptop = await online(viaBea, (one) => one.id === enrolled.machine.id);
    expect(laptop).toMatchObject({ name: "bea-laptop", home: daemon.home, server: false });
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
    expect(followed).toMatchObject({ state: "exited", exitCode: 0, output: "done\n" });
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
    const enrolled = await prober.ok("enroll", { name: "probe-box", requestId: "p1" }, true);
    expect(enrolled.machine).toMatchObject({ app: "prober" });
    expect(enrolled.machine.owner).toBeUndefined();
    startDaemon(enrolled.server, enrolled.token);
    const box = await online(prober, (one) => one.id === enrolled.machine.id, true);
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
    expect(await other.call("files.stat", { machine: box.id, path: home })).toMatchObject({
      error: { name: "NotFound" },
    });
    expect(await other.call("get", { machine: box.id }, true)).toMatchObject({
      error: { name: "NotFound" },
    });
    expect((await other.ok("list", {}, true)).machines).toEqual([]);
  });

  test("a value split across two polls stays masked by Do Code's masker", async () => {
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

  test("what a call costs", async () => {
    const { platform, ada, workspace, home } = await start();
    const via = new Via(platform, ada, workspace);
    const server = await online(via, (one) => one.server);
    writeFileSync(join(home, "probe.txt"), "x".repeat(1024));
    const { report } = await via.prober("measure", { machine: server.id, quiet: 6, held: 20 });
    console.log(
      `What a call to Machines costs (ms), on this machine now:\n${JSON.stringify(JSON.parse(report), null, 2)}`,
    );
  });

  describe("what a daemon, a page or a member cannot do", () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const meOf = async (person: { call: (method: string, path: string) => Promise<any> }) =>
      (await person.call("GET", "/shell/me")).body.me.id as string;

    test("a frame that does not fit the protocol is dropped: Machines and another computer's command carry on, and a daemon that sends many is closed", async () => {
      const { platform, ada, bea, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      const viaBea = new Via(platform, bea, workspace);
      const server = await online(viaAda, (one) => one.server);
      const fake = await fakeComputer(viaBea, "fake-box");
      const daemon = await connectAs(fake.server, fake.token);
      daemon.socket.send(JSON.stringify(fakeHello()));
      await online(viaBea, (one) => one.id === fake.id);
      const pid = machinesPid(platform);
      const running = viaAda.call("exec.start", {
        machine: server.id,
        run: "in-flight",
        command: "sleep 1; echo ok",
        waitMs: 20_000,
      });
      await sleep(200);
      daemon.socket.send(JSON.stringify({ t: "job_end" }));
      daemon.socket.send(JSON.stringify({ t: "job_end", scope: { a: 1 }, job: ["x"] }));
      daemon.socket.send(JSON.stringify({ t: "hello", home: { a: 1 }, platform: 5 }));
      expect(await running).toMatchObject({ output: { done: true, exitCode: 0, output: "ok\n" } });
      expect(machinesPid(platform)).toBe(pid);
      // The hello that did not fit changed nothing.
      expect(await viaBea.ok("get", { machine: fake.id })).toMatchObject({
        platform: "linux",
        home: "/fake/home",
        online: true,
      });
      for (let i = 0; i < 20; i++) daemon.socket.send("{}");
      await waitUntil(() => daemon.closed() !== undefined, 10_000);
      expect(daemon.closed()).toBe(1008);
      expect(machinesPid(platform)).toBe(pid);
    });

    test("a connection replaced by a newer one no longer speaks for its computer, and is cut", async () => {
      const { platform, bea, workspace } = await start();
      const viaBea = new Via(platform, bea, workspace);
      await ready(viaBea);
      const fake = await fakeComputer(viaBea, "stale-box");
      const old = await connectRaw(fake.server, fake.token);
      old.send(JSON.stringify(fakeHello(fake.home, { hostname: "first" })));
      await online(viaBea, (one) => one.id === fake.id);
      const current = await connectAs(fake.server, fake.token);
      current.socket.send(JSON.stringify(fakeHello(fake.home, { hostname: "second" })));
      await waitUntil(
        async () => (await viaBea.ok("get", { machine: fake.id })).hostname === "second",
        10_000,
      );
      old.send(JSON.stringify(fakeHello("/stale/home", { hostname: "STALE" })));
      const pending = viaBea.call("exec.start", {
        machine: fake.id,
        run: "forge",
        command: "hostname",
        waitMs: 10_000,
      });
      let asked: { id: string } | undefined;
      await waitUntil(() => {
        asked = current.got
          .map((frame) => JSON.parse(frame) as { t: string; id: string })
          .find((frame) => frame.t === "exec");
        return asked !== undefined;
      }, 10_000);
      const result = (stdout: string) =>
        JSON.stringify({ t: "exec_result", id: asked!.id, stdout, stderr: "", exitCode: 0 });
      old.send(result("FORGED\n"));
      await sleep(300);
      current.socket.send(result("real\n"));
      expect(await pending).toMatchObject({ output: { done: true, output: "real\n" } });
      expect(await viaBea.ok("get", { machine: fake.id })).toMatchObject({
        hostname: "second",
        home: fake.home,
      });
      await waitUntil(() => old.ended(), 5_000);
      current.socket.close();
    });

    test("an app's own computer is changed by that app's backend as itself: not by a page, nor a member it acts for, nor the owner", async () => {
      const { platform, ada, bea, workspace } = await start();
      const adaProber = new Via(platform, ada, workspace);
      const beaProber = new Via(platform, bea, workspace);
      await ready(adaProber);
      const enrolled = await adaProber.ok("enroll", { name: "probe-box", requestId: "own" }, true);
      const box = enrolled.machine.id as string;
      const bea_ = await meOf(bea);
      const denied = { error: { name: "Denied" } };
      for (const [op, input] of [
        ["update", { machine: box, name: "mine" }],
        ["update", { machine: box, shared: true }],
        ["update", { machine: box, readOnly: true }],
        ["share", { machine: box, member: bea_, shared: true }],
        ["daemon.update", { machine: box }],
        ["delete", { machine: box }],
      ] as const) {
        // Her page, straight to Machines.
        expect((await beaProber.page(op, input)).body, `page ${op}`).toMatchObject(denied);
        // The app's backend, for her; and for the workspace's owner.
        expect(await beaProber.call(op, input), `for Bea ${op}`).toMatchObject(denied);
        expect(await adaProber.call(op, input), `for Ada ${op}`).toMatchObject(denied);
      }
      // She may still see it, as an app's computer she may use.
      expect(await beaProber.ok("get", { machine: box })).toMatchObject({ name: "probe-box" });
      expect(await adaProber.ok("update", { machine: box, name: "renamed" }, true)).toMatchObject({
        name: "renamed",
        shared: false,
      });
      await adaProber.ok("delete", { machine: box }, true);
    });

    test("a staged write is whole or refused, and committed once", async () => {
      const { platform, ada, workspace, home } = await start();
      const via = new Via(platform, ada, workspace);
      const server = await online(via, (one) => one.server);
      const path = join(home, "staged.txt");
      const { handle } = await via.ok("files.stage", { machine: server.id, path, size: 10 });
      const part = (text: string) => ({
        machine: server.id,
        handle,
        seq: 0,
        data: Buffer.from(text).toString("base64"),
      });
      expect(await via.call("files.part", part("short"))).toMatchObject({
        error: { name: "Invalid" },
      });
      await via.ok("files.part", part("0123456789"));
      const commits = await Promise.all([
        via.call("files.commit", { machine: server.id, handle }),
        via.call("files.commit", { machine: server.id, handle }),
      ]);
      expect(commits.filter((one) => one.error === undefined)).toHaveLength(1);
      expect(commits.find((one) => one.error !== undefined)?.error?.name).toMatch(
        /Invalid|NotFound/,
      );
      expect(readFileSync(path, "utf8")).toBe("0123456789");
    });

    test("a member has at most 20 computers, enrolled as well as paired; wrong pairing codes are a handful a minute", async () => {
      const { platform, ada, bea, workspace } = await start();
      const viaBea = new Via(platform, bea, workspace);
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaBea);
      for (let i = 0; i < 20; i++) {
        await viaBea.ok("enroll", { name: `box-${i}`, requestId: `limit-${i}` });
      }
      expect(
        await viaBea.call("enroll", { name: "one-more", requestId: "limit-20" }),
      ).toMatchObject({ error: { name: "Invalid" } });
      // Asked again, one she has is answered as before.
      expect(await viaBea.ok("enroll", { name: "box-0", requestId: "limit-0" })).toMatchObject({
        machine: { name: "box-0" },
      });
      for (let i = 0; i < 5; i++) {
        expect(await viaBea.call("pairing.get", { code: "AAAA-AAAA" })).toMatchObject({
          error: { name: "NotFound" },
        });
      }
      expect(await viaBea.call("pairing.get", { code: "AAAA-AAAA" })).toMatchObject({
        error: { name: "TooMany" },
      });
      expect(await viaBea.call("pairing.confirm", { code: "AAAA-AAAA" })).toMatchObject({
        error: { name: "TooMany" },
      });
      // Another member's guesses are her own.
      expect(await viaAda.call("pairing.get", { code: "AAAA-AAAA" })).toMatchObject({
        error: { name: "NotFound" },
      });
    });

    test("the server's computer failing to start leaves it offline and Machines up", async () => {
      const { platform, ada, workspace } = await start();
      const via = new Via(platform, ada, workspace);
      await online(via, (one) => one.server);
      const folder = join(machinesDataDir(platform), "server-daemon");
      const daemonPid = Number(readFileSync(join(folder, "pid"), "utf8"));
      const before = machinesPid(platform);
      process.kill(before, "SIGKILL");
      process.kill(daemonPid, "SIGTERM");
      // Its folder cannot be made at the next start.
      rmSync(folder, { recursive: true, force: true });
      writeFileSync(folder, "not a folder");
      let after = 0;
      await waitUntil(() => {
        try {
          after = machinesPid(platform);
          return after !== before;
        } catch {
          return false;
        }
      }, 30_000);
      await ready(via);
      await waitUntil(
        () => /could not be started, so it is offline/.test(platform.output()),
        10_000,
      );
      await sleep(1500);
      expect(machinesPid(platform)).toBe(after);
      expect(statSync(folder).isFile()).toBe(true);
      const { machines } = await via.ok("list", {});
      expect(machines.find((one: Machine) => one.server)).toMatchObject({ online: false });
    });
  });
});
