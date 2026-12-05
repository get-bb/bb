import { describe, expect, it } from "vitest";
import { resolveSettings, type RawSettings } from "./configuration.js";

function settings(overrides: Partial<RawSettings> = {}): RawSettings {
  return {
    tokenId: "token-id",
    tokenSecret: "token-secret",
    appName: "bb-sandboxes",
    idleMinutes: 15,
    ...overrides,
  };
}

describe("idle hibernation", () => {
  it("rejects a delay outside the supported range", () => {
    expect(resolveSettings(settings({ idleMinutes: 1.5 }))).toEqual({
      ok: false,
      message:
        "idleMinutes must be a whole number between 0 and 1440, not 1.5.",
    });
  });
});
