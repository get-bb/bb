import { describe, expect, it } from "vitest";
import { daytonaSettings, readDaytonaConfig } from "../machines-daytona/config.ts";
import type { MachineKind } from "../machines/contract.ts";
import { DIRECT_SANDBOX } from "../machines/providers.ts";
import { deployment } from "./helpers.ts";

describe("the minutes Daytona is asked to stop an unused sandbox after", () => {
  const minutes = (env: Record<string, string>) => readDaytonaConfig(env).autoStopMinutes;

  it("come a quarter of an hour after the app's own idle stop, unless they are set", () => {
    // The app stops a thread's sandbox after 15 minutes unused: Daytona's stop is the one behind it.
    expect(minutes({})).toBe(30);
    expect(minutes({ DOCODE_SANDBOX_IDLE_MS: String(60 * 60_000) })).toBe(75);
    expect(minutes({ DOCODE_SANDBOX_IDLE_MS: "90000" })).toBe(17);
    expect(minutes({ DOCODE_SANDBOX_IDLE_MS: "nonsense" })).toBe(30);
  });

  it("are what the deployment says, 0 being never, and nothing that is not a number of minutes", () => {
    expect(minutes({ DOCODE_DAYTONA_AUTO_STOP_MINUTES: "45" })).toBe(45);
    expect(
      minutes({ DOCODE_DAYTONA_AUTO_STOP_MINUTES: "45", DOCODE_SANDBOX_IDLE_MS: "3600000" }),
    ).toBe(45);
    expect(minutes({ DOCODE_DAYTONA_AUTO_STOP_MINUTES: "0" })).toBe(0);
    for (const wrong of ["-1", "1.5", "soon"]) {
      // A wrong setting does not stop the server: Daytona is not offered, and says why.
      const config = readDaytonaConfig({
        DAYTONA_API_KEY: "key",
        DOCODE_DAYTONA_AUTO_STOP_MINUTES: wrong,
      });
      expect(daytonaSettings(config)).toEqual({
        lacks: expect.stringMatching(/^DOCODE_DAYTONA_AUTO_STOP_MINUTES is /),
      });
    }
  });
});

describe("the machines-daytona plugin", () => {
  const kindsWith = async (env: Record<string, string>) => {
    const bb = await deployment(env);
    try {
      const { kinds } = await bb.api<{ kinds: MachineKind[] }>(
        "sawyer",
        "GET",
        "/api/v1/machines/kinds",
      );
      return kinds;
    } finally {
      await bb.close();
    }
  };

  it("adds Daytona to the machines on offer where the deployment has a key", async () => {
    const kinds = await kindsWith({ DAYTONA_API_KEY: "key" });
    expect(kinds).toContainEqual(
      expect.objectContaining({ id: "daytona", traits: DIRECT_SANDBOX }),
    );
    // The one with the daemon in it waits to be named.
    expect(kinds.map((kind) => kind.id)).not.toContain("daytona-link");
  });

  it("offers nothing from Daytona without a key, or with a stop it cannot read", async () => {
    expect((await kindsWith({})).map((kind) => kind.id)).not.toContain("daytona");
    const wrong = await kindsWith({
      DAYTONA_API_KEY: "key",
      DOCODE_DAYTONA_AUTO_STOP_MINUTES: "soon",
    });
    expect(wrong.map((kind) => kind.id)).not.toContain("daytona");
  });
});
