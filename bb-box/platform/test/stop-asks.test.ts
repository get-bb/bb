/**
 * What a backend asks of the platform while the platform stops (a publish, the members, a call,
 * a revoke) is answered "The platform is stopping." until the backends have ended, never cut:
 * app-kit rejects each with `PlatformStopping`, and the output has no line about any of it. The
 * stop is as quick as the backend's own.
 */
import { afterAll, expect, test } from "vitest";
import { appsDir, cleanUp, fixture, startPlatform } from "./platform.ts";

afterAll(cleanUp);

test("a backend asking the platform for things while it stops is told it is stopping", async () => {
  const platform = await startPlatform({
    apps: appsDir(fixture("apps", "teller")),
  });
  await platform.waitFor(/\[teller\] teller: ticking/);

  const started = Date.now();
  await platform.stop();
  const took = Date.now() - started;
  console.log(`stop took ${took} ms`);
  const output = platform.output();
  expect(output).not.toMatch(/failed|was not told|Following/);
  const told = /teller: told the platform is stopping (\{.*\})/.exec(output);
  expect(told, output).not.toBeNull();
  // Every kind of ask the teller made in its last 300 ms was answered so.
  const counts = JSON.parse(told![1]!) as Record<string, number>;
  for (const ask of ["publish", "members", "call", "revoke"]) {
    expect(counts[ask], ask).toBeGreaterThan(0);
  }
  // The teller's 400 ms, and the platform's own.
  expect(took).toBeLessThan(1000);
});
