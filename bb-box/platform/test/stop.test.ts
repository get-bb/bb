/**
 * Time to stop (docs/protocol/1-manifest.md, `backend.stopSeconds`): a backend that asks for
 * longer is given it, one that does not gets three seconds, and a second Ctrl-C stops them all
 * at once. Drainer asks for sixty seconds and takes four; Stubborn asks for nothing and never
 * stops on its own. What is checked is which of those happened, never how fast the machine is:
 * where a time is compared, the other outcome is a minute away.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  alive,
  appsDir,
  cleanUp,
  fixture,
  restartPort,
  type Running,
  startPlatform,
  waitUntil,
} from "./platform.ts";

afterAll(cleanUp);

const start = async (hold = false) => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "drainer"), fixture("apps", "stubborn")),
    // Nobody probes this reserved listener while it is down. A randomly chosen block
    // can have a free-port probe already in flight when its ticket is acquired.
    ...(hold ? { port: restartPort } : {}),
  });
  await platform.waitFor(/\[drainer\] ready/);
  await platform.waitFor(/\[stubborn\] ready/);
  return platform;
};
const fileOf = (platform: Running, app: string, name: string) =>
  join(platform.dataDir, "apps", app, name);
const pidOf = (platform: Running, app: string) =>
  Number(readFileSync(fileOf(platform, app, "pid"), "utf8"));

/** When the process ended, in ms after `from`, watched every 25 ms. */
const ended = (pid: number, from: number) =>
  new Promise<number>((resolve) => {
    const watch = setInterval(() => {
      if (alive(pid)) return;
      clearInterval(watch);
      resolve(Date.now() - from);
    }, 25);
  });

test("each backend is given the time its app asks for, and the person is told who is awaited", async () => {
  const platform = await start();
  const started = Date.now();
  const stubbornEnded = ended(pidOf(platform, "stubborn"), started);
  await platform.stop("SIGTERM");
  const took = Date.now() - started;
  // Drainer took its four seconds and finished; stubborn was killed after its three, not before.
  expect(existsSync(fileOf(platform, "drainer", "drained"))).toBe(true);
  expect(took).toBeGreaterThanOrEqual(4000);
  // Neither waited for the longest time an app asks for, Drainer's minute.
  expect(took).toBeLessThan(30_000);
  expect(alive(pidOf(platform, "stubborn"))).toBe(false);
  expect(await stubbornEnded).toBeGreaterThanOrEqual(2900);
  expect(await stubbornEnded).toBeLessThan(30_000);
  expect(platform.output()).toMatch(
    /Waiting up to 60 s for Drainer, Stubborn to stop\. Press Ctrl-C again to stop now\./,
  );
});

test("a second Ctrl-C stops every backend at once", async () => {
  const platform = await start();
  const stopped = platform.stop("SIGINT");
  await platform.waitFor(/\[drainer\] draining/);
  platform.child.kill("SIGINT");
  await stopped;
  // Drainer did not get to finish its four seconds, and nothing waited for Stubborn's three.
  expect(platform.output()).toContain("Stopping now.");
  expect(existsSync(fileOf(platform, "drainer", "drained"))).toBe(false);
  expect(running(pidOf(platform, "drainer"))).toBe(false);
  expect(running(pidOf(platform, "stubborn"))).toBe(false);
});

/** The process's state and parent, from /proc. */
const statOf = (pid: number) => {
  try {
    const [state, parent] = readFileSync(`/proc/${pid}/stat`, "utf8")
      .split(") ")
      .at(-1)!
      .split(" ");
    return { state: state!, parent: Number(parent) };
  } catch {
    return undefined;
  }
};
const parentOf = (pid: number) => statOf(pid)?.parent ?? 0;
/** Whether the process runs: a zombie waiting for its parent to notice has ended. */
const running = (pid: number) =>
  !["Z", "X", undefined].includes(statOf(pid)?.state);
/** The supervisor of a backend: the child of the platform that it runs under. */
const supervisorOf = (platform: Running, pid: number) => {
  let supervisor = pid;
  while (parentOf(supervisor) !== platform.child.pid)
    supervisor = parentOf(supervisor);
  return supervisor;
};

/** A process and everything below it, read from /proc. */
const tree = (pid: number): number[] => {
  const children = (parent: number) => {
    try {
      return readdirSync(`/proc/${parent}/task`).flatMap((task) =>
        readFileSync(`/proc/${parent}/task/${task}/children`, "utf8")
          .split(" ")
          .filter((child) => child !== "")
          .map(Number),
      );
    } catch {
      return [];
    }
  };
  return [pid, ...children(pid).flatMap(tree)];
};
const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
/** The ports the platform and its backends listen on, by what it said as they came up. */
const portsOf = (platform: Running) => [
  platform.port,
  ...[...platform.output().matchAll(/\] ready on 127\.0\.0\.1:(\d+)/g)].map(
    (match) => Number(match[1]),
  ),
];

/**
 * Stops the platform with one supervisor wedged (it reads nothing and signals nothing until it
 * is killed), and checks what is left: no process the platform ran, whatever state it is in,
 * and nothing on a port it or a backend had.
 */
