import { describe, expect, it } from "vite-plus/test";

import { serverUnreachedState } from "./ServerUnreached";

describe("serverUnreachedState", () => {
  it("says nothing while the page connects, and while the list is on its way", () => {
    for (const phase of ["connecting", "connected"] as const) {
      expect(serverUnreachedState({ phase, error: null })).toEqual({
        kind: "loading",
      });
    }
  });

  it("says the server is not reached while the page tries again, and why", () => {
    expect(
      serverUnreachedState({
        phase: "reconnecting",
        error: "The socket closed.",
      }),
    ).toEqual({
      kind: "unreached",
      trying: true,
      why: "The socket closed.",
    });
    expect(
      serverUnreachedState({ phase: "reconnecting", error: null }),
    ).toEqual({
      kind: "unreached",
      trying: true,
      why: null,
    });
  });

  it("says so of a device that is offline", () => {
    expect(serverUnreachedState({ phase: "offline", error: null })).toEqual({
      kind: "unreached",
      trying: false,
      why: "This device is offline.",
    });
  });

  it("says no connection is being made of a page that has only just loaded", () => {
    expect(serverUnreachedState(null)).toEqual({ kind: "idle" });
    expect(serverUnreachedState({ phase: "available", error: null })).toEqual({
      kind: "idle",
    });
  });
});
