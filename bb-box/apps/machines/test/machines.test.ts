/**
 * Machines through a real platform: the server's own computer enrolled as Machines starts, and
 * a second computer enrolled by a token, worked on by the same operations; who may use which;
 * a page refused; the daemon dialling back after Machines restarts.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isOpen, openEvents } from "../../../platform/test/events.ts";
import { cleanUp, frameCall, waitUntil } from "../../../platform/test/platform.ts";
import {
  connectAs,
  connectRaw,
  fakeComputer,
  fakeHello,
  type Machine,
  machinesDataDir,
  machinesPid,
  machinesStore,
  processesWith,
  online,
  pairDaemon,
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
      expect((await viaBea.page("pairing.confirm", { code: "AAAA-AAAA" })).body).toMatchObject({
        error: { name: "TooMany" },
      });
      // Another member's guesses are her own.
      expect(await viaAda.call("pairing.get", { code: "AAAA-AAAA" })).toMatchObject({
        error: { name: "NotFound" },
      });
    });

    test("one address has at most 5 computers waiting to be paired and starts 20 an hour, so it never takes another's place", async () => {
      // As behind `tailscale serve`: who connected is the last address of X-Forwarded-For.
      const { platform, ada, bea, workspace } = await start({ BB_BOX_TRUST_PROXY: "1" });
      const viaAda = new Via(platform, ada, workspace);
      const viaBea = new Via(platform, bea, workspace);
      await ready(viaAda);
      const pairStart = async (address: string, hostname: string) => {
        const response = await fetch(`${platform.url}/open/machines/api/computers/pair/start`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": address },
          body: JSON.stringify({ hostname, platform: "linux", home: "/home/someone" }),
        });
        return { status: response.status, body: (await response.json()) as any };
      };
      const tooMany = {
        status: 429,
        body: {
          name: "TooMany",
          error:
            "This address has asked to pair too many computers just now. Pair the ones waiting, or try again in an hour.",
        },
      };
      // The reviewer's run: one address asks again and again, anonymously (199 times, within
      // the platform's own burst of 200 per address). Five wait; Machines refuses the rest.
      const asked = [];
      for (let i = 0; i < 199; i++) asked.push(await pairStart("203.0.113.5", `flood-${i}`));
      expect(asked.filter((one) => one.status === 200)).toHaveLength(5);
      expect(asked.at(-1)).toEqual(tooMany);
      // The platform's allowance for that address refills (20 a second) before it asks again.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      // Another address is not held up by it, nor are the 200 places all taken.
      const other = await pairStart("198.51.100.7", "bea-laptop");
      expect(other.status).toBe(200);
      expect(await viaBea.pageOk("pairing.confirm", { code: other.body.code })).toMatchObject({
        name: "bea-laptop",
      });
      // Paired, the five no longer wait; the address asks again until 20 in the hour.
      const codes = asked.filter((one) => one.status === 200).map((one) => one.body.code);
      for (let round = 0; round < 3; round++) {
        for (const [i, code] of codes.entries()) {
          await (i % 2 === 0 ? viaAda : viaBea).pageOk("pairing.confirm", { code });
        }
        codes.length = 0;
        for (let i = 0; i < 5; i++) {
          const more = await pairStart("203.0.113.5", `again-${round}-${i}`);
          expect(more.status).toBe(200);
          codes.push(more.body.code);
        }
      }
      for (const [i, code] of codes.entries()) {
        await (i % 2 === 0 ? viaAda : viaBea).pageOk("pairing.confirm", { code });
      }
      // None waits now, but that is 20 in an hour.
      expect(await pairStart("203.0.113.5", "one-more")).toEqual(tooMany);
    });

    test("a computer is paired by its member's own call from a page, never by an app's backend for her, whatever the case, dash or spaces of its code", async () => {
      const { platform, bea, workspace } = await start();
      const viaBea = new Via(platform, bea, workspace);
      await ready(viaBea);
      const { server } = await viaBea.pageOk("install", {});
      const laptop = await pairDaemon(server, "--name", "asked-laptop");
      expect(await viaBea.call("pairing.confirm", { code: laptop.code })).toMatchObject({
        error: {
          name: "Denied",
          message: "A computer is paired by its member, on a page: not by an app's backend.",
        },
      });
      // Still waiting for her press, and paired by it, however she typed the code: in any case,
      // without its dash, with spaces.
      const bare = laptop.code.replace("-", "");
      for (const typed of [
        bare.toLowerCase(),
        `${bare.slice(0, 4)} ${bare.slice(4)}`,
        laptop.code,
      ]) {
        expect(await viaBea.pageOk("pairing.get", { code: typed })).toMatchObject({
          code: laptop.code,
          name: "asked-laptop",
        });
      }
      expect(
        await viaBea.pageOk("pairing.confirm", { code: ` ${laptop.code.toLowerCase()} ` }),
      ).toMatchObject({ name: "asked-laptop" });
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

  describe("ending access ends the work", () => {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const meOf = async (person: { call: (method: string, path: string) => Promise<any> }) =>
      (await person.call("GET", "/shell/me")).body.me.id as string;
    /** The `sleep <seconds>` processes running now: each test sleeps for numbers of its own. */
    const sleeping = (seconds: number) => processesWith(`sleep\u0000${seconds}\u0000`);
    const gone = (...seconds: number[]) =>
      waitUntil(() => seconds.every((each) => sleeping(each).length === 0), 15_000).catch(() => {
        throw new Error(
          `Still running: ${seconds.filter((each) => sleeping(each).length > 0).join(", ")}`,
        );
      });
    /** A job, a run, and a terminal with a command in it, each sleeping its own number. */
    const startWork = async (
      via: Via,
      machine: string,
      [job, run, terminal]: [number, number, number?],
    ) => {
      await via.ok("jobs.start", {
        machine,
        scope: "work",
        id: `j${job}`,
        command: `sleep ${job}`,
        lifeMs: 600_000,
        waitMs: 0,
      });
      await via.ok("exec.start", { machine, run: `r${run}`, command: `sleep ${run}`, waitMs: 0 });
      if (terminal !== undefined) {
        await via.ok("terminals.open", { machine, scope: "work", id: "t", cols: 80, rows: 24 });
        await via.ok("terminals.write", {
          machine,
          scope: "work",
          id: "t",
          data: Buffer.from(`sleep ${terminal}\n`).toString("base64"),
        });
      }
      const all = [job, run, ...(terminal === undefined ? [] : [terminal])];
      await waitUntil(() => all.every((each) => sleeping(each).length === 1), 15_000).catch(() => {
        throw new Error(
          `Not running once each: ${all.map((each) => `${each}: ${sleeping(each).length}`).join(", ")}`,
        );
      });
    };

    test("runs, jobs, terminals and handles are the member's they were started for", async () => {
      const { platform, ada, bea, workspace, home } = await start();
      const viaAda = new Via(platform, ada, workspace);
      const viaBea = new Via(platform, bea, workspace);
      const server = await online(viaAda, (one) => one.server);
      await viaAda.ok("update", { machine: server.id, shared: true });
      const machine = server.id;
      await startWork(viaAda, machine, [7101, 7102, 7103]);
      writeFileSync(join(home, "ada.txt"), "Ada's\n");
      const { handle } = await viaAda.ok("files.open", { machine, path: `${home}/ada.txt` });

      // Bea names the same ids, through the same app, on a computer both may use.
      expect(
        await viaBea.ok("jobs.follow", { machine, scope: "work", id: "j7101", from: 0, waitMs: 0 }),
      ).toMatchObject({ state: "lost", output: "" });
      expect(
        (await viaBea.ok("jobs.check", { machine, scope: "work", ids: ["j7101"] })).jobs,
      ).toEqual([{ id: "j7101", state: "lost", size: 0 }]);
      await viaBea.ok("jobs.stop", { machine, scope: "work", id: "j7101" });
      expect(
        await viaBea.call("jobs.start", {
          machine,
          scope: "work",
          id: "j7101",
          command: "echo hers",
          lifeMs: 60_000,
          waitMs: 0,
        }),
      ).toMatchObject({ error: { name: "Invalid", message: "The job id j7101 is in use." } });
      expect(await viaBea.call("exec.follow", { machine, run: "r7102", waitMs: 0 })).toMatchObject({
        error: { name: "Lost" },
      });
      await viaBea.ok("exec.cancel", { machine, run: "r7102" });
      expect((await viaBea.ok("terminals.list", { machine, scope: "work" })).terminals).toEqual([]);
      await viaBea.ok("terminals.release", { machine, scope: "work" });
      expect(
        await viaBea.call("files.chunk", { machine, handle, offset: 0, length: 6 }),
      ).toMatchObject({ error: { name: "NotFound" } });
      // Ada's are as they were.
      expect(sleeping(7101)).toHaveLength(1);
      expect(sleeping(7102)).toHaveLength(1);
      expect(sleeping(7103)).toHaveLength(1);
      expect(
        (await viaAda.ok("jobs.check", { machine, scope: "work", ids: ["j7101"] })).jobs,
      ).toMatchObject([{ id: "j7101", state: "running" }]);
      expect(
        await viaAda.ok("files.chunk", { machine, handle, offset: 0, length: 6 }),
      ).toMatchObject({ data: Buffer.from("Ada's\n").toString("base64") });
      await viaAda.ok("jobs.stop", { machine, scope: "work", id: "j7101" });
      await viaAda.ok("exec.cancel", { machine, run: "r7102" });
      await viaAda.ok("terminals.release", { machine, scope: "work" });
      await gone(7101, 7102, 7103);
    });

    test("a computer removed: everything on it stops, and its daemon forgets its token and exits", async () => {
      const { platform, ada, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaAda);
      const enrolled = await viaAda.ok("enroll", { name: "ada-box", requestId: "rm" });
      const daemon = startDaemon(enrolled.server, enrolled.token);
      const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
      await startWork(viaAda, box.id, [7201, 7202, 7203]);
      await viaAda.ok("delete", { machine: box.id });
      await gone(7201, 7202, 7203);
      await waitUntil(() => daemon.child.exitCode !== null, 15_000);
      expect(daemon.output()).toMatch(/removed/);
      expect(existsSync(join(daemon.home, ".do-code", "daemon.json"))).toBe(false);
      // A thread that follows its command is told what happened.
      expect(
        await viaAda.call("exec.follow", { machine: box.id, run: "r7202", waitMs: 0 }),
      ).toMatchObject({ error: { name: "NotFound", message: "This computer was removed." } });
    });

    test("a computer unshared, or a share by name taken away: that member's work on it stops", async () => {
      const { platform, ada, bea, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      const viaBea = new Via(platform, bea, workspace);
      const server = await online(viaAda, (one) => one.server);
      const machine = server.id;
      await viaAda.ok("update", { machine, shared: true });
      await startWork(viaBea, machine, [7301, 7302, 7303]);
      await startWork(viaAda, machine, [7304, 7305]);
      await viaAda.ok("update", { machine, shared: false });
      await gone(7301, 7302, 7303);
      // Its owner's carry on.
      expect(sleeping(7304)).toHaveLength(1);
      expect(sleeping(7305)).toHaveLength(1);
      const words = { name: "NotFound", message: `${server.name} is no longer shared with you.` };
      expect(await viaBea.call("exec.follow", { machine, run: "r7302", waitMs: 0 })).toMatchObject({
        error: words,
      });
      expect(
        await viaBea.call("jobs.follow", {
          machine,
          scope: "work",
          id: "j7301",
          from: 0,
          waitMs: 0,
        }),
      ).toMatchObject({ error: words });

      await viaAda.ok("share", { machine, member: await meOf(bea), shared: true });
      await viaBea.ok("jobs.start", {
        machine,
        scope: "named",
        id: "j7306",
        command: "sleep 7306",
        lifeMs: 600_000,
        waitMs: 0,
      });
      await waitUntil(() => sleeping(7306).length === 1, 10_000);
      await viaAda.ok("share", { machine, member: await meOf(bea), shared: false });
      await gone(7306);
      expect(sleeping(7304)).toHaveLength(1);
      await viaAda.ok("jobs.stop", { machine, scope: "work", id: "j7304" });
      await viaAda.ok("exec.cancel", { machine, run: "r7305" });
      await gone(7304, 7305);
    });

    test("a member removed while a computer's daemon is away: her work there is stopped as it connects, before anything else", async () => {
      const { platform, ada, bea, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      const viaBea = new Via(platform, bea, workspace);
      await ready(viaAda);
      const fake = await fakeComputer(viaAda, "away-box");
      await viaAda.ok("update", { machine: fake.id, shared: true });
      /** A daemon of the test's: it answers a job start and a file stat, and is told the rest. */
      const answering = async () => {
        const daemon = await connectAs(fake.server, fake.token);
        const answer = (frame: string) => {
          const asked = JSON.parse(frame) as { t: string; id: string; op: string };
          if (asked.t === "job" && asked.op === "start") {
            daemon.socket.send(
              JSON.stringify({
                t: "job_result",
                id: asked.id,
                value: { state: "running", output: "", next: 0, kept: true },
              }),
            );
          }
          if (asked.t === "fs") {
            daemon.socket.send(
              JSON.stringify({
                t: "fs_result",
                id: asked.id,
                value: { kind: "directory", size: 0, mtimeMs: 0 },
              }),
            );
          }
        };
        daemon.socket.on("message", (data) => answer(data.toString()));
        daemon.socket.send(JSON.stringify(fakeHello(fake.home)));
        return daemon;
      };
      const first = await answering();
      await online(viaBea, (one) => one.id === fake.id);
      await viaBea.ok("jobs.start", {
        machine: fake.id,
        scope: "away",
        id: "hers",
        command: "sleep 600",
        lifeMs: 600_000,
        waitMs: 0,
      });
      first.socket.close();
      await waitUntil(async () => !(await viaAda.ok("get", { machine: fake.id })).online, 10_000);

      expect((await ada.call("DELETE", `/shell/members/${await meOf(bea)}`)).status).toBe(200);
      const store = () => machinesStore(platform);
      await waitUntil(
        () => (store().prepare("select count(*) as n from stop").get() as { n: number }).n === 1,
        20_000,
      );

      // It connects, and is asked about her job first. Ada asks something meanwhile: it waits.
      const second = await connectAs(fake.server, fake.token);
      second.socket.send(JSON.stringify(fakeHello(fake.home)));
      const frames = () => second.got.map((frame) => JSON.parse(frame) as Record<string, any>);
      await waitUntil(() => frames().some((frame) => frame.t === "job"), 10_000);
      const asked = viaAda.call("files.stat", { machine: fake.id, path: "/" });
      await sleep(500);
      expect(frames().map((frame) => frame.t)).toEqual(["host", "job"]);
      const check = frames()[1]!;
      expect(check).toMatchObject({ op: "check", jobs: ["hers"] });
      second.socket.send(
        JSON.stringify({ t: "job_result", id: check.id, value: { hers: { state: "running" } } }),
      );
      await waitUntil(() => frames().length === 3, 10_000);
      const stop = frames()[2]!;
      expect(stop).toMatchObject({ t: "job", op: "stop", job: "hers" });
      await sleep(300);
      expect(frames()).toHaveLength(3);
      second.socket.send(JSON.stringify({ t: "job_result", id: stop.id, value: true }));
      await waitUntil(() => frames().some((frame) => frame.t === "fs"), 10_000);
      const stat = frames().find((frame) => frame.t === "fs")!;
      second.socket.send(
        JSON.stringify({
          t: "fs_result",
          id: stat.id,
          value: { kind: "directory", size: 0, mtimeMs: 0 },
        }),
      );
      expect(await asked).toMatchObject({ output: { stat: { kind: "directory" } } });
      expect((store().prepare("select count(*) as n from stop").get() as { n: number }).n).toBe(0);
      second.socket.close();
    });

    test("a computer made read-only: what runs there stops, and the job's log says why", async () => {
      const { platform, ada, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaAda);
      const enrolled = await viaAda.ok("enroll", { name: "ro-box", requestId: "ro" });
      startDaemon(enrolled.server, enrolled.token);
      const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
      await startWork(viaAda, box.id, [7501, 7502, 7503]);
      await viaAda.ok("update", { machine: box.id, readOnly: true });
      await gone(7501, 7502, 7503);
      const followed = await viaAda.ok("jobs.follow", {
        machine: box.id,
        scope: "work",
        id: "j7501",
        from: 0,
        waitMs: 5_000,
      });
      expect(followed).toMatchObject({ state: "exited", exitCode: 143 });
      expect(followed.output).toContain("[Stopped: ro-box was made read-only.]");
      expect(
        await viaAda.call("exec.follow", { machine: box.id, run: "r7502", waitMs: 0 }),
      ).toMatchObject({ error: { name: "ReadOnly", message: "ro-box was made read-only." } });
    });

    test("Machines stopping leaves nothing of the server's computer running, and says so at the next start; another computer's commands and terminals end when it meets the new start, its jobs carry on", async () => {
      const { platform, ada, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      const server = await online(viaAda, (one) => one.server);
      const enrolled = await viaAda.ok("enroll", { name: "other-box", requestId: "other" });
      startDaemon(enrolled.server, enrolled.token);
      const other = await online(viaAda, (one) => one.id === enrolled.machine.id);
      await startWork(viaAda, server.id, [7601, 7602, 7603]);
      await startWork(viaAda, other.id, [7604, 7605, 7606]);
      await viaAda.ok("jobs.watch", { machine: server.id, scope: "work", ids: ["j7601"] });
      const watched = () =>
        (machinesStore(platform).prepare("select count(*) as n from watch").get() as { n: number })
          .n;
      expect(watched()).toBe(1);

      const before = machinesPid(platform);
      process.kill(before, "SIGTERM");
      await gone(7601, 7602, 7603);
      await waitUntil(() => {
        try {
          return machinesPid(platform) !== before;
        } catch {
          return false;
        }
      }, 30_000);
      await online(viaAda, (one) => one.id === other.id, false, 60_000);
      await gone(7605, 7606);
      expect(sleeping(7604)).toHaveLength(1);
      await online(viaAda, (one) => one.server, false, 60_000);
      // The job's end is told to the app that watched it, and its log says why it ended.
      await waitUntil(() => watched() === 0, 20_000);
      const followed = await viaAda.ok("jobs.follow", {
        machine: server.id,
        scope: "work",
        id: "j7601",
        from: 0,
        waitMs: 0,
      });
      expect(followed).toMatchObject({ state: "exited", exitCode: 143 });
      expect(followed.output).toContain("[Stopped when the server stopped.]");
      await viaAda.ok("jobs.stop", { machine: other.id, scope: "work", id: "j7604" });
      await gone(7604);

      // The platform's stop ends the server's daemon too.
      const daemonPid = Number(
        readFileSync(join(machinesDataDir(platform), "server-daemon", "pid"), "utf8"),
      );
      await startWork(viaAda, server.id, [7607, 7608, 7609]);
      await platform.stop("SIGTERM");
      await gone(7607, 7608, 7609);
      expect(existsSync(`/proc/${daemonPid}`)).toBe(false);
    });

    test("stopping bb box stops the server's computer's own jobs at once, and nothing else of the user's that runs from the same home", async () => {
      // The user who runs bb box has run another daemon from the same home: its jobs are in
      // ~/.do-code/jobs too, thousands of them over time, and one runs now.
      const home = realpathSync(mkdtempSync(join(tmpdir(), "bb-box-test-home-")));
      const theirs = join(home, ".do-code", "jobs", "their-scope");
      for (let i = 0; i < 5000; i++) {
        const dir = join(theirs, `old${i}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "pid"), "999999999");
      }
      const running = spawn("sleep", ["7951"], { detached: true, stdio: "ignore" });
      running.unref();
      try {
        mkdirSync(join(theirs, "now"));
        writeFileSync(join(theirs, "now", "pid"), String(running.pid));
        writeFileSync(join(theirs, "now", "output.log"), "");

        const { platform, ada, workspace } = await start({ HOME: home });
        const viaAda = new Via(platform, ada, workspace);
        const server = await online(viaAda, (one) => one.server);
        await startWork(viaAda, server.id, [7952, 7953]);
        const at = Date.now();
        await platform.stop("SIGTERM");
        const took = Date.now() - at;
        await gone(7952, 7953);
        expect(platform.output()).not.toContain("did not stop in time");
        // Its own were stopped; the other daemon's job runs on, and its log is its own.
        expect(sleeping(7951)).toHaveLength(1);
        expect(readFileSync(join(theirs, "now", "output.log"), "utf8")).toBe("");
        expect(took).toBeLessThan(3_000);
      } finally {
        running.kill("SIGKILL");
        rmSync(home, { recursive: true, force: true });
      }
    });

    test("a daemon killed outright does not leave its worker running", async () => {
      const { platform, ada, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaAda);
      const enrolled = await viaAda.ok("enroll", { name: "killed-box", requestId: "kill" });
      const daemon = startDaemon(enrolled.server, enrolled.token);
      const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
      await startWork(viaAda, box.id, [7701, 7702, 7703]);
      const workers = () => processesWith(enrolled.token).filter((pid) => pid !== daemon.child.pid);
      expect(workers()).toHaveLength(1);
      daemon.child.kill("SIGKILL");
      await waitUntil(() => workers().length === 0, 10_000);
      await gone(7702, 7703);
      // A job is kept by its folder, and carries on.
      expect(sleeping(7701)).toHaveLength(1);
      for (const pid of sleeping(7701)) process.kill(pid, "SIGKILL");
    });

    test("a job id means one job: a start that never reached the daemon is not one, and a running job is not removed", async () => {
      const { platform, ada, workspace } = await start();
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaAda);
      const enrolled = await viaAda.ok("enroll", { name: "once-box", requestId: "once" });
      const first = startDaemon(enrolled.server, enrolled.token);
      const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
      first.child.kill("SIGTERM");
      await waitUntil(async () => !(await viaAda.ok("get", { machine: box.id })).online, 10_000);
      const job = {
        machine: box.id,
        scope: "once",
        id: "off1",
        command: "echo ran >> ~/off1.txt; sleep 7801",
        lifeMs: 600_000,
        waitMs: 2_000,
      };
      expect(await viaAda.call("jobs.start", job)).toMatchObject({
        error: { name: "Unavailable", message: "once-box is offline." },
      });
      startDaemon(enrolled.server, enrolled.token, { home: first.home });
      await online(viaAda, (one) => one.id === box.id);
      expect(await viaAda.ok("jobs.start", job)).toMatchObject({ state: "running" });
      expect(readFileSync(join(first.home, "off1.txt"), "utf8")).toBe("ran\n");

      expect(
        await viaAda.call("jobs.remove", { machine: box.id, scope: "once", ids: ["off1"] }),
      ).toMatchObject({
        error: { name: "Invalid", message: "The job off1 is still running: stop it first." },
      });
      expect(await viaAda.ok("jobs.start", job)).toMatchObject({ state: "running" });
      expect(sleeping(7801)).toHaveLength(1);
      await viaAda.ok("jobs.stop", { machine: box.id, scope: "once", id: "off1" });
      await gone(7801);
      await viaAda.ok("jobs.remove", { machine: box.id, scope: "once", ids: ["off1"] });
    });

    test("a daemon enrolled --read-only is read-only, record and daemon; what it allows is stopping, closing, watching and updating", async () => {
      const { platform, ada, workspace, home } = await start();
      const viaAda = new Via(platform, ada, workspace);
      await ready(viaAda);
      const enrolled = await viaAda.ok("enroll", { name: "ro-enrolled", requestId: "roe" });
      startDaemon(enrolled.server, enrolled.token, { more: ["--read-only"] });
      const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
      expect(box.readOnly).toBe(true);
      const row = machinesStore(platform)
        .prepare("select read_only from machine where id = ?")
        .get(box.id) as { read_only: number };
      expect(row.read_only).toBe(1);
      const machine = box.id;
      const refused = { error: { name: "ReadOnly" } };
      expect(
        await viaAda.call("jobs.start", {
          machine,
          scope: "s",
          id: "j",
          command: "true",
          lifeMs: 60_000,
          waitMs: 0,
        }),
      ).toMatchObject(refused);
      expect(await viaAda.call("jobs.remove", { machine, scope: "s", ids: ["j"] })).toMatchObject(
        refused,
      );
      expect(
        await viaAda.call("exec.start", { machine, run: "r", command: "true", waitMs: 0 }),
      ).toMatchObject(refused);
      expect(
        await viaAda.call("files.write", { machine, path: `${home}/x`, data: "" }),
      ).toMatchObject(refused);
      expect(
        await viaAda.call("terminals.open", { machine, scope: "s", id: "t", cols: 80, rows: 24 }),
      ).toMatchObject(refused);
      // Allowed: stopping, releasing, watching, cancelling, and updating its daemon.
      await viaAda.ok("jobs.stop", { machine, scope: "s", id: "j" });
      await viaAda.ok("terminals.release", { machine, scope: "s" });
      await viaAda.ok("jobs.watch", { machine, scope: "s", ids: ["j"] });
      await viaAda.ok("exec.cancel", { machine, run: "r" });
      await viaAda.ok("daemon.update", { machine });
      // The daemon refuses on its own as well, whatever its record says.
      await viaAda.ok("update", { machine, readOnly: false });
      expect(await viaAda.call("jobs.remove", { machine, scope: "s", ids: ["j"] })).toMatchObject(
        refused,
      );
    });
  });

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
      const answer = await frameCall(platform.url, token, `/api/w/${workspace}/subscribe`, {
        connection: live.connection,
        topic: `app.bb.machines/computers/${key}`,
      });
      const heard = () =>
        live.messages
          .filter((message) => message["event"] !== undefined)
          .map((message) => `${message["event"]["type"]} ${message["event"]["machine"]}`);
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
    const count = (heard: string[]) => heard.filter((one) => one === `changed ${fake.id}`).length;
    const [adaBefore, beaBefore] = [count(adas.heard()), count(beas.heard())];
    // Online: both are told.
    const daemon = await connectAs(fake.server, fake.token);
    daemon.socket.send(JSON.stringify(fakeHello(fake.home)));
    await waitUntil(
      () => count(adas.heard()) > adaBefore && count(beas.heard()) > beaBefore,
      10_000,
    );
    // Unshared: Bea is told it is gone; Ada that it changed.
    await viaAda.ok("share", { machine: fake.id, member: beaId, shared: false });
    await waitUntil(() => beas.heard().includes(`removed ${fake.id}`), 10_000);
    await viaAda.ok("delete", { machine: fake.id });
    await waitUntil(() => adas.heard().includes(`removed ${fake.id}`), 10_000);
    // An app's own computer is nobody's page's.
    const own = await viaAda.ok("enroll", { name: "app-box", requestId: "own" }, true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect([...adas.heard(), ...beas.heard()].some((one) => one.endsWith(own.machine.id))).toBe(
      false,
    );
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
      expect(answered.status, `${op}: ${JSON.stringify(answered.body)}`).toBe(200);
      return answered.body;
    };
    const made = await ok(viaBea, "enroll", { name: "page-box", requestId: "page" });
    const machine = made.machine.id as string;
    expect((await ok(viaBea, "list", {})).machines.map((one: Machine) => one.id)).toEqual([
      machine,
    ]);
    await ok(viaBea, "get", { machine });
    await ok(viaBea, "update", { machine, name: "renamed", readOnly: true });
    await ok(viaBea, "update", { machine, readOnly: false, shared: true });
    await ok(viaBea, "share", { machine, member: adaId, shared: true });
    await ok(viaBea, "share", { machine, member: adaId, shared: false });
    await ok(viaBea, "daemon.update", { machine });
    await ok(viaBea, "install", {});
    expect((await viaBea.page("pairing.get", { code: "AAAA-AAAA" })).body).toMatchObject({
      error: { name: "NotFound" },
    });
    // The workspace's owner removes it, shared with her, from her page.
    await ok(viaAda, "delete", { machine });
    expect((await ok(viaBea, "list", {})).machines).toEqual([]);
  });
});
