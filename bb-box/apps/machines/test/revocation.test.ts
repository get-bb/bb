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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, test } from "vitest";

import {
  cleanUp,
  tempDir,
  waitUntil,
} from "../../../platform/test/platform.ts";
import {
  connectAs,
  fakeComputer,
  fakeHello,
  machinesDataDir,
  machinesPid,
  machinesStore,
  processesWith,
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

describe("ending access ends the work", () => {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const meOf = async (person: {
    call: (method: string, path: string) => Promise<any>;
  }) => (await person.call("GET", "/shell/me")).body.me.id as string;
  // Record only PIDs this fixture started. Identical concurrent gates must never count
  // (let alone kill) another person's sleep with the same command line.
  let marks: string;
  beforeEach(() => {
    marks = tempDir("work-pids");
  });
  const marker = (seconds: number) => join(marks, String(seconds));
  const sleepCommand = (seconds: number) =>
    `sh -c 'echo $$ >> "${marker(seconds)}"; exec sleep ${seconds}'`;
  const sleeping = (seconds: number) =>
    !existsSync(marker(seconds))
      ? []
      : readFileSync(marker(seconds), "utf8")
          .trim()
          .split("\n")
          .map(Number)
          .filter((pid) => {
            try {
              return (
                readFileSync(`/proc/${pid}/cmdline`, "utf8") ===
                `sleep\0${seconds}\0`
              );
            } catch {
              return false;
            }
          });
  const gone = (...seconds: number[]) =>
    waitUntil(
      () => seconds.every((each) => sleeping(each).length === 0),
      15_000,
    ).catch(() => {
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
      command: sleepCommand(job),
      lifeMs: 600_000,
      waitMs: 0,
    });
    await via.ok("exec.start", {
      machine,
      run: `r${run}`,
      command: sleepCommand(run),
      waitMs: 0,
    });
    if (terminal !== undefined) {
      await via.ok("terminals.open", {
        machine,
        scope: "work",
        id: "t",
        cols: 80,
        rows: 24,
      });
      await via.ok("terminals.write", {
        machine,
        scope: "work",
        id: "t",
        data: Buffer.from(`${sleepCommand(terminal)}\n`).toString("base64"),
      });
    }
    const all = [job, run, ...(terminal === undefined ? [] : [terminal])];
    await waitUntil(
      () => all.every((each) => sleeping(each).length === 1),
      15_000,
    ).catch(() => {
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
    const { handle } = await viaAda.ok("files.open", {
      machine,
      path: `${home}/ada.txt`,
    });

    // Bea names the same ids, through the same app, on a computer both may use.
    expect(
      await viaBea.ok("jobs.follow", {
        machine,
        scope: "work",
        id: "j7101",
        from: 0,
        waitMs: 0,
      }),
    ).toMatchObject({ state: "lost", output: "" });
    expect(
      (
        await viaBea.ok("jobs.check", {
          machine,
          scope: "work",
          ids: ["j7101"],
        })
      ).jobs,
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
    ).toMatchObject({
      error: { name: "Invalid", message: "The job id j7101 is in use." },
    });
    expect(
      await viaBea.call("exec.follow", { machine, run: "r7102", waitMs: 0 }),
    ).toMatchObject({
      error: { name: "Lost" },
    });
    await viaBea.ok("exec.cancel", { machine, run: "r7102" });
    expect(
      (await viaBea.ok("terminals.list", { machine, scope: "work" })).terminals,
    ).toEqual([]);
    await viaBea.ok("terminals.release", { machine, scope: "work" });
    expect(
      await viaBea.call("files.chunk", {
        machine,
        handle,
        offset: 0,
        length: 6,
      }),
    ).toMatchObject({ error: { name: "NotFound" } });
    // Ada's are as they were.
    expect(sleeping(7101)).toHaveLength(1);
    expect(sleeping(7102)).toHaveLength(1);
    expect(sleeping(7103)).toHaveLength(1);
    expect(
      (
        await viaAda.ok("jobs.check", {
          machine,
          scope: "work",
          ids: ["j7101"],
        })
      ).jobs,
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
    const enrolled = await viaAda.ok("enroll", {
      name: "ada-box",
      requestId: "rm",
    });
    const daemon = startDaemon(enrolled.server, enrolled.token);
    const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
    await startWork(viaAda, box.id, [7201, 7202, 7203]);
    await viaAda.ok("delete", { machine: box.id });
    await gone(7201, 7202, 7203);
    await waitUntil(() => daemon.child.exitCode !== null, 15_000);
    expect(daemon.output()).toMatch(/removed/);
    expect(existsSync(join(daemon.folder, "daemon.json"))).toBe(false);
    // A thread that follows its command is told what happened.
    expect(
      await viaAda.call("exec.follow", {
        machine: box.id,
        run: "r7202",
        waitMs: 0,
      }),
    ).toMatchObject({
      error: { name: "NotFound", message: "This computer was removed." },
    });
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
    const words = {
      name: "NotFound",
      message: `${server.name} is no longer shared with you.`,
    };
    expect(
      await viaBea.call("exec.follow", { machine, run: "r7302", waitMs: 0 }),
    ).toMatchObject({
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

    await viaAda.ok("share", {
      machine,
      member: await meOf(bea),
      shared: true,
    });
    await viaBea.ok("jobs.start", {
      machine,
      scope: "named",
      id: "j7306",
      command: sleepCommand(7306),
      lifeMs: 600_000,
      waitMs: 0,
    });
    await waitUntil(() => sleeping(7306).length === 1, 10_000);
    await viaAda.ok("share", {
      machine,
      member: await meOf(bea),
      shared: false,
    });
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
        const asked = JSON.parse(frame) as {
          t: string;
          id: string;
          op: string;
        };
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
    await waitUntil(
      async () => !(await viaAda.ok("get", { machine: fake.id })).online,
      10_000,
    );

    expect(
      (await ada.call("DELETE", `/shell/members/${await meOf(bea)}`)).status,
    ).toBe(200);
    const store = () => machinesStore(platform);
    await waitUntil(
      () =>
        (
          store().prepare("select count(*) as n from stop").get() as {
            n: number;
          }
        ).n === 1,
      20_000,
    );

    // It connects, and is asked about her job first. Ada asks something meanwhile: it waits.
    const second = await connectAs(fake.server, fake.token);
    second.socket.send(JSON.stringify(fakeHello(fake.home)));
    const frames = () =>
      second.got.map((frame) => JSON.parse(frame) as Record<string, any>);
    await waitUntil(() => frames().some((frame) => frame.t === "job"), 10_000);
    const asked = viaAda.call("files.stat", { machine: fake.id, path: "/" });
    await sleep(500);
    expect(frames().map((frame) => frame.t)).toEqual(["host", "job"]);
    const check = frames()[1]!;
    expect(check).toMatchObject({ op: "check", jobs: ["hers"] });
    second.socket.send(
      JSON.stringify({
        t: "job_result",
        id: check.id,
        value: { hers: { state: "running" } },
      }),
    );
    await waitUntil(() => frames().length === 3, 10_000);
    const stop = frames()[2]!;
    expect(stop).toMatchObject({ t: "job", op: "stop", job: "hers" });
    await sleep(300);
    expect(frames()).toHaveLength(3);
    second.socket.send(
      JSON.stringify({ t: "job_result", id: stop.id, value: true }),
    );
    await waitUntil(() => frames().some((frame) => frame.t === "fs"), 10_000);
    const stat = frames().find((frame) => frame.t === "fs")!;
    second.socket.send(
      JSON.stringify({
        t: "fs_result",
        id: stat.id,
        value: { kind: "directory", size: 0, mtimeMs: 0 },
      }),
    );
    expect(await asked).toMatchObject({
      output: { stat: { kind: "directory" } },
    });
    expect(
      (store().prepare("select count(*) as n from stop").get() as { n: number })
        .n,
    ).toBe(0);
    second.socket.close();
  });

  test("a computer made read-only: what runs there stops, and the job's log says why", async () => {
    const { platform, ada, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaAda);
    const enrolled = await viaAda.ok("enroll", {
      name: "ro-box",
      requestId: "ro",
    });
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
      await viaAda.call("exec.follow", {
        machine: box.id,
        run: "r7502",
        waitMs: 0,
      }),
    ).toMatchObject({
      error: { name: "ReadOnly", message: "ro-box was made read-only." },
    });
  });

  test("Machines stopping leaves nothing of the server's computer running, and says so at the next start; another computer's commands and terminals end when it meets the new start, its jobs carry on", async () => {
    const { platform, ada, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    const server = await online(viaAda, (one) => one.server);
    const enrolled = await viaAda.ok("enroll", {
      name: "other-box",
      requestId: "other",
    });
    startDaemon(enrolled.server, enrolled.token);
    const other = await online(viaAda, (one) => one.id === enrolled.machine.id);
    await startWork(viaAda, server.id, [7601, 7602, 7603]);
    await startWork(viaAda, other.id, [7604, 7605, 7606]);
    await viaAda.ok("jobs.watch", {
      machine: server.id,
      scope: "work",
      ids: ["j7601"],
    });
    const watched = () =>
      (
        machinesStore(platform)
          .prepare("select count(*) as n from watch")
          .get() as { n: number }
      ).n;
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
    await viaAda.ok("jobs.stop", {
      machine: other.id,
      scope: "work",
      id: "j7604",
    });
    await gone(7604);

    // The platform's stop ends the server's daemon too.
    const daemonPid = Number(
      readFileSync(
        join(machinesDataDir(platform), "server-daemon", "pid"),
        "utf8",
      ),
    );
    await startWork(viaAda, server.id, [7607, 7608, 7609]);
    await platform.stop("SIGTERM");
    await gone(7607, 7608, 7609);
    expect(existsSync(`/proc/${daemonPid}`)).toBe(false);
  });

  test("stopping bb box stops the server's computer's own jobs at once, and nothing else of the user's that runs from the same home", async () => {
    // The user who runs bb box runs Do Code's own daemon from the same home: its jobs are in
    // ~/.do-code/jobs, thousands of them over time, and one runs now.
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bb-box-test-home-")));
    const theirs = join(home, ".do-code", "jobs", "their-scope");
    for (let i = 0; i < 5000; i++) {
      const dir = join(theirs, `old${i}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "pid"), "999999999");
    }
    const running = spawn("sleep", ["7951"], {
      detached: true,
      stdio: "ignore",
    });
    running.unref();
    try {
      // This is our stand-in for the unrelated daemon, not some other test’s sleeper.
      writeFileSync(marker(7951), String(running.pid));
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
      // Its computer going offline as Machines stops is not a change worth a line.
      expect(platform.output()).not.toContain("was not told to every page");
      // Its own were stopped; the other daemon's job runs on, and its log is its own.
      expect(sleeping(7951)).toEqual([running.pid]);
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
    const enrolled = await viaAda.ok("enroll", {
      name: "killed-box",
      requestId: "kill",
    });
    const daemon = startDaemon(enrolled.server, enrolled.token);
    const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
    await startWork(viaAda, box.id, [7701, 7702, 7703]);
    const workers = () =>
      processesWith(enrolled.token).filter((pid) => pid !== daemon.child.pid);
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
    const enrolled = await viaAda.ok("enroll", {
      name: "once-box",
      requestId: "once",
    });
    const first = startDaemon(enrolled.server, enrolled.token);
    const box = await online(viaAda, (one) => one.id === enrolled.machine.id);
    first.child.kill("SIGTERM");
    await waitUntil(
      async () => !(await viaAda.ok("get", { machine: box.id })).online,
      10_000,
    );
    const job = {
      machine: box.id,
      scope: "once",
      id: "off1",
      command: `echo ran >> ~/off1.txt; ${sleepCommand(7801)}`,
      lifeMs: 600_000,
      waitMs: 2_000,
    };
    expect(await viaAda.call("jobs.start", job)).toMatchObject({
      error: { name: "Unavailable", message: "once-box is offline." },
    });
    startDaemon(enrolled.server, enrolled.token, { home: first.home });
    await online(viaAda, (one) => one.id === box.id);
    expect(await viaAda.ok("jobs.start", job)).toMatchObject({
      state: "running",
    });
    expect(readFileSync(join(first.home, "off1.txt"), "utf8")).toBe("ran\n");

    expect(
      await viaAda.call("jobs.remove", {
        machine: box.id,
        scope: "once",
        ids: ["off1"],
      }),
    ).toMatchObject({
      error: {
        name: "Invalid",
        message: "The job off1 is still running: stop it first.",
      },
    });
    expect(await viaAda.ok("jobs.start", job)).toMatchObject({
      state: "running",
    });
    expect(sleeping(7801)).toHaveLength(1);
    await viaAda.ok("jobs.stop", {
      machine: box.id,
      scope: "once",
      id: "off1",
    });
    await gone(7801);
    await viaAda.ok("jobs.remove", {
      machine: box.id,
      scope: "once",
      ids: ["off1"],
    });
  });

  test("a daemon enrolled --read-only is read-only, record and daemon; what it allows is stopping, closing, watching and updating", async () => {
    const { platform, ada, workspace, home } = await start();
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaAda);
    const enrolled = await viaAda.ok("enroll", {
      name: "ro-enrolled",
      requestId: "roe",
    });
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
    expect(
      await viaAda.call("jobs.remove", { machine, scope: "s", ids: ["j"] }),
    ).toMatchObject(refused);
    expect(
      await viaAda.call("exec.start", {
        machine,
        run: "r",
        command: "true",
        waitMs: 0,
      }),
    ).toMatchObject(refused);
    expect(
      await viaAda.call("files.write", {
        machine,
        path: `${home}/x`,
        data: "",
      }),
    ).toMatchObject(refused);
    expect(
      await viaAda.call("terminals.open", {
        machine,
        scope: "s",
        id: "t",
        cols: 80,
        rows: 24,
      }),
    ).toMatchObject(refused);
    // Allowed: stopping, releasing, watching, cancelling, and updating its daemon.
    await viaAda.ok("jobs.stop", { machine, scope: "s", id: "j" });
    await viaAda.ok("terminals.release", { machine, scope: "s" });
    await viaAda.ok("jobs.watch", { machine, scope: "s", ids: ["j"] });
    await viaAda.ok("exec.cancel", { machine, run: "r" });
    await viaAda.ok("daemon.update", { machine });
    // The daemon refuses on its own as well, whatever its record says.
    await viaAda.ok("update", { machine, readOnly: false });
    expect(
      await viaAda.call("jobs.remove", { machine, scope: "s", ids: ["j"] }),
    ).toMatchObject(refused);
  });
});
