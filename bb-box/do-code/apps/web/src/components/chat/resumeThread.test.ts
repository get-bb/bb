import { describe, expect, it } from "vite-plus/test";

import { CONTINUE_WORDS, howToResume, resumeThread } from "./resumeThread";

/**
 * A thread as the server keeps it, for what Resume does: a message sent to a thread at rest
 * starts a run (`threads.send`, delivery "auto"); `threads.queueResume` lets a held queue go, and
 * its messages run one after another (actor.ts `#drain`). What the person is shown having said
 * is `said`.
 */
function thread(state: { interrupted: boolean; held: string[] }) {
  const said: string[] = ["Build it.\n/stall"];
  const queue = state.held.map((text) => ({ text, held: true }));
  return {
    said,
    state: {
      resumableRunId: state.interrupted ? "run-1" : null,
      hasHeldQueuedRuns: queue.some((one) => one.held),
    },
    steps: {
      letQueueGo: async () => {
        for (const one of queue) one.held = false;
        while (queue.length > 0) said.push(queue.shift()!.text);
        return "ok" as const;
      },
      continueRun: async (text: string) => {
        said.push(text);
        return "ok" as const;
      },
    },
  };
}

describe("Resume", () => {
  it("lets a held queue go and adds nothing: three held messages are three messages", async () => {
    // Stop held the queue and interrupted the run: both may be resumed.
    const stopped = thread({
      interrupted: true,
      held: ["one", "two", "three"],
    });
    expect(howToResume(stopped.state)).toBe("letQueueGo");
    await resumeThread(howToResume(stopped.state)!, stopped.steps);
    expect(stopped.said.slice(1)).toEqual(["one", "two", "three"]);
    expect(stopped.said).not.toContain(CONTINUE_WORDS);
  });

  it("lets a held queue go when no run was interrupted", async () => {
    const held = thread({ interrupted: false, held: ["one", "two", "three"] });
    await resumeThread(howToResume(held.state)!, held.steps);
    expect(held.said.slice(1)).toEqual(["one", "two", "three"]);
  });

  it("asks an interrupted run with nothing waiting to go on, once", async () => {
    const interrupted = thread({ interrupted: true, held: [] });
    expect(howToResume(interrupted.state)).toBe("continueRun");
    await resumeThread(howToResume(interrupted.state)!, interrupted.steps);
    expect(interrupted.said.slice(1)).toEqual([CONTINUE_WORDS]);
  });

  it("does nothing for a thread with nothing to resume", () => {
    const resting = thread({ interrupted: false, held: [] });
    expect(howToResume(resting.state)).toBeNull();
  });
});
