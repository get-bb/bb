import { describe, expect, it } from "vitest";
import { recordStatementExecutions } from "../../helpers/statement-executions.js";
import { THREAD_CONTEXT_CLEAR_OPERATION } from "@bb/domain";
import {
  advanceThreadPruning,
  deleteThreadEventSuffixInTransaction,
  getLatestCompletedThreadContextClearSequence,
  getLatestThreadSequence,
} from "@bb/db";
import {
  clearTimelineOrderingContextCache,
  getTimelineGroupingContext,
} from "../../../src/services/threads/timeline-context-order.js";
import {
  appendRows,
  createRandom,
  pick,
  randomInteger,
  withTestThread,
  type Random,
  type RowSpec,
  type TestThread,
} from "../../helpers/timeline-cache-fixture.js";

const SEEDS = 20;

function expectCachedEqualsCold(
  testThread: TestThread,
  maxSeq: number,
  sequenceStart = 0,
): ReturnType<typeof getTimelineGroupingContext> {
  const args = { maxSeq, sequenceStart, threadId: testThread.thread.id };
  const cached = getTimelineGroupingContext(testThread.db, args);
  clearTimelineOrderingContextCache(testThread.coldDb);
  expect(cached, JSON.stringify(args)).toEqual(
    getTimelineGroupingContext(testThread.coldDb, args),
  );
  return cached;
}

function captureStatementSql(db: TestThread["db"], run: () => void): string[] {
  return recordStatementExecutions(db.$client, run).map(({ sql }) => sql);
}

function turnStarted(turnId: string): RowSpec {
  return { turnId, type: "turn/started" };
}

function turnCompleted(turnId: string): RowSpec {
  return { data: { status: "completed" }, turnId, type: "turn/completed" };
}

function userRequest(requestId: string): RowSpec {
  return {
    data: {
      initiator: "user",
      input: [{ text: "hello", type: "text" }],
      requestId,
      target: { kind: "new-turn" },
    },
    type: "client/turn/requested",
  };
}

function accepted(requestId: string, turnId: string): RowSpec {
  return {
    data: { clientRequestId: requestId },
    turnId,
    type: "turn/input/accepted",
  };
}

function rootToolCall(
  itemId: string,
  turnId: string,
  type: "item/started" | "item/completed",
): RowSpec {
  return { itemId, itemKind: "toolCall", turnId, type };
}

function child(parentToolCallId: string, index: number): RowSpec {
  return {
    itemId: `child-${parentToolCallId}-${index}`,
    itemKind: "agentMessage",
    parentToolCallId,
    turnId: `nested-${parentToolCallId}`,
    type: "item/started",
  };
}

function delta(turnId: string, text: string): RowSpec {
  return {
    data: { delta: text, itemId: "message-1" },
    itemId: "message-1",
    turnId,
    type: "item/agentMessage/delta",
  };
}

function reasoningDelta(turnId: string): RowSpec {
  return {
    data: { contentIndex: 0, delta: "thinking", itemId: "reasoning-1" },
    itemId: "reasoning-1",
    turnId,
    type: "item/reasoning/textDelta",
  };
}

