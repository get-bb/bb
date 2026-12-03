import { afterEach, describe, expect, it, vi } from "vitest";
import { computerSandbox, JOB_ANSWER_MS } from "../src/sandbox.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("a request about a job, asked of a link that says nothing at all", () => {
  it("is given the command's own wait and the link's time to fail it, then ends in a sentence", async () => {
    vi.useFakeTimers();
    const asked: string[] = [];
    const sandbox = computerSandbox({
      id: "silent",
      home: "/home/agent",
      link: {
        fetch: (request: Request) => {
          asked.push(new URL(request.url).pathname);
          return new Promise<Response>(() => {});
        },
      } as never,
    });
    let outcome: unknown = "waiting";
    const waitMs = 10 * 60_000;
    sandbox.jobs!("agent-1")
      .follow("j", { from: 0, waitMs })
      .then(
        () => (outcome = "answered"),
        (error: unknown) => (outcome = error),
      );
    // A ten-minute wait is not cut while the command may still be running, nor in the two
    // minutes the link gives itself to say the connection was lost.
    await vi.advanceTimersByTimeAsync(waitMs + JOB_ANSWER_MS - 1_000);
    expect(asked).toEqual(["/job"]);
    expect(outcome).toBe("waiting");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toBe(
      "The computer's link did not answer about the command in time. The command may still be running there: look at it before running it again.",
    );
  });
});
