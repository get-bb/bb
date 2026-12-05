/**
 * The server's own computer turned off (`BB_MACHINES_SERVER_COMPUTER=0`), for a server where an
 * agent's commands should not run at all: a fresh one makes no computer of itself and starts no
 * daemon; one that had its computer keeps the record, offline and saying why, and stops what was
 * left running there, jobs included; turned on again, the same computer is back. A value that is
 * neither 1 nor 0 is refused, never taken as on. Run `pnpm build` first: Machines' page is
 * looked at once, as the platform serves it.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  restartPort,
  startPlatform,
  tempDir,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  machinesApp,
  machinesDataDir,
  machinesPid,
  online,
  proberApp,
  ready,
  start,
  stopDaemons,
  Via,
} from "./helpers.ts";

afterEach(async () => {
  await stopDaemons();
  await cleanUp();
});

const OFF = { BB_MACHINES_SERVER_COMPUTER: "0" };
const offWords = (name: string) =>
  `${name} is the computer bb box runs on, and this server is set to run no commands there (BB_MACHINES_SERVER_COMPUTER=0).`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether a process runs `sleep <seconds>`: this file's own numbers, 7801 to 7899. */
const sleeping = (seconds: number) =>
  readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      try {
        return (
          readFileSync(`/proc/${pid}/cmdline`, "utf8") === `sleep\0${seconds}\0`
        );
      } catch {
        return false;
      }
    });
const alive = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8") !== "";
  } catch {
    return false;
  }
};

test("turned off, a fresh server makes no computer of itself, starts no daemon, and answers a settling list at once", async () => {
  const { platform, ada, workspace } = await start(OFF);
  const viaAda = new Via(platform, ada, workspace);
  await ready(viaAda);
  const at = Date.now();
  expect(await viaAda.ok("list", { settle: true })).toEqual({ machines: [] });
  expect(Date.now() - at).toBeLessThan(5_000);
  // On, the owner's computer is made as soon as she has joined: off, not after a while either.
  await sleep(3_000);
  expect(await viaAda.ok("list", {})).toEqual({ machines: [] });
  const data = machinesDataDir(platform);
  expect(existsSync(join(data, "server-daemon"))).toBe(false);
});