describe("timeline grouping context cache", () => {
  it("associates accepted requests with their turns", () => {
    withTestThread((testThread) => {
      const maxSeq = appendRows(testThread, [
        turnStarted("turn-1"),
        userRequest("request-2"),
        accepted("request-2", "turn-2"),
      ]);
      const context = expectCachedEqualsCold(testThread, maxSeq);
      expect([...context.acceptedTurnIds]).toEqual([["request-2", "turn-2"]]);
    });
  });

  it("reuses the context across appended deltas and root tool-call rows without re-reading it", () => {
    withTestThread((testThread) => {
      appendRows(testThread, [
        turnStarted("turn-1"),
        userRequest("request-1"),
        accepted("request-1", "turn-1"),
        rootToolCall("call-1", "turn-1", "item/started"),
        child("call-1", 1),
        userRequest("request-2"),
      ]);
      const warm = expectCachedEqualsCold(
        testThread,
        appendRows(testThread, [child("call-1", 2)]),
      );

      const maxSeq = appendRows(testThread, [
        delta("turn-1", "Hello"),
        delta("turn-1", " world"),
        reasoningDelta("turn-1"),
        rootToolCall("call-2", "turn-1", "item/started"),
        rootToolCall("call-2", "turn-1", "item/completed"),
      ]);
      const statements = captureStatementSql(testThread.db, () => {
        expect(expectCachedEqualsCold(testThread, maxSeq)).toBe(warm);
      });
      expect(statements).toEqual([
        "PRAGMA data_version",
        expect.stringContaining("LIMIT 1"),
      ]);
    });
  });

  it.each([
    {
      name: "a request is accepted",
      seed: [turnStarted("turn-1"), userRequest("request-1")],
      appended: [accepted("request-1", "turn-1")],
    },
    {
      name: "a root turn starts",
      seed: [turnStarted("turn-1"), turnCompleted("turn-1")],
      appended: [turnStarted("turn-2")],
    },
    {
      name: "a root turn completes",
      seed: [turnStarted("turn-1")],
      appended: [turnCompleted("turn-1")],
    },
  ])("recomputes when $name", (testCase) => {
    withTestThread((testThread) => {
      const warm = expectCachedEqualsCold(
        testThread,
        appendRows(testThread, testCase.seed),
      );
      const maxSeq = appendRows(testThread, [
        delta("turn-1", "before"),
        ...testCase.appended,
        delta("turn-1", "after"),
      ]);
      expect(expectCachedEqualsCold(testThread, maxSeq)).not.toEqual(warm);
    });
  });

  it("reuses the context when a delegating item id is reused in a later turn", () => {
    withTestThread((testThread) => {
      const warm = expectCachedEqualsCold(
        testThread,
        appendRows(testThread, [
          turnStarted("turn-1"),
          rootToolCall("call-1", "turn-1", "item/started"),
          userRequest("request-1"),
          child("call-1", 1),
          turnCompleted("turn-1"),
          turnStarted("turn-2"),
        ]),
      );

      const reusedMaxSeq = appendRows(testThread, [
        rootToolCall("call-1", "turn-2", "item/started"),
        rootToolCall("call-1", "turn-2", "item/completed"),
      ]);
      expect(expectCachedEqualsCold(testThread, reusedMaxSeq)).toBe(warm);
      expectCachedEqualsCold(
        testThread,
        appendRows(testThread, [userRequest("request-2")]),
      );
    });
  });

  it.each([
    {
      name: "a suffix rewrite on the same connection",
      remove: (testThread: TestThread, sequence: number) => {
        testThread.db.transaction((tx) => {
          deleteThreadEventSuffixInTransaction(tx, {
            cutoffSequence: sequence,
            oldMaxSequence: sequence,
            threadId: testThread.thread.id,
          });
        });
      },
    },
    {
      name: "another connection deletes a context row",
      remove: (testThread: TestThread, sequence: number) => {
        testThread.coldDb.$client
          .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
          .run(testThread.thread.id, sequence);
      },
    },
  ])(
    "recomputes after $name leaves only appendable rows in the probed range",
    ({ remove }) => {
      withTestThread((testThread) => {
        const warmMaxSeq = appendRows(testThread, [
          turnStarted("turn-1"),
          rootToolCall("call-1", "turn-1", "item/started"),
          turnCompleted("turn-1"),
          userRequest("request-1"),
          child("call-1", 1),
        ]);
        expect(
          expectCachedEqualsCold(testThread, warmMaxSeq).clientRequests.size,
        ).toBe(1);

        remove(testThread, warmMaxSeq - 1);
        const maxSeq = appendRows(testThread, [
          delta("turn-1", "replacement"),
          delta("turn-1", " text"),
        ]);
        expect(
          expectCachedEqualsCold(testThread, maxSeq).clientRequests.size,
        ).toBe(0);
      });
    },
  );

  it("serves an older snapshot below a cached entry only when no context rows lie between them", () => {
    withTestThread((testThread) => {
      const olderMaxSeq = appendRows(testThread, [
        turnStarted("turn-1"),
        userRequest("request-1"),
        delta("turn-1", "a"),
      ]);
      const latest = expectCachedEqualsCold(
        testThread,
        appendRows(testThread, [delta("turn-1", "b"), delta("turn-1", "c")]),
      );
      expect(expectCachedEqualsCold(testThread, olderMaxSeq)).toBe(latest);

      expect(latest.acceptedTurnIds.size).toBe(0);
      const acceptedMaxSeq = appendRows(testThread, [
        accepted("request-1", "turn-1"),
      ]);
      expect(
        expectCachedEqualsCold(testThread, acceptedMaxSeq).acceptedTurnIds.size,
      ).toBe(1);
      expect(
        expectCachedEqualsCold(testThread, olderMaxSeq).acceptedTurnIds.size,
      ).toBe(0);
    });
  });

  it("retains cached ordering rows across non-ordering event pruning", () => {
    withTestThread((testThread) => {
      const warmMaxSeq = appendRows(testThread, [
        turnStarted("turn-1"),
        userRequest("request-1"),
        accepted("request-1", "turn-1"),
        delta("turn-1", "chunk-1"),
        delta("turn-1", "chunk-2"),
      ]);
      const warm = expectCachedEqualsCold(testThread, warmMaxSeq);

      const resolvedMaxSeq = appendRows(testThread, [
        {
          data: {
            item: {
              id: "message-1",
              text: "chunk-1chunk-2",
              type: "agentMessage",
            },
          },
          itemId: "message-1",
          itemKind: "agentMessage",
          turnId: "turn-1",
          type: "item/completed",
        },
        delta("turn-1", "tail"),
      ]);

      let removed = 0;
      for (let pass = 0; pass < 10; pass += 1) {
        const result = advanceThreadPruning(testThread.db, {
          threadId: testThread.thread.id,
        });
        removed += result.removed;
        if (result.action === "cycle-complete") break;
      }
      expect(removed).toBeGreaterThan(0);

      const nearStatements = captureStatementSql(testThread.db, () => {
        expect(expectCachedEqualsCold(testThread, warmMaxSeq)).toBe(warm);
        expect(expectCachedEqualsCold(testThread, resolvedMaxSeq)).toBe(warm);
      });
      expect(
        nearStatements.filter((source) =>
          source.includes("'$.clientRequestId'"),
        ),
      ).toEqual([]);

      const orderingQueryParams: unknown[][] = [];
      const raw = testThread.db.$client;
      const originalPrepare = raw.prepare.bind(raw);
      Object.defineProperty(raw, "prepare", {
        configurable: true,
        writable: true,
        value: (source: string) => {
          const stmt = originalPrepare(source);
          if (!source.includes("'$.clientRequestId'")) return stmt;
          const originalAll = stmt.all.bind(stmt);
          Object.defineProperty(stmt, "all", {
            configurable: true,
            value: (...params: unknown[]) => {
              orderingQueryParams.push(params);
              return originalAll(...params);
            },
          });
          return stmt;
        },
      });
      try {
        const nextOrderingMaxSeq = appendRows(testThread, [
          turnStarted("turn-2"),
          userRequest("request-2"),
          accepted("request-2", "turn-2"),
        ]);
        expectCachedEqualsCold(testThread, nextOrderingMaxSeq);
      } finally {
        Object.defineProperty(raw, "prepare", {
          configurable: true,
          writable: true,
          value: originalPrepare,
        });
      }
      expect(orderingQueryParams.length).toBe(1);
      expect(orderingQueryParams[0]?.[1]).toBe(warmMaxSeq + 1);
    });
  });

  it("matches a cold computation over randomized appends, rewrites and prunes", () => {
    let comparisons = 0;
    let changedContexts = 0;
    let prunedRows = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const random = createRandom(seed);
      withTestThread((testThread) => {
        let previousContext = "";
        for (let step = 0; step < 40; step += 1) {
          prunedRows += applyRandomStep(testThread, random, step);
          const latest = getLatestThreadSequence(testThread.db, {
            threadId: testThread.thread.id,
          });
          const probes = [latest, latest - randomInteger(random, 1, 6), latest];
          for (const maxSeq of probes) {
            if (maxSeq < 0) continue;
            const sequenceStart =
              random() < 0.8
                ? (getLatestCompletedThreadContextClearSequence(testThread.db, {
                    atOrBeforeSequence: maxSeq,
                    threadId: testThread.thread.id,
                  }) ?? 0)
                : randomInteger(random, 0, Math.max(0, maxSeq));
            const cached = expectCachedEqualsCold(
              testThread,
              maxSeq,
              sequenceStart,
            );
            comparisons += 1;
            const serialized = JSON.stringify([
              cached.turnBlocks,
              [...cached.acceptedTurnIds],
            ]);
            if (serialized !== previousContext) {
              changedContexts += 1;
              previousContext = serialized;
            }
          }
        }
      });
    }
    expect(comparisons).toBeGreaterThan(SEEDS * 100);
    expect(changedContexts).toBeGreaterThan(SEEDS * 10);
    expect(prunedRows).toBeGreaterThan(0);
  }, 60_000);
});

