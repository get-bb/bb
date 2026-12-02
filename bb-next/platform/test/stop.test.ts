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

test("each backend is given the time its app asks for, and the person is told who is awaited", async () => {
  const platform = await start();
  const started = Date.now();
  await platform.stop("SIGTERM");
  const took = Date.now() - started;
  // Drainer took its four seconds and finished; stubborn was killed after its three.
  expect(existsSync(fileOf(platform, "drainer", "drained"))).toBe(true);
  expect(took).toBeGreaterThanOrEqual(4000);
  expect(took).toBeLessThan(8000);
  expect(alive(pidOf(platform, "stubborn"))).toBe(false);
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