test("a value that is neither 1 nor 0 is refused in words, and Machines does not start", async () => {
  const { platform } = await withTwo({
    apps: appsDir(machinesApp, proberApp),
    env: { HOME: tempDir("home"), BB_MACHINES_SERVER_COMPUTER: "off" },
  });
  await platform.waitFor(
    /BB_MACHINES_SERVER_COMPUTER must be 1 \(the computer bb box runs on is one of the machines, and its owner's threads run commands there\) or 0 \(it is not, and nothing runs there\), not "off"\./,
    30_000,
  );
});

/**
 * A server that had its computer, with a job and a command running there, left as a start that
 * ended outright leaves it: Machines killed, then the platform, so that its daemon runs on (it is
 * a process group of its own). `killDaemon` kills that too, so that only the job is left.
 */
const leftRunning = async (killDaemon: boolean) => {
  const home = tempDir("home");
  const dataDir = tempDir("data");
  const apps = appsDir(machinesApp, proberApp);
  const first = await withTwo({
    apps,
    dataDir,
    env: { HOME: home },
    port: restartPort,
    hold: true,
  });
  const via = new Via(first.platform, first.ada, first.workspace);
  const server = await online(via, (one) => one.server, false, 60_000);
  const job = killDaemon ? 7802 : 7801;
  await via.ok("jobs.start", {
    machine: server.id,
    scope: "work",
    id: "long",
    command: `sleep ${job}`,
    lifeMs: 600_000,
    waitMs: 0,
  });
  await via.ok("exec.start", {
    machine: server.id,
    run: "r",
    command: `sleep ${job + 50}`,
    waitMs: 0,
  });
  await waitUntil(
    () => sleeping(job).length === 1 && sleeping(job + 50).length === 1,
    15_000,
  );
  const folder = join(machinesDataDir(first.platform), "server-daemon");
  const daemon = Number(readFileSync(join(folder, "pid"), "utf8"));
  process.kill(machinesPid(first.platform), "SIGKILL");
  await first.platform.stop("SIGKILL");
  expect(alive(daemon)).toBe(true);
  if (killDaemon) {
    process.kill(daemon, "SIGKILL");
    // Its worker sees it gone and ends its commands; the job is kept by its folder.
    await waitUntil(() => sleeping(job + 50).length === 0, 15_000);
  }
  expect(sleeping(job)).toHaveLength(1);
  return { ...first, home, dataDir, apps, server, job, folder, daemon };
};

test("a server that had its computer, started with it turned off: the record stays, offline and saying why; its daemon left running stops everything, jobs included; turned on again, it is back", async () => {
  const { ada, workspace, home, dataDir, apps, server, job, folder, daemon } =
    await leftRunning(false);

  const off = await startPlatform({
    apps,
    dataDir,
    env: { HOME: home, ...OFF },
    port: restartPort,
    hold: true,
  });
  const via = new Via(off, ada, workspace);
  await ready(via);
  expect(off.output()).toContain(
    "The server's computer is turned off (BB_MACHINES_SERVER_COMPUTER=0): its daemon from before is told to stop everything it runs.",
  );
  await waitUntil(
    () =>
      !alive(daemon) &&
      sleeping(job).length === 0 &&
      sleeping(job + 50).length === 0,
    15_000,
  );
  const log = readdirSync(join(folder, "jobs"), { recursive: true })
    .map(String)
    .find((path) => path.endsWith("long/output.log"))!;
  expect(readFileSync(join(folder, "jobs", log), "utf8")).toContain(
    "[Stopped when the server stopped.]",
  );

  // Kept, with what it was, offline, and why.
  const listed = (await via.ok("list", { settle: true })).machines;
  expect(listed).toMatchObject([
    {
      id: server.id,
      name: "server",
      server: true,
      online: false,
      home: server.home,
      off: offWords("server"),
    },
  ]);
  // Nothing runs there, and every call about it says why.
  for (const [op, input] of [
    ["exec.start", { run: "again", command: "echo hi", waitMs: 0 }],
    ["files.list", { path: "." }],
    ["jobs.follow", { scope: "work", id: "long", from: 0, waitMs: 0 }],
    ["terminals.list", { scope: "work" }],
  ] as const) {
    expect(await via.call(op, { machine: server.id, ...input })).toEqual({
      error: { name: "Unavailable", message: offWords("server") },
    });
  }
  // The token its daemon kept connects nothing while it is off.
  const { token } = JSON.parse(
    readFileSync(join(folder, "daemon.json"), "utf8"),
  ) as { token: string };
  const asked = await fetch(`${off.url}/open/machines/api/computers/connect`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(asked.status).toBe(401);
  // Its row on Machines' page says it is turned off, and why, not that it is offline.
  const browser = await launch("chromium");
  try {
    const context = await browser.newContext();
    await context.addCookies(
      [...ada.cookies].map(([name, value]) => ({ name, value, url: off.url })),
    );
    const page = await context.newPage();
    await page.goto(`${off.url}/a/machines/`);
    const row = page
      .frameLocator("iframe.app-frame")
      .locator('[data-machine-row="server"]');
    await row
      .locator('[data-machine-status="turned-off"]')
      .waitFor({ timeout: 30_000 });
    expect(await row.textContent()).toContain(
      "This server is set to run no commands on its own computer (BB_MACHINES_SERVER_COMPUTER=0), so nothing runs here.",
    );
  } finally {
    await browser.close();
  }
  // No daemon was started, and nothing came online while it was off.
  await sleep(2_000);
  expect((await via.ok("get", { machine: server.id })).online).toBe(false);
  expect(Number(readFileSync(join(folder, "pid"), "utf8"))).toBe(daemon);
  await off.stop();

  // On again: the same computer, its daemon carrying on with the token it kept.
  const on = await startPlatform({
    apps,
    dataDir,
    env: { HOME: home },
    port: restartPort,
    hold: true,
  });
  const back = new Via(on, ada, workspace);
  const again = await online(back, (one) => one.server, false, 60_000);
  expect(again).toMatchObject({ id: server.id, off: null });
  expect(
    await back.ok("exec.start", {
      machine: server.id,
      run: "on",
      command: "pwd",
      waitMs: 20_000,
    }),
  ).toMatchObject({ done: true, exitCode: 0, output: `${home}\n` });
  // Its owner sees it whole again: one computer, not a second one made beside it.
  expect((await back.ok("list", {})).machines).toHaveLength(1);
});

test("a job the server's computer left running after its daemon was killed outright is stopped by Machines, started with it turned off", async () => {
  const { ada, workspace, home, dataDir, apps, server, job, folder } =
    await leftRunning(true);
  const off = await startPlatform({
    apps,
    dataDir,
    env: { HOME: home, ...OFF },
    port: restartPort,
    hold: true,
  });
  const via = new Via(off, ada, workspace);
  await ready(via);
  await waitUntil(() => sleeping(job).length === 0, 15_000);
  const log = readdirSync(join(folder, "jobs"), { recursive: true })
    .map(String)
    .find((path) => path.endsWith("long/output.log"))!;
  expect(readFileSync(join(folder, "jobs", log), "utf8")).toContain(
    "[Stopped: this server is set to run no commands on its own computer.]",
  );
  expect((await via.ok("get", { machine: server.id })).off).toBe(
    offWords("server"),
  );
});