const RANDOM_TURN_IDS = ["turn-a", "turn-b", "turn-c"] as const;
const RANDOM_CALL_IDS = ["call-a", "call-b"] as const;
const RANDOM_REQUEST_IDS = ["request-a", "request-b", "request-c"] as const;

function randomRow(random: Random): RowSpec {
  const turnId = pick(random, RANDOM_TURN_IDS);
  const choice = random();
  if (choice < 0.26) return delta(turnId, pick(random, ["x", "y\n"]));
  if (choice < 0.3) return { data: {}, turnId, type: "turn/diff/updated" };
  if (choice < 0.36) return reasoningDelta(turnId);
  if (choice < 0.46) {
    return rootToolCall(
      pick(random, RANDOM_CALL_IDS),
      turnId,
      pick(random, ["item/started", "item/completed"]),
    );
  }
  if (choice < 0.56) {
    return child(pick(random, RANDOM_CALL_IDS), randomInteger(random, 1, 99));
  }
  if (choice < 0.66) {
    const request = userRequest(pick(random, RANDOM_REQUEST_IDS));
    return random() < 0.8
      ? request
      : { ...request, data: { ...request.data, initiator: "agent" } };
  }
  if (choice < 0.74) {
    return accepted(pick(random, RANDOM_REQUEST_IDS), turnId);
  }
  if (choice < 0.82) return turnStarted(turnId);
  if (choice < 0.9) return turnCompleted(turnId);
  if (choice < 0.95) {
    return {
      data: { status: "completed" },
      parentToolCallId: pick(random, RANDOM_CALL_IDS),
      turnId: "nested-turn",
      type: "turn/started",
    };
  }
  return {
    data: {
      initiator: "user",
      operation: THREAD_CONTEXT_CLEAR_OPERATION,
      status: pick(random, ["completed", "running"]),
    },
    type: "system/operation",
  };
}

function applyRandomStep(
  testThread: TestThread,
  random: Random,
  step: number,
): number {
  const threadId = testThread.thread.id;
  const latest = getLatestThreadSequence(testThread.db, { threadId });
  const choice = random();
  if (step > 3 && choice < 0.08) {
    const cutoffSequence = randomInteger(
      random,
      Math.max(1, latest - 4),
      latest,
    );
    testThread.db.transaction((tx) => {
      deleteThreadEventSuffixInTransaction(tx, {
        cutoffSequence,
        oldMaxSequence: latest,
        threadId,
      });
    });
    return 0;
  }
  if (step > 3 && choice < 0.14) {
    return advanceThreadPruning(testThread.db, { threadId }).removed;
  }
  appendRows(
    testThread,
    Array.from({ length: randomInteger(random, 1, 4) }, () =>
      randomRow(random),
    ),
  );
  return 0;
}
