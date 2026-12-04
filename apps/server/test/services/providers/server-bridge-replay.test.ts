import { describe, expect, it } from "vitest";
import { turnScope, type ThreadEvent } from "@bb/domain";
import {
  createReplayLedger,
  type StoredOpenTurnRow,
} from "../../../src/services/providers/server-bridge-replay.js";

const THREAD = { threadId: "thr_1", providerThreadId: "p-1" };
const TURN = "turn-1";

function row(
  type: string,
  itemId: string | null,
  data: Record<string, unknown>,
): StoredOpenTurnRow {
  return { type, itemId, data: JSON.stringify(data) };
}

function started(itemId: string): ThreadEvent {
  return {
    type: "item/started",
    ...THREAD,
    scope: turnScope(TURN),
    item: { type: "agentMessage", id: itemId, text: "" },
  };
}

function completed(itemId: string, text: string): ThreadEvent {
  return {
    type: "item/completed",
    ...THREAD,
    scope: turnScope(TURN),
    item: { type: "agentMessage", id: itemId, text },
  };
}

function text(itemId: string, delta: string): ThreadEvent {
  return {
    type: "item/agentMessage/delta",
    ...THREAD,
    scope: turnScope(TURN),
    itemId,
    delta,
  };
}

function output(itemId: string, delta: string, reset = false): ThreadEvent {
  return {
    type: "item/commandExecution/outputDelta",
    ...THREAD,
    scope: turnScope(TURN),
    itemId,
    delta,
    ...(reset ? { reset: true } : {}),
  };
}

function progress(itemId: string, message: string): ThreadEvent {
  return {
    type: "item/toolCall/progress",
    ...THREAD,
    scope: turnScope(TURN),
    itemId,
    message,
  };
}

function deltasOf(events: (ThreadEvent | null)[]): (string | null)[] {
  return events.map((event) =>
    event !== null && "delta" in event ? event.delta : null,
  );
}

describe("the replay ledger of a turn that was open when the server stopped", () => {
  it("drops what is stored and lets the rest of a replayed answer through", () => {
    const ledger = createReplayLedger({
      turnId: TURN,
      rows: [
        row("turn/started", null, {}),
        row("turn/input/accepted", null, { clientRequestId: "creq_1" }),
        row("item/started", "done", { item: { id: "done" } }),
        row("item/agentMessage/delta", "done", { delta: "Calling wait." }),
        row("item/completed", "done", { item: { id: "done" } }),
        row("item/started", "open", { item: { id: "open" } }),
        row("item/agentMessage/delta", "open", { delta: "The quick " }),
        row("item/agentMessage/delta", "open", { delta: "brown" }),
      ],
    });
    expect(ledger.clientRequestIds).toEqual(["creq_1"]);
    expect(ledger.itemIds()).toEqual({ open: ["open"], settled: ["done"] });

    expect(
      ledger.admit({
        type: "turn/started",
        ...THREAD,
        scope: turnScope(TURN),
      }),
    ).toBeNull();
    expect(
      ledger.admit({
        type: "turn/input/accepted",
        ...THREAD,
        scope: turnScope(TURN),
        clientRequestId: "creq_1" as never,
      }),
    ).toBeNull();
    expect(ledger.admit(started("done"))).toBeNull();
    expect(ledger.admit(text("done", "Calling wait."))).toBeNull();
    expect(ledger.admit(completed("done", "Calling wait."))).toBeNull();
    expect(ledger.admit(started("open"))).toBeNull();
    expect(
      deltasOf([
        ledger.admit(text("open", "The qui")),
        ledger.admit(text("open", "ck brown f")),
        ledger.admit(text("open", "ox")),
      ]),
    ).toEqual([null, " f", "ox"]);
    expect(
      ledger.admit(completed("open", "The quick brown fox")),
    ).not.toBeNull();
    expect(ledger.admit(completed("open", "The quick brown fox"))).toBeNull();
    expect(ledger.admit(started("new"))).not.toBeNull();
    expect(deltasOf([ledger.admit(text("new", "more"))])).toEqual(["more"]);
  });

  it("holds back a replayed answer that says something else until the item completes", () => {
    const ledger = createReplayLedger({
      turnId: TURN,
      rows: [
        row("item/started", "open", { item: { id: "open" } }),
        row("item/agentMessage/delta", "open", { delta: "The quick brown" }),
      ],
    });
    expect(
      deltasOf([
        ledger.admit(text("open", "A slow")),
        ledger.admit(text("open", " green turtle")),
      ]),
    ).toEqual([null, null]);
    expect(
      ledger.admit(completed("open", "A slow green turtle")),
    ).toMatchObject({ item: { text: "A slow green turtle" } });
  });

  it("carries command output on from what is stored, and resets it when the command ran again", () => {
    const rows = [
      row("item/started", "cmd", { item: { id: "cmd" } }),
      row("item/commandExecution/outputDelta", "cmd", { delta: "one\n" }),
      row("item/commandExecution/outputDelta", "cmd", { delta: "two\n" }),
    ];
    const carriedOn = createReplayLedger({ turnId: TURN, rows });
    expect(carriedOn.admit(output("cmd", "one\n"))).toBeNull();
    expect(carriedOn.admit(output("cmd", "two\nthree\n"))).toEqual(
      output("cmd", "three\n"),
    );
    expect(carriedOn.admit(output("cmd", "four\n"))).toEqual(
      output("cmd", "four\n"),
    );

    const ranAgain = createReplayLedger({ turnId: TURN, rows });
    expect(ranAgain.admit(output("cmd", "one\n"))).toBeNull();
    expect(ranAgain.admit(output("cmd", "uno\n", true))).toEqual(
      output("cmd", "uno\n", true),
    );
    expect(ranAgain.admit(output("cmd", "dos\n"))).toEqual(
      output("cmd", "dos\n"),
    );
  });

  it("drops progress lines an item already showed", () => {
    const ledger = createReplayLedger({
      turnId: TURN,
      rows: [
        row("item/started", "tool", { item: { id: "tool" } }),
        row("item/toolCall/progress", "tool", { message: "waited 1s of 4s" }),
      ],
    });
    expect(ledger.admit(progress("tool", "waited 1s of 4s"))).toBeNull();
    expect(ledger.admit(progress("tool", "waited 2s of 4s"))).not.toBeNull();
    expect(ledger.admit(progress("tool", "waited 2s of 4s"))).toBeNull();
  });

  it("is done when the turn completes", () => {
    const ledger = createReplayLedger({
      turnId: TURN,
      rows: [row("item/started", "open", { item: { id: "open" } })],
    });
    expect(ledger.finished).toBe(false);
    expect(
      ledger.admit({
        type: "turn/completed",
        ...THREAD,
        scope: turnScope(TURN),
        status: "completed",
      }),
    ).not.toBeNull();
    expect(ledger.finished).toBe(true);
    expect(ledger.admit(started("open"))).not.toBeNull();
  });
});
