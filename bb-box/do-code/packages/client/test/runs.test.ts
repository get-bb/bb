// The runs of a chat (`runsOf`): what begins one, what joins one, and what a wake opens.
import type { ChatMessage } from "@do-code/protocol";
import { describe, expect, it } from "vitest";
import { runsOf } from "../src/runs.ts";

const user = (id: string, at: number, intent?: ChatMessage["intent"]): ChatMessage => ({
  id: `e_${id}`,
  clientId: id,
  role: "user",
  parts: [{ type: "text", text: id }],
  status: "done",
  createdAt: at,
  ...(intent === undefined ? {} : { intent }),
});
const reply = (id: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "ok" }],
  status: "done",
  createdAt: at,
  ...extra,
});
const row = (id: string, at: number): ChatMessage => ({
  id,
  role: "notice",
  parts: [{ type: "row", kind: "commands.ended", title: "Ended" }],
  status: "done",
  createdAt: at,
});

describe("the runs of a chat", () => {
  it("begin with a person's message, take what follows, and a steer joins the run at work", () => {
    const { runs, runOf, intents } = runsOf(
      {
        messages: [user("u1", 1), reply("a1", 2, { status: "streaming" }), user("u2", 3)],
        busy: true,
      },
      { createdAt: 0 },
    );
    expect(runs.map((run) => [run.id, run.members])).toEqual([["run:u1", [0, 1, 2]]]);
    expect(intents).toEqual(["turn_start", undefined, "steer"]);
    expect(runOf[2]?.id).toBe("run:u1");
  });

  it("begin again with a message once the run is over, or one that was queued", () => {
    const { runs, intents } = runsOf(
      {
        messages: [
          user("u1", 1),
          reply("a1", 2),
          user("u2", 3),
          reply("a2", 4),
          user("u3", 5, "queued"),
        ],
        busy: false,
      },
      { createdAt: 0 },
    );
    expect(runs.map((run) => run.id)).toEqual(["run:u1", "run:u2", "run:u3"]);
    expect(intents[4]).toBe("queued_turn");
  });

  it("give a wake a run of its own, opened by the rows that woke it, named as its first id was", () => {
    const { runs, times } = runsOf(
      {
        messages: [
          user("u1", 1),
          reply("a1", 2),
          row("r1", undefined as never),
          reply("w1", 9, { wake: true }),
        ],
        busy: false,
      },
      { createdAt: 0, idOf: (id) => (id === "w1" ? "live:7" : id) },
    );
    expect(runs.map((run) => [run.id, run.members])).toEqual([
      ["run:u1", [0, 1]],
      ["run:live:7", [2, 3]],
    ]);
    // A message with no time takes the one before it.
    expect(times[2]).toBe(2);
  });
});
