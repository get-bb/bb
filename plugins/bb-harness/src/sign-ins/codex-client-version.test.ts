import { describe, expect, it } from "vitest";
import {
  CODEX_CLIENT_VERSION_FLOOR,
  codexClientVersion,
  newerVersion,
} from "./codex-client-version.js";

function registry(answers: Array<() => Response>): {
  fetch: typeof fetch;
  calls: () => number;
} {
  let calls = 0;
  return {
    fetch: (async () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (answer === undefined) {
        throw new Error("offline");
      }
      return answer();
    }) as typeof fetch,
    calls: () => calls,
  };
}

describe("Codex client version", () => {
  it("compares versions by number", () => {
    expect(newerVersion("0.177.1", "0.99.9")).toBe("0.177.1");
    expect(newerVersion("0.177.1", "0.178.0")).toBe("0.178.0");
    expect(newerVersion("nightly", "0.178.0")).toBe("0.178.0");
  });

  it("uses the newest Codex release and checks again only after hours", async () => {
    let now = 0;
    const npm = registry([() => Response.json({ version: "0.180.2" })]);
    const version = codexClientVersion({ fetch: npm.fetch, now: () => now });

    expect(await version()).toBe("0.180.2");
    now += 60_000;
    expect(await version()).toBe("0.180.2");
    expect(npm.calls()).toBe(1);
    now += 7 * 60 * 60 * 1_000;
    await version();
    expect(npm.calls()).toBe(2);
  });

  it("falls back to the last known version when the registry fails or lies", async () => {
    const offline = codexClientVersion({
      fetch: (async () => {
        throw new Error("offline");
      }) as typeof fetch,
      now: () => 0,
    });
    expect(await offline()).toBe(CODEX_CLIENT_VERSION_FLOOR);

    const older = codexClientVersion({
      fetch: registry([() => Response.json({ version: "0.1.0" })]).fetch,
      now: () => 0,
    });
    expect(await older()).toBe(CODEX_CLIENT_VERSION_FLOOR);

    const garbled = codexClientVersion({
      fetch: registry([() => Response.json({ version: "latest" })]).fetch,
      now: () => 0,
    });
    expect(await garbled()).toBe(CODEX_CLIENT_VERSION_FLOOR);
  });
});
