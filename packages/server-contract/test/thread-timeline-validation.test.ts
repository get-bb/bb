import { describe, expect, it } from "vitest";
import {
  timelineRowSchema,
  timelineWorkRowSchema,
} from "../src/thread-timeline.js";

const base = {
  id: "row_1",
  threadId: "thr_test",
  turnId: "turn_test",
  sourceSeqStart: 10,
  sourceSeqEnd: 13,
  startedAt: 100,
  createdAt: 101,
};

function observePropertyReads<Row extends object>(row: Row) {
  const reads = new Set<string | symbol>();
  const input = new Proxy(row, {
    get(target, key, receiver) {
      reads.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  return { input, reads };
}

describe("timeline row validation", () => {
  it("does not read work and system fields when validating a turn", () => {
    const turn = {
      ...base,
      kind: "turn",
      status: "completed",
      summaryCount: 0,
      completedAt: 110,
      children: null,
    };
    const { input, reads } = observePropertyReads(turn);

    expect(timelineRowSchema.parse(input)).toEqual(turn);
    expect(
      [...reads].filter((key) => key === "workKind" || key === "systemKind"),
    ).toEqual([]);
  });

  it("does not read command fields when validating a web search", () => {
    const search = {
      ...base,
      kind: "work",
      workKind: "web-search",
      status: "completed",
      callId: "call_test",
      queries: ["schema validation"],
      completedAt: 111,
    };
    const { input, reads } = observePropertyReads(search);

    expect(timelineWorkRowSchema.parse(input)).toEqual(search);
    expect(reads.has("command")).toBe(false);
  });
});
