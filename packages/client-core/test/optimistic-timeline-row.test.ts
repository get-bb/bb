import type { TimelineRow } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import {
  appendPendingSteerRows,
  OPTIMISTIC_TIMELINE_ROW_ID_PREFIX,
} from "../src/timeline/optimistic-timeline-row.js";

function userRow(id: string, text: string): TimelineRow {
  return {
    id,
    kind: "conversation",
    role: "user",
    threadId: "thr_1",
    turnId: null,
    messageSeq: 0,
    sourceSeqStart: 0,
    sourceSeqEnd: 0,
    startedAt: 1,
    createdAt: 1,
    text,
    mentions: [],
    attachments: null,
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: { isGrouped: false, kind: "steer", status: "pending" },
  };
}

const optimistic = (name: string, text: string) =>
  userRow(`${OPTIMISTIC_TIMELINE_ROW_ID_PREFIX}${name}`, text);

describe("appendPendingSteerRows", () => {
  it("returns the rows as they are when no steer is pending", () => {
    const rows = [userRow("a", "first"), optimistic("b", "second")];
    expect(appendPendingSteerRows(rows, [])).toBe(rows);
  });

  it("shows a steer once when the server's pending row arrives while the row drawn on send is still there", () => {
    const rows = [userRow("a", "first"), optimistic("b", "steer me")];
    const pending = [userRow("thr_1:user-seed:12", "steer me")];
    expect(appendPendingSteerRows(rows, pending).map((row) => row.id)).toEqual([
      "a",
      "thr_1:user-seed:12",
    ]);
  });

  it("keeps the row drawn on send for a steer the server has not reported yet", () => {
    const rows = [optimistic("b", "one"), optimistic("c", "two")];
    const pending = [userRow("thr_1:user-seed:12", "one")];
    expect(appendPendingSteerRows(rows, pending).map((row) => row.id)).toEqual([
      `${OPTIMISTIC_TIMELINE_ROW_ID_PREFIX}c`,
      "thr_1:user-seed:12",
    ]);
  });

  it("takes one row drawn on send per pending steer when the same text is sent twice", () => {
    const rows = [optimistic("b", "again"), optimistic("c", "again")];
    const pending = [userRow("thr_1:user-seed:12", "again")];
    expect(appendPendingSteerRows(rows, pending).map((row) => row.id)).toEqual([
      `${OPTIMISTIC_TIMELINE_ROW_ID_PREFIX}c`,
      "thr_1:user-seed:12",
    ]);
  });

  it("leaves rows the server sent alone, whatever their text", () => {
    const rows = [userRow("a", "steer me")];
    const pending = [userRow("thr_1:user-seed:12", "steer me")];
    expect(appendPendingSteerRows(rows, pending).map((row) => row.id)).toEqual([
      "a",
      "thr_1:user-seed:12",
    ]);
  });
});
