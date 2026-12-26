import { deleteThreadEventSuffixInTransaction } from "@bb/db";
import { expect, it } from "vitest";
import { getThreadMessage } from "../../../src/services/threads/timeline.js";
import { recordStatementExecutions } from "../../helpers/statement-executions.js";
import {
  appendRows,
  withTestThread,
  type RowSpec,
} from "../../helpers/timeline-cache-fixture.js";

function reply(turnId: string, text: string): RowSpec[] {
  const itemId = "reply-" + turnId;
  return [
    { type: "turn/started", turnId },
    {
      type: "item/completed",
      turnId,
      itemId,
      itemKind: "agentMessage",
      data: { item: { type: "agentMessage", id: itemId, text } },
    },
    { type: "turn/completed", turnId, data: { status: "completed" } },
  ];
}

it("changes the selected message and context without fetching the same event payloads", () => {
  withTestThread((fixture) => {
    const { db, thread } = fixture;
    const maxSeq = appendRows(fixture, [
      ...reply("one", "red"),
      ...reply("two", "green"),
      ...reply("three", "blue"),
    ]);
    const read = (seq: number, before: number) =>
      getThreadMessage(db, thread, {
        seq,
        maxSeq,
        before,
        after: 0,
        includeClearedContextHistory: false,
        completedTurnDisplay: "collapse",
      });
    const payloadRows = (work: () => void) =>
      recordStatementExecutions(db.$client, work)
        .filter(
          ({ sql }) =>
            sql.includes('from "events"') && sql.includes('"created_at"'),
        )
        .reduce((count, query) => count + query.rows, 0);

    expect(
      payloadRows(() => {
        expect(read(2, 0).message.text).toBe("red");
      }),
    ).toBeGreaterThan(0);
    const reread = payloadRows(() => {
      const window = read(8, 1);
      expect(window.message.text).toBe("blue");
      expect(window.before.map((row) => row.text)).toEqual(["green"]);
    });
    expect(reread).toBe(0);
  });
});

it("refreshes replies replaced at the same sequence locally or on another connection", () => {
  withTestThread((fixture) => {
    const { db, coldDb, thread } = fixture;
    const maxSeq = appendRows(fixture, reply("first", "old"));
    const read = () =>
      getThreadMessage(db, thread, {
        seq: 2,
        before: 0,
        after: 0,
        maxSeq,
        completedTurnDisplay: "flat",
        includeClearedContextHistory: true,
      }).message.text;

    expect(read()).toBe("old");
    db.transaction((tx) =>
      deleteThreadEventSuffixInTransaction(tx, {
        threadId: thread.id,
        cutoffSequence: 1,
        oldMaxSequence: maxSeq,
      }),
    );
    appendRows(fixture, reply("replacement", "new"));
    expect(read()).toBe("new");

    coldDb.$client
      .prepare(
        "UPDATE events SET data = json_set(data, '$.item.text', ?) WHERE thread_id = ? AND sequence = 2",
      )
      .run("external", thread.id);
    expect(read()).toBe("external");
  });
});
