/**
 * The platform's stop is quiet: a backend following the members (app-kit's `followRemovals`
 * and `followJoins`) says nothing about it while the platform stops. The wait it held, and every
 * ask after it until the backends have ended, is answered "The platform is stopping." and
 * app-kit says nothing about that, nor about not reaching the platform after it.
 */
import { afterAll, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  startPlatform,
  withTwo,
} from "./platform.ts";

afterAll(cleanUp);

test("a backend still following while the platform stops says nothing", async () => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "follower")),
  });
  await platform.waitFor(/\[follower\] ready on/);
  await platform.stop();
  expect(platform.output()).not.toMatch(/Following (removed|joined) members/);
});

test("a backend following the members says nothing, and the stop is as quick", async () => {
  const { platform, ada, workspace } = await withTwo({
    apps: appsDir(fixture("apps", "roster")),
  });
  await platform.waitFor(/\[roster\] ready/);
  const roster = async (op: string, input: unknown = {}) =>
    (
      await frameCall(
        platform.url,
        await ada.frameToken("roster"),
        `/api/w/${workspace}/test.bb.roster/${op}`,
        input,
      )
    ).body;
  await roster("follow", { after: "0" });
  await roster("joins", { after: "0" });
  // Both joins are taken, so each follow now waits on the platform for the next.
  await expect.poll(async () => (await roster("seen")).joined.length).toBe(2);

  const started = Date.now();
  await platform.stop();
  const took = Date.now() - started;
  console.log(`stop took ${took} ms`);
  const output = platform.output();
  expect(output).not.toMatch(/Following (removed|joined) members/);
  expect(took).toBeLessThan(3000);
});
