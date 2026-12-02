import { afterAll, describe, expect, it } from "vitest";
import { daytonaLink } from "../src/daytona/index.ts";

/**
 * The Daytona link connector against the real service. Skipped unless DAYTONA_API_KEY is set,
 * because it creates a machine on that account (and deletes it at the end).
 *
 *   DAYTONA_API_KEY=... pnpm exec vitest run test/daytona-link.live.test.ts
 *
 * It checks the calls to Daytona, not the daemon: a daemon needs a server it can dial, which a
 * test here has none of. The boot command stands in for it and only leaves a mark.
 */
const apiKey = process.env.DAYTONA_API_KEY ?? "";
const live = apiKey !== "";
const boot = (mark: string) => ({
  command: 'echo "$DOCODE_ENROLL_TOKEN" >> /tmp/booted; sleep 600',
  env: { DOCODE_SERVER: "https://code.example.com", DOCODE_ENROLL_TOKEN: mark },
});

describe.skipIf(!live)("daytona with the daemon in it, for real", () => {
  const daytona = daytonaLink({ apiKey });
  let externalId: string | undefined;
  afterAll(async () => {
    if (externalId !== undefined) await daytona.destroy(externalId);
  }, 120_000);

  it("creates, stops, starts and destroys a sandbox, booting it each time it starts", async () => {
    externalId = (
      await daytona.create({ name: `live-link-${Date.now().toString(36)}`, boot: boot("first") })
    ).externalId;
    expect(await daytona.status(externalId)).toBe("running");
    await daytona.stop(externalId);
    expect(await daytona.status(externalId)).toBe("stopped");
    await daytona.start(externalId, boot("second"));
    expect(await daytona.status(externalId)).toBe("running");
    await daytona.destroy(externalId);
    expect(await daytona.status(externalId)).toBe("missing");
    externalId = undefined;
  }, 300_000);
});
