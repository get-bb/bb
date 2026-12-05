import { describe, expect, it } from "vite-plus/test";

import {
  avatarLetter,
  canWriteRepositories,
  cleanToken,
  connectionTitle,
  DEVICE_POLL_FAILURES,
  deviceOutcomeMessage,
  expiryNote,
  pollDelayMs,
  scopesNote,
  waitForDeviceCode,
  type GitHubDeviceCode,
  type GitHubDevicePoll,
} from "./GitHubModel";

const CODE: GitHubDeviceCode = {
  userCode: "WDJB-MJHT",
  verificationUri: "https://github.com/login/device",
  expiresAt: 900_000,
  interval: 5,
};

/** A wait with a clock that moves only when the wait sleeps, and answers given in order. */
function harness(
  answers: ReadonlyArray<GitHubDevicePoll | Error>,
  code = CODE,
) {
  const controller = new AbortController();
  const slept: number[] = [];
  let clock = 0;
  let asked = 0;
  const outcome = waitForDeviceCode({
    code,
    signal: controller.signal,
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
    poll: async () => {
      const answer = answers[asked++];
      if (answer === undefined)
        throw new Error("asked more often than the test expected");
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { outcome, slept, controller, asked: () => asked };
}

describe("waiting on a code typed in at GitHub", () => {
  it("waits one interval before the first question and stops when the account is connected", async () => {
    const connection = { connected: true, login: "ada-dev" };
    const run = harness([
      { status: "pending" },
      { status: "done", connection },
    ]);
    expect(await run.outcome).toEqual({ kind: "done", connection });
    expect(run.slept).toEqual([5000, 5000]);
    expect(run.asked()).toBe(2);
  });

  it("slows down when the server says to", async () => {
    const run = harness([
      { status: "pending", interval: 10 },
      { status: "pending" },
      { status: "done" },
    ]);
    expect(await run.outcome).toEqual({ kind: "done", connection: null });
    expect(run.slept).toEqual([5000, 10_000, 10_000]);
  });

  it("ends when the code ran out or was refused at GitHub", async () => {
    expect(await harness([{ status: "expired" }]).outcome).toEqual({
      kind: "expired",
    });
    expect(
      await harness([{ status: "pending" }, { status: "denied" }]).outcome,
    ).toEqual({
      kind: "denied",
    });
  });

  it("stops by its own clock once the code is well past its end, without asking again", async () => {
    const run = harness([{ status: "pending" }], {
      ...CODE,
      expiresAt: 6000,
      interval: 20,
    });
    // 20 s: before the grace runs out. 40 s: past 6 s + 30 s.
    expect(await run.outcome).toEqual({ kind: "expired" });
    expect(run.asked()).toBe(1);
  });

  it("asks again after a failed question, and gives up after three in a row", async () => {
    const recovered = harness([
      new Error("offline"),
      new Error("offline"),
      { status: "done" },
    ]);
    expect(await recovered.outcome).toEqual({ kind: "done", connection: null });

    const failures = Array.from(
      { length: DEVICE_POLL_FAILURES },
      () => new Error("The server is restarting."),
    );
    const lost = harness([{ status: "pending" }, ...failures]);
    expect(await lost.outcome).toEqual({
      kind: "failed",
      message: "The server is restarting.",
    });
    expect(lost.asked()).toBe(1 + DEVICE_POLL_FAILURES);
  });

  it("stops asking when the person cancels", async () => {
    const controller = new AbortController();
    let asked = 0;
    const outcome = waitForDeviceCode({
      code: CODE,
      signal: controller.signal,
      now: () => 0,
      sleep: async () => {
        if (asked === 1) controller.abort();
      },
      poll: async () => {
        asked += 1;
        return { status: "pending" };
      },
    });
    expect(await outcome).toEqual({ kind: "cancelled" });
    expect(asked).toBe(1);
  });

  it("does not hide a connection that was made while the person was cancelling", async () => {
    const controller = new AbortController();
    const connection = { connected: true, login: "ada-dev" };
    const outcome = waitForDeviceCode({
      code: CODE,
      signal: controller.signal,
      now: () => 0,
      sleep: async () => undefined,
      poll: async () => {
        controller.abort();
        return { status: "done", connection };
      },
    });
    expect(await outcome).toEqual({ kind: "done", connection });
  });

  it("treats a question that fails because of the cancel as the cancel", async () => {
    const controller = new AbortController();
    const outcome = waitForDeviceCode({
      code: CODE,
      signal: controller.signal,
      now: () => 0,
      sleep: async () => undefined,
      poll: async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
    });
    expect(await outcome).toEqual({ kind: "cancelled" });
  });

  it("keeps the pace between one second and a minute", () => {
    expect(pollDelayMs(5)).toBe(5000);
    expect(pollDelayMs(0)).toBe(1000);
    expect(pollDelayMs(600)).toBe(60_000);
    expect(pollDelayMs(undefined)).toBe(5000);
    expect(pollDelayMs(Number.NaN, 7)).toBe(7000);
  });

  it("says in words why a code did not connect, and nothing when it did or was cancelled", () => {
    expect(deviceOutcomeMessage({ kind: "expired" })).toBe(
      "The code ran out before it was used. Get a new code to try again.",
    );
    expect(deviceOutcomeMessage({ kind: "denied" })).toContain(
      "told not to connect",
    );
    expect(
      deviceOutcomeMessage({
        kind: "failed",
        message: "Could not reach the server. ",
      }),
    ).toBe("Could not reach the server. Get a new code to try again.");
    expect(deviceOutcomeMessage({ kind: "cancelled" })).toBeNull();
    expect(deviceOutcomeMessage({ kind: "done", connection: null })).toBeNull();
  });
});

describe("a connected GitHub account", () => {
  it("is called by its name, else its login", () => {
    expect(
      connectionTitle({
        connected: true,
        login: "ada-dev",
        name: "Ada Lovelace",
      }),
    ).toBe("Ada Lovelace");
    expect(
      connectionTitle({ connected: true, login: "ada-dev", name: " " }),
    ).toBe("ada-dev");
    expect(connectionTitle({ connected: true })).toBe("GitHub account");
    expect(avatarLetter({ connected: true, login: "ada-dev" })).toBe("A");
    expect(avatarLetter({ connected: true })).toBe("?");
  });

  it("knows whether its scopes allow a push", () => {
    expect(canWriteRepositories(["repo", "read:org"])).toBe(true);
    expect(canWriteRepositories(["public_repo"])).toBe(true);
    expect(canWriteRepositories(["read:org"])).toBe(false);
    expect(canWriteRepositories([])).toBe(false);
    expect(canWriteRepositories(undefined)).toBeNull();
  });

  it("says what the scopes mean only where there is something to say", () => {
    expect(scopesNote(["repo", "read:org"])).toBeNull();
    expect(scopesNote(["read:org"])).toContain("lacks the repo scope");
    expect(scopesNote(["public_repo"])).toContain("public repositories");
    expect(scopesNote(undefined)).toContain("does not list scopes");
  });

  it("warns about a token that has run out or is about to", () => {
    const day = (at: number) => `day ${at}`;
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(expiryNote(undefined, 0, day)).toBeNull();
    expect(expiryNote(100, 100, day)).toEqual({
      tone: "warning",
      text: "The token ran out on day 100. Disconnect and connect a new one.",
    });
    expect(expiryNote(week - 1, 0, day)?.tone).toBe("warning");
    expect(expiryNote(week + 1, 0, day)).toEqual({
      tone: "muted",
      text: `The token runs out on day ${week + 1}.`,
    });
  });

  it("sends a pasted token without the white space a copy brings", () => {
    expect(cleanToken("  ghp_abc123\n")).toBe("ghp_abc123");
    expect(cleanToken("   ")).toBe("");
  });
});
