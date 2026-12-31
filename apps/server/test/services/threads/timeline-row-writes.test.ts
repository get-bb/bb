import type { TimelineRow } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import {
  listMissingTimelineRowKeys,
  planTimelineRowWrites,
} from "../../../src/services/threads/timeline-row-writes.js";

function message(id: string): TimelineRow {
  return {
    attachments: null,
    createdAt: 1,
    id,
    kind: "conversation",
    messageSeq: 1,
    role: "assistant",
    sourceSeqEnd: 1,
    sourceSeqStart: 1,
    startedAt: 1,
    text: id,
    threadId: "thread",
    turnId: "turn",
    turnRequest: null,
  };
}

function turn(id: string, children: TimelineRow[]): TimelineRow {
  return {
    children,
    completedAt: 1,
    createdAt: 1,
    id,
    kind: "turn",
    sourceSeqEnd: 1,
    sourceSeqStart: 1,
    startedAt: 1,
    status: "completed",
    summaryCount: children.length,
    threadId: "thread",
    turnId: "turn",
  };
}

const [a, b, c, d] = [message("a"), message("b"), message("c"), message("d")];
const before = [a, turn("turn", [b, turn("inner", [c, d])]), d];

function plan(rows: TimelineRow[], saved: TimelineRow[]) {
  const { changed, removed } = planTimelineRowWrites(rows, saved, new Map());
  const place = (key: { parentPath: string; position: number }) =>
    `${key.parentPath}:${key.position}`;
  return {
    changed: [...changed].map(place),
    removed: removed.map(place),
    missing: listMissingTimelineRowKeys(rows, [
      { parentPath: "", position: 0 },
      { parentPath: "", position: 2 },
      { parentPath: "1", position: 1 },
      { parentPath: "1/1", position: 1 },
    ]).map(place),
  };
}

describe("timeline row writes", () => {
  it("writes every row of a timeline that was never saved", () => {
    expect(plan(before, [])).toEqual({
      changed: [":0", ":1", "1:0", "1:1", "1/1:0", "1/1:1", ":2"],
      removed: [],
      missing: [],
    });
  });

  it("writes only what changed", () => {
    expect(plan([...before], before)).toMatchObject({
      changed: [],
      removed: [],
    });
    expect(
      plan([a, turn("turn", [b, turn("inner", [c, d, a])]), d], before),
    ).toMatchObject({ changed: [":1", "1:1", "1/1:2"], removed: [] });
  });

  it("removes rows that are gone at every level", () => {
    expect(plan([a, turn("turn", [b])], before)).toEqual({
      changed: [":1"],
      removed: ["1:1", "1/1:0", "1/1:1", ":2"],
      missing: [":2", "1:1", "1/1:1"],
    });
    expect(plan([a, b], before)).toMatchObject({
      changed: [":1"],
      removed: ["1:0", "1:1", "1/1:0", "1/1:1", ":2"],
    });
  });
});
