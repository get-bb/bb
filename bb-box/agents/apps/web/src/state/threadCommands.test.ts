import type { ThreadCommands } from "@bb-box/agents-client/page";
import * as Cause from "effect/Cause";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../page", () => ({
  thisPage: () => ({ threadCommands: async () => undefined }),
}));

import {
  queuedIdOfRun,
  setThreadCommandsForTests,
  threadCommands,
} from "./threadCommands";

const failure = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  result._tag === "Failure"
    ? (Cause.squash(result.cause) as Error).message
    : null;

/** The page's commands, recording what they were asked; `send` waits on `gate` when given one. */
function fake(gate?: Promise<void>) {
  const asked: string[] = [];
  const commands = new Proxy({} as ThreadCommands, {
    // Not a thenable: the page's commands are handed out by a promise.
    get: (_target, name: string) =>
      name === "then"
        ? undefined
        : async (input: { threadId: string; text?: string }) => {
            asked.push(`${name} ${input.threadId} ${input.text ?? ""}`.trim());
            if (name === "send" && gate !== undefined) await gate;
            if (input.text === "refuse")
              throw new Error("The gateway said no.");
          },
  });
  setThreadCommandsForTests(commands);
  return asked;
}

afterEach(() => setThreadCommandsForTests(undefined));

describe("a queued message", () => {
  it("is named by the message its run is of", () => {
    expect(queuedIdOfRun("run:msg_1")).toBe("msg_1");
    expect(queuedIdOfRun("msg_2")).toBe("msg_2");
  });
});

describe("the composer's commands", () => {
  const message = {
    threadId: "t1",
    messageId: "m1",
    text: "hi",
    attachments: [],
  };

  it("run one thread's commands one after another, and other threads' meanwhile", async () => {
    let open = () => {};
    const asked = fake(new Promise<void>((resolve) => (open = resolve)));
    const registry = AtomRegistry.make();
    const first = threadCommands.send.run(registry, {
      ...message,
      delivery: "auto",
    });
    const second = threadCommands.queueResume.run(registry, { threadId: "t1" });
    const other = threadCommands.queueResume.run(registry, { threadId: "t2" });
    await other;
    expect(asked).toEqual(["send t1 hi", "queueResume t2"]);
    open();
    await Promise.all([first, second]);
    expect(asked).toEqual(["send t1 hi", "queueResume t2", "queueResume t1"]);
  });

  it("say a refusal as a failure in the gateway's words", async () => {
    fake();
    const result = await threadCommands.send.run(AtomRegistry.make(), {
      ...message,
      text: "refuse",
      delivery: "queue",
    });
    expect(failure(result)).toBe("The gateway said no.");
  });

  it("refuse to restart a run with a message, and ask nothing", async () => {
    const asked = fake();
    const result = await threadCommands.send.run(AtomRegistry.make(), {
      ...message,
      delivery: "restart",
    });
    expect(failure(result)).toBe(
      "Restarting a run with a new message is not supported; stop it first.",
    );
    expect(asked).toEqual([]);
  });

  it("say so when nobody is signed in", async () => {
    const result = await threadCommands.queueResume.run(AtomRegistry.make(), {
      threadId: "t1",
    });
    expect(failure(result)).toBe("You are signed out. Sign in again.");
  });
});
