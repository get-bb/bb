/**
 * Machines through a real platform: the server's own computer enrolled as Machines starts, and
 * a second computer enrolled by a token, worked on by the same operations; who may use which;
 * a page refused; the daemon dialling back after Machines restarts.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonFolderName } from "@do-code/computers/folder";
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
  pairDaemon,
  pairDaemonIn,
  ready,
  runDaemon,
  runInstall,
  start,
  stopDaemons,
  Via,
} from "./helpers.ts";

// Each test starts a platform of its own: it is stopped when the test ends, so that the file
// holds one block of ports at a time while the other suites of the check run beside it.
afterEach(async () => {
  await stopDaemons();
  await cleanUp();
});

describe("what a daemon, a page or a member cannot do", () => {
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const meOf = async (person: {
    call: (method: string, path: string) => Promise<any>;
  }) => (await person.call("GET", "/shell/me")).body.me.id as string;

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
    daemon.socket.send(
      JSON.stringify({ t: "job_end", scope: { a: 1 }, job: ["x"] }),
    );
    daemon.socket.send(
      JSON.stringify({ t: "hello", home: { a: 1 }, platform: 5 }),
    );
    expect(await running).toMatchObject({
      output: { done: true, exitCode: 0, output: "ok\n" },
    });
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

  test("a computer is online once its daemon has said hello, not from the moment it connects: what the list says of it is then the daemon's", async () => {
    const { platform, bea, workspace } = await start();
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaBea);
    // Enrolling has told Machines its home already, so that alone says nothing of a hello.
    const fake = await fakeComputer(viaBea, "quiet-box");
    const daemon = await connectAs(fake.server, fake.token);
    await waitUntil(() => daemon.got.length > 0, 10_000);
    await sleep(300);
    expect(await viaBea.ok("get", { machine: fake.id })).toMatchObject({
      home: fake.home,
      online: false,
      jobsDir: null,
      capabilities: { jobs: false, terminals: false },
    });
    daemon.socket.send(
      JSON.stringify(fakeHello(fake.home, { jobsDir: "/fake/home/jobs" })),
    );
    const now = await online(viaBea, (one) => one.id === fake.id);
    expect(now).toMatchObject({
      jobsDir: "/fake/home/jobs",
      capabilities: { jobs: true, terminals: true },
    });
    // And again over its next connection: connected is not yet online.
    daemon.socket.close();
    await waitUntil(
      async () => !(await viaBea.ok("get", { machine: fake.id })).online,
      10_000,
    );
    const again = await connectAs(fake.server, fake.token);
    await waitUntil(() => again.got.length > 0, 10_000);
    await sleep(300);
    expect((await viaBea.ok("get", { machine: fake.id })).online).toBe(false);
    again.socket.send(JSON.stringify(fakeHello(fake.home)));
    await online(viaBea, (one) => one.id === fake.id);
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
    current.socket.send(
      JSON.stringify(fakeHello(fake.home, { hostname: "second" })),
    );
    await waitUntil(
      async () =>
        (await viaBea.ok("get", { machine: fake.id })).hostname === "second",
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
      JSON.stringify({
        t: "exec_result",
        id: asked!.id,
        stdout,
        stderr: "",
        exitCode: 0,
      });
    old.send(result("FORGED\n"));
    await sleep(300);
    current.socket.send(result("real\n"));
    expect(await pending).toMatchObject({
      output: { done: true, output: "real\n" },
    });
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
    const enrolled = await adaProber.ok(
      "enroll",
      { name: "probe-box", requestId: "own" },
      true,
    );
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
      expect(
        (await beaProber.page(op, input)).body,
        `page ${op}`,
      ).toMatchObject(denied);
      // The app's backend, for her; and for the workspace's owner.
      expect(await beaProber.call(op, input), `for Bea ${op}`).toMatchObject(
        denied,
      );
      expect(await adaProber.call(op, input), `for Ada ${op}`).toMatchObject(
        denied,
      );
    }
    // She may still see it, as an app's computer she may use.
    expect(await beaProber.ok("get", { machine: box })).toMatchObject({
      name: "probe-box",
    });
    expect(
      await adaProber.ok("update", { machine: box, name: "renamed" }, true),
    ).toMatchObject({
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
    const { handle } = await via.ok("files.stage", {
      machine: server.id,
      path,
      size: 10,
    });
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
    ).toMatchObject({
      error: { name: "Invalid" },
    });
    // Asked again, one she has is answered as before.
    expect(
      await viaBea.ok("enroll", { name: "box-0", requestId: "limit-0" }),
    ).toMatchObject({
      machine: { name: "box-0" },
    });
    for (let i = 0; i < 5; i++) {
      expect(
        await viaBea.call("pairing.get", { code: "AAAA-AAAA" }),
      ).toMatchObject({
        error: { name: "NotFound" },
      });
    }
    expect(
      await viaBea.call("pairing.get", { code: "AAAA-AAAA" }),
    ).toMatchObject({
      error: { name: "TooMany" },
    });
    expect(
      (await viaBea.page("pairing.confirm", { code: "AAAA-AAAA" })).body,
    ).toMatchObject({
      error: { name: "TooMany" },
    });
    // Another member's guesses are her own.
    expect(
      await viaAda.call("pairing.get", { code: "AAAA-AAAA" }),
    ).toMatchObject({
      error: { name: "NotFound" },
    });
  });

  test("one address has at most 5 computers waiting to be paired and starts 20 an hour, so it never takes another's place", async () => {
    // As behind `tailscale serve`: who connected is the last address of X-Forwarded-For.
    const { platform, ada, bea, workspace } = await start({
      BB_BOX_TRUST_PROXY: "1",
    });
    const viaAda = new Via(platform, ada, workspace);
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaAda);
    const pairStart = async (address: string, hostname: string) => {
      const response = await fetch(
        `${platform.url}/open/machines/api/computers/pair/start`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": address,
          },
          body: JSON.stringify({
            hostname,
            platform: "linux",
            home: "/home/someone",
          }),
        },
      );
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
    // Five waiting is refused saying what frees one: pairing, cancelling, or ten minutes.
    const fiveWaiting = {
      status: 429,
      body: {
        name: "TooMany",
        error:
          "5 computers from this address are waiting to be paired. Pair one or cancel one on the page its code opens, or wait up to ten minutes for one to run out, then try again.",
      },
    };
    // The reviewer's run: one address asks again and again, anonymously (199 times, within
    // the platform's own burst of 200 per address). Five wait; Machines refuses the rest.
    const asked = [];
    for (let i = 0; i < 199; i++)
      asked.push(await pairStart("203.0.113.5", `flood-${i}`));
    expect(asked.filter((one) => one.status === 200)).toHaveLength(5);
    expect(asked.at(-1)).toEqual(fiveWaiting);
    // The platform's allowance for that address refills (20 a second) before it asks again.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // Another address is not held up by it, nor are the 200 places all taken.
    const other = await pairStart("198.51.100.7", "bea-laptop");
    expect(other.status).toBe(200);
    expect(
      await viaBea.pageOk("pairing.confirm", { code: other.body.code }),
    ).toMatchObject({
      name: "bea-laptop",
    });
    // Paired, the five no longer wait; the address asks again until 20 in the hour.
    const codes = asked
      .filter((one) => one.status === 200)
      .map((one) => one.body.code);
    for (let round = 0; round < 3; round++) {
      for (const [i, code] of codes.entries()) {
        await (i % 2 === 0 ? viaAda : viaBea).pageOk("pairing.confirm", {
          code,
        });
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

  test("a code cancelled on its page stops waiting at once, and its program's poll hears it was refused", async () => {
    const { platform, bea, workspace } = await start({
      BB_BOX_TRUST_PROXY: "1",
    });
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaBea);
    const open = `${platform.url}/open/machines/api/computers/pair`;
    const post = async (route: string, body: unknown) => {
      const response = await fetch(`${open}/${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "192.0.2.9",
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as any };
    };
    const ask = (hostname: string) =>
      post("start", { hostname, platform: "linux", home: "/home/someone" });
    const five = [];
    for (let i = 0; i < 5; i++) five.push((await ask(`box-${i}`)).body);
    expect((await ask("box-5")).status).toBe(429);
    const [first] = five;
    // An app's backend does not cancel for her.
    expect(
      await viaBea.call("pairing.refuse", { code: first.code }),
    ).toMatchObject({
      error: { name: "Denied" },
    });
    expect((await post("poll", { pollToken: first.pollToken })).body).toEqual({
      status: "pending",
    });
    await viaBea.pageOk("pairing.refuse", { code: first.code });
    // Its slot is free at once, not in ten minutes.
    expect((await ask("box-5")).status).toBe(200);
    expect((await post("poll", { pollToken: first.pollToken })).body).toEqual({
      status: "refused",
    });
    // Nor can it be paired after.
    expect(
      (await viaBea.page("pairing.confirm", { code: first.code })).body,
    ).toMatchObject({
      error: { name: "NotFound" },
    });
  });

  test("a computer is paired by its member's own call from a page, never by an app's backend for her, whatever the case, dash or spaces of its code", async () => {
    const { platform, bea, workspace } = await start();
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaBea);
    const { server } = await viaBea.pageOk("install", {});
    // What the install line prints to her says "the program", as the page does; the file
    // keeps its name.
    const script = await (await fetch(`${server}/install.sh`)).text();
    const printed = script
      .split("\n")
      .filter((line) => line.startsWith("echo"))
      .join("\n");
    expect(printed).toContain("Installed the program to $DIR/daemon.cjs");
    expect(
      printed.replaceAll("daemon.cjs", "").replaceAll("BB_BOX_DAEMON_DIR", ""),
    ).not.toMatch(/daemon/i);
    const laptop = await pairDaemon(server, "--name", "asked-laptop");
    expect(
      await viaBea.call("pairing.confirm", { code: laptop.code }),
    ).toMatchObject({
      error: {
        name: "Denied",
        message:
          "A computer is paired by its member, on a page: not by an app's backend.",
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
      expect(await viaBea.pageOk("pairing.get", { code: typed })).toMatchObject(
        {
          code: laptop.code,
          name: "asked-laptop",
        },
      );
    }
    expect(
      await viaBea.pageOk("pairing.confirm", {
        code: ` ${laptop.code.toLowerCase()} `,
      }),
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
    expect(machines.find((one: Machine) => one.server)).toMatchObject({
      online: false,
    });
  });
});

describe("on a computer that already runs Do Code's own daemon", () => {
  // Do Code's daemon on that computer, paired with another server: bb box reads and writes none
  // of it.
  const withDoCode = () => {
    const home = realpathSync(
      mkdtempSync(join(tmpdir(), "bb-box-test-computer-")),
    );
    const theirs = join(home, ".do-code");
    mkdirSync(join(theirs, "bin"), { recursive: true });
    const config = `${JSON.stringify({
      server: "http://127.0.0.1:9",
      computerId: "mch_theirs",
      name: "theirs",
      token: "dc_not-bb-box",
      readOnly: false,
    })}\n`;
    writeFileSync(join(theirs, "daemon.json"), config);
    writeFileSync(
      join(theirs, "bin", "daemon.cjs"),
      "// Do Code's own daemon\n",
    );
    const unchanged = () => {
      expect(readFileSync(join(theirs, "daemon.json"), "utf8")).toBe(config);
      expect(readFileSync(join(theirs, "bin", "daemon.cjs"), "utf8")).toBe(
        "// Do Code's own daemon\n",
      );
      expect(readdirSync(theirs).sort()).toEqual(["bin", "daemon.json"]);
    };
    return { home, config, unchanged };
  };

  test("the install line puts bb box's program in this server's own folder, pairs with this server, and leaves Do Code's daemon as it was", async () => {
    const { platform, bea, workspace } = await start();
    const viaBea = new Via(platform, bea, workspace);
    await ready(viaBea);
    const { server } = await viaBea.pageOk("install", {});
    const { home, unchanged } = withDoCode();
    const installed = await runInstall(home, server, "--name", "has-do-code");
    await viaBea.pageOk("pairing.confirm", { code: installed.code });
    // Connected to the server asked for, not the one Do Code's daemon is paired with.
    const laptop = await online(viaBea, (one) => one.name === "has-do-code");
    const folder = join(home, ".bb-box", "daemon", daemonFolderName(server));
    expect(installed.output()).toContain(
      `Installed the program to ${folder}/daemon.cjs`,
    );
    expect(installed.output()).toContain(
      `To keep it running in the background later: BB_BOX_DAEMON_DIR="${folder}" node "${folder}/daemon.cjs" ${server} --install-service`,
    );
    expect(statSync(join(folder, "daemon.cjs")).size).toBeGreaterThan(1000);
    expect(
      JSON.parse(readFileSync(join(folder, "daemon.json"), "utf8")),
    ).toMatchObject({
      server,
      computerId: laptop.id,
    });
    // Its jobs are in its own folder, and Machines says where.
    expect(laptop.jobsDir).toBe(join(folder, "jobs"));
    expect(
      await viaBea.ok("jobs.start", {
        machine: laptop.id,
        scope: "own",
        id: "here",
        command: "echo where",
        lifeMs: 60_000,
        waitMs: 5_000,
      }),
    ).toMatchObject({ state: "exited", exitCode: 0, output: "where\n" });
    const scopes = readdirSync(join(folder, "jobs"));
    expect(scopes).toHaveLength(1);
    expect(
      existsSync(join(folder, "jobs", scopes[0]!, "here", "output.log")),
    ).toBe(true);
    unchanged();
  });

  test("a program given one server never connects to another its folder was paired with: it says so and stops", async () => {
    const { platform, ada, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaAda);
    const { server } = await viaAda.pageOk("install", {});
    const { home, config, unchanged } = withDoCode();
    // A folder of bb box's that holds a pairing with another server (127.0.0.1:9).
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "daemon.json"), config);
    const run = runDaemon(home, [server], { BB_BOX_DAEMON_DIR: elsewhere });
    expect(await run.ended).toBe(1);
    expect(run.output()).toContain(
      `The program in ${elsewhere} is paired with http://127.0.0.1:9, not ${server}. To pair this computer with ${server} as well, run it with BB_BOX_DAEMON_DIR set to a folder of its own. To pair it with ${server} instead, run it once with --unpair first.`,
    );
    expect(readFileSync(join(elsewhere, "daemon.json"), "utf8")).toBe(config);
    unchanged();
  });

  test("one home paired with two servers keeps a folder for each, and each program connects to its own", async () => {
    const { platform, ada, workspace } = await start();
    const viaAda = new Via(platform, ada, workspace);
    await ready(viaAda);
    const { home, unchanged } = withDoCode();
    // The same Machines by two addresses: two servers, as the computer sees them.
    const first = `${platform.url}/open/machines`;
    const second = first.replace("127.0.0.1", "localhost");
    const one = await pairDaemonIn(home, first, "--name", "by-ip");
    await viaAda.pageOk("pairing.confirm", { code: one.code });
    const byIp = await online(viaAda, (machine) => machine.name === "by-ip");
    const two = await pairDaemonIn(home, second, "--name", "by-name");
    await viaAda.pageOk("pairing.confirm", { code: two.code });
    const byName = await online(
      viaAda,
      (machine) => machine.name === "by-name",
    );
    expect(one.folder).not.toBe(two.folder);
    expect(
      JSON.parse(readFileSync(join(one.folder, "daemon.json"), "utf8")),
    ).toMatchObject({
      server: first,
      computerId: byIp.id,
    });
    expect(
      JSON.parse(readFileSync(join(two.folder, "daemon.json"), "utf8")),
    ).toMatchObject({
      server: second,
      computerId: byName.id,
    });
    // Both stay connected: neither took the other's place.
    expect((await viaAda.ok("get", { machine: byIp.id })).online).toBe(true);
    unchanged();
  });
});