const stopWedged = async (stop: (platform: Running) => Promise<void>) => {
  // Its block of ports is held until the test is over: a platform of another test file would
  // otherwise start on it as soon as it is free, and be taken for something left.
  const platform = await start(true);
  const stubborn = pidOf(platform, "stubborn");
  const drainer = pidOf(platform, "drainer");
  const supervisor = supervisorOf(platform, stubborn);
  const processes = tree(platform.child.pid!);
  const ports = portsOf(platform);
  // The platform, both supervisors and both backends, with a shell between a supervisor and its
  // backend where /bin/sh forks (dash) and none where it runs the one command itself (bash).
  for (const pid of [
    platform.child.pid!,
    supervisor,
    supervisorOf(platform, drainer),
    stubborn,
    drainer,
  ])
    expect(processes).toContain(pid);
  expect(ports.length).toBe(3);
  process.kill(supervisor, "SIGSTOP");
  try {
    await stop(platform);
    // Killed before the platform exits: the wait is for the kernel to finish them, no more.
    await waitUntil(() => !processes.some(running), 20_000);
    for (const port of ports)
      expect(await free(port), `port ${port}`).toBe(true);
  } finally {
    for (const pid of processes) if (running(pid)) process.kill(pid, "SIGKILL");
  }
};

test("a supervisor that does not answer is not the last word: the backend's group is killed too", async () => {
  await stopWedged((platform) => platform.stop("SIGTERM"));
});

test("closing the terminal while a supervisor does not answer leaves nothing running", async () => {
  // What the platform writes then has nowhere to go (EPIPE here, EIO on a closed terminal):
  // it must still finish its stop, or the wedged supervisor and its backend outlive it.
  await stopWedged(async (platform) => {
    platform.child.stdout!.destroy();
    platform.child.stderr!.destroy();
    await platform.stop("SIGHUP");
  });
});

test("a supervisor that dies takes its backend with it: one runs after the start again, not two", async () => {
  const platform = await start();
  const first = pidOf(platform, "stubborn");
  process.kill(supervisorOf(platform, first), "SIGKILL");
  try {
    // Started again: its new process id is in the file.
    await waitUntil(() => pidOf(platform, "stubborn") !== first, 60_000);
    // Killed before the new start: the wait is for the kernel to finish it, no more.
    await waitUntil(() => !running(first), 20_000);
    await platform.waitFor(/\[stubborn\] ready[\s\S]*\[stubborn\] ready/);
    expect(running(pidOf(platform, "stubborn"))).toBe(true);
  } finally {
    if (alive(first)) process.kill(first, "SIGKILL");
  }
  await platform.stop();
});

test("a connection that has sent nothing yet does not hold the stop", async () => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "plain")),
  });
  await platform.waitFor(/\[plain\] ready/);
  // As a backend's HTTP client opens one for a request it sends a moment later: sent once the
  // platform is stopping, it would be taken, and a follow of the members held for 20 s.
  const socket = connect(platform.port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((resolve) => socket.once("connect", resolve));
  const closed = new Promise((resolve) => socket.once("close", resolve));
  const started = Date.now();
  await platform.stop("SIGTERM");
  // Plain stops at once: what would be waited for is the connection, until the drain's 20 s.
  expect(Date.now() - started).toBeLessThan(10_000);
  await closed;
});

test("a request on a connection kept from before the stop is refused, and the connection closed", async () => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "plain")),
  });
  await platform.waitFor(/\[plain\] ready/);
  const socket = connect(platform.port, "127.0.0.1");
  socket.on("error", () => {});
  await new Promise((resolve) => socket.once("connect", resolve));
  let got = "";
  socket.on("data", (chunk) => (got += chunk.toString("latin1")));
  const closed = new Promise((resolve) => socket.once("close", resolve));
  const body = JSON.stringify({
    email: "nobody@example.com",
    password: "wrong",
  });
  const host = `127.0.0.1:${platform.port}`;
  // A request in flight across the stop keeps its connection: Node sends `100 Continue` just
  // before the platform takes the request, so once it is here the request is counted.
  socket.write(
    `POST /shell/auth/sign-in/email HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${platform.url}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n` +
      `Expect: 100-continue\r\n\r\n`,
  );
  await waitUntil(() => got.includes("HTTP/1.1 100 Continue"));
  const stopped = platform.stop("SIGTERM");
  // The platform takes new connections while its backends stop (it answers each 503), and none
  // once they have ended and it closes: a refused connection says the stop is that far along.
  const refused = () =>
    new Promise<boolean>((resolve) => {
      const probe = connect(platform.port, "127.0.0.1");
      probe.once("connect", () => {
        probe.destroy();
        resolve(false);
      });
      probe.once("error", () => resolve(true));
    });
  await waitUntil(refused);
  // The rest of the first request, and a second one behind it, in one write.
  socket.write(`${body}GET /shell/sign-up HTTP/1.1\r\nHost: ${host}\r\n\r\n`);
  await closed;
  await stopped;
  const [first, second] = got.split("HTTP/1.1 ").slice(2);
  expect(first).toMatch(/^401 /);
  expect(second).toMatch(/^503 /);
  expect(second).toMatch(/\r\nConnection: close\r\n/);
  expect(second).toContain('"name":"Unavailable"');
});
