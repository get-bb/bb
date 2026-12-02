/**
 * Time to stop (docs/protocol/1-manifest.md, `backend.stopSeconds`): a backend that asks for
 * longer is given it, one that does not gets three seconds, and a second Ctrl-C stops them all
 * at once.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  alive,
  appsDir,
  cleanUp,
  fixture,
  type Running,
  startPlatform,
  waitUntil,
} from "./platform.ts";

afterAll(cleanUp);

const start = async () => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "drainer"), fixture("apps", "stubborn")),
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
  expect(took).toBeLessThan(8000);
  expect(alive(pidOf(platform, "stubborn"))).toBe(false);
  expect(await stubbornEnded).toBeGreaterThanOrEqual(2900);
  expect(await stubbornEnded).toBeLessThan(4000);
  expect(platform.output()).toMatch(
    /Waiting up to 8 s for Drainer, Stubborn to stop\. Press Ctrl-C again to stop now\./,
  );
}, 20_000);

test("a second Ctrl-C stops every backend at once", async () => {
  const platform = await start();
  const started = Date.now();
  const stopped = platform.stop("SIGINT");
  await platform.waitFor(/\[drainer\] draining/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  platform.child.kill("SIGINT");
  await stopped;
  expect(Date.now() - started).toBeLessThan(2500);
  expect(platform.output()).toContain("Stopping now.");
  expect(existsSync(fileOf(platform, "drainer", "drained"))).toBe(false);
  await waitUntil(() => !alive(pidOf(platform, "drainer")), 2000);
  expect(alive(pidOf(platform, "stubborn"))).toBe(false);
}, 20_000);

/** The process's parent, from /proc. */
const parentOf = (pid: number) =>
  Number(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[1]);

test("a supervisor that does not answer is not the last word: the backend's group is killed too", async () => {
  const platform = await start();
  const stubborn = pidOf(platform, "stubborn");
  // The supervisor: the child of the platform that the backend runs under.
  let supervisor = stubborn;
  while (parentOf(supervisor) !== platform.child.pid) supervisor = parentOf(supervisor);
  // Wedged: it reads nothing and signals nothing until it is killed.
  process.kill(supervisor, "SIGSTOP");
  try {
    await platform.stop("SIGTERM");
    await waitUntil(() => !alive(stubborn), 2000);
  } finally {
    if (alive(stubborn)) process.kill(stubborn, "SIGKILL");
    if (alive(supervisor)) process.kill(supervisor, "SIGKILL");
  }
}, 30_000);
