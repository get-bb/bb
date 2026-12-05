import { RunId } from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";

import {
  activeThreadAnchorTimestampMs,
  generateSpreadPinOrderKeys,
  pinOrderKeyBetween,
  planPinnedReorder,
  resolveSettledThreadTimestamp,
  sortActiveThreadsByOrderKey,
  sortSettledThreads,
  sortThreads,
  type SettledThreadTimestampInput,
  type ThreadSortInput,
} from "./threadSort.ts";

describe("activeThreadAnchorTimestampMs", () => {
  it("uses the later unsettle time when an old thread re-enters the active list", () => {
    expect(
      activeThreadAnchorTimestampMs({
        createdAt: "2026-01-01T00:00:00.000Z",
        unsettledAt: "2026-08-01T00:00:00.000Z",
      }),
    ).toBe(Date.parse("2026-08-01T00:00:00.000Z"));
  });
});

type TestThread = { readonly id: string } & ThreadSortInput;

function makeThread(overrides: Partial<TestThread> = {}): TestThread {
  return {
    id: "thread-1",
    createdAt: "2026-03-09T10:00:00.000Z",
    updatedAt: "2026-03-09T10:00:00.000Z",
    messages: [],
    latestUserMessageAt: null,
    ...overrides,
  };
}

describe("resolveSettledThreadTimestamp", () => {
  it("prefers the persisted settlement stamp over later activity", () => {
    expect(
      resolveSettledThreadTimestamp({
        settledAt: "2026-03-09T10:00:00.000Z",
        latestUserMessageAt: "2026-03-09T11:00:00.000Z",
        latestRun: null,
        updatedAt: "2026-03-09T12:00:00.000Z",
      }),
    ).toBe("2026-03-09T10:00:00.000Z");
  });

  it("falls back to the latest activity when the stamp is missing or malformed", () => {
    expect(
      resolveSettledThreadTimestamp({
        settledAt: "invalid",
        latestUserMessageAt: "2026-03-09T11:00:00.000Z",
        latestRun: null,
        updatedAt: "2026-03-09T12:00:00.000Z",
      }),
    ).toBe("2026-03-09T11:00:00.000Z");
    expect(
      resolveSettledThreadTimestamp({
        settledAt: null,
        latestUserMessageAt: null,
        latestRun: null,
        updatedAt: "2026-03-09T12:00:00.000Z",
      }),
    ).toBe("2026-03-09T12:00:00.000Z");
  });
});

describe("sortSettledThreads", () => {
  const settled = (input: {
    id: string;
    settledAt?: string | null;
    latestUserMessageAt?: string | null;
    latestRun?: SettledThreadTimestampInput["latestRun"];
    updatedAt?: string;
  }) => ({
    id: input.id,
    settledAt: input.settledAt ?? null,
    latestUserMessageAt: input.latestUserMessageAt ?? null,
    latestRun: input.latestRun ?? null,
    updatedAt: input.updatedAt ?? "2026-03-09T09:00:00.000Z",
  });

  it("orders by settle time, most recently settled first", () => {
    const sorted = sortSettledThreads([
      settled({
        id: "settled-first",
        settledAt: "2026-03-09T10:00:00.000Z",
        latestUserMessageAt: "2026-03-09T09:59:00.000Z",
      }),
      settled({
        id: "settled-last",
        settledAt: "2026-03-09T12:00:00.000Z",
        latestUserMessageAt: "2026-03-09T08:00:00.000Z",
      }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "settled-last",
      "settled-first",
    ]);
  });

  it("falls back to last activity for auto-settled threads without a settledAt stamp", () => {
    const sorted = sortSettledThreads([
      settled({
        id: "auto-old",
        latestUserMessageAt: "2026-03-09T08:00:00.000Z",
      }),
      settled({ id: "explicit", settledAt: "2026-03-09T10:00:00.000Z" }),
      settled({
        id: "auto-recent",
        latestUserMessageAt: "2026-03-09T11:00:00.000Z",
      }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "auto-recent",
      "explicit",
      "auto-old",
    ]);
  });

  it("counts a turn completion as activity for auto-settled threads", () => {
    const sorted = sortSettledThreads([
      settled({
        id: "message-only",
        latestUserMessageAt: "2026-03-09T10:04:00.000Z",
      }),
      settled({
        id: "completed-later",
        latestUserMessageAt: "2026-03-09T10:00:00.000Z",
        latestRun: {
          runId: RunId.make("run-1"),
          status: "completed",
          assistantMessageId: null,
          requestedAt: "2026-03-09T10:00:00.000Z",
          startedAt: "2026-03-09T10:00:00.000Z",
          completedAt: "2026-03-09T10:30:00.000Z",
        },
      }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "completed-later",
      "message-only",
    ]);
  });

  it("breaks timestamp ties by id so the order is stable", () => {
    const sorted = sortSettledThreads([
      settled({ id: "b", settledAt: "2026-03-09T10:00:00.000Z" }),
      settled({ id: "a", settledAt: "2026-03-09T10:00:00.000Z" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual(["a", "b"]);
  });

  it("matches the per-comparison order on a shuffled list with ties", () => {
    const stamps = [
      { settledAt: "2026-03-09T10:00:00.000Z" },
      { settledAt: "invalid", latestUserMessageAt: "2026-03-09T10:00:00.000Z" },
      { latestUserMessageAt: "2026-03-09T11:00:00.000Z" },
      { updatedAt: "2026-03-09T09:00:00.000Z" },
      { updatedAt: "invalid" },
    ];
    const threads = Array.from({ length: 30 }, (_, index) => {
      const row = (index * 7) % 30;
      return {
        ...settled({ id: `thread-${row % 3}`, ...stamps[row % 5] }),
        row,
      };
    });
    const timestampMs = (thread: SettledThreadTimestampInput) => {
      const timestamp = resolveSettledThreadTimestamp(thread);
      return timestamp === null ? 0 : Date.parse(timestamp);
    };
    const expected = threads.toSorted(
      (left, right) =>
        timestampMs(right) - timestampMs(left) ||
        left.id.localeCompare(right.id),
    );

    expect(sortSettledThreads(threads).map((thread) => thread.row)).toEqual(
      expected.map((thread) => thread.row),
    );
  });
});

describe("sortThreads", () => {
  it.each(["created_at", "updated_at"] as const)(
    "preserves references, input order and descending id ties for %s",
    (sortOrder) => {
      const threads = Object.freeze([
        makeThread({ id: "a" }),
        makeThread({ id: "z" }),
        makeThread({
          id: "invalid-a",
          createdAt: "invalid",
          updatedAt: "invalid",
        }),
        makeThread({
          id: "invalid-z",
          createdAt: "invalid",
          updatedAt: "invalid",
        }),
      ]);
      const sorted = sortThreads(threads, sortOrder);
      expect(sorted).toEqual([threads[1], threads[0], threads[3], threads[2]]);
      expect(sorted[0]).toBe(threads[1]);
      expect(threads[0]?.id).toBe("a");
    },
  );

  it("falls back to updatedAt and createdAt when latestUserMessageAt is invalid and there are no messages", () => {
    const sorted = sortThreads(
      [
        makeThread({
          id: "thread-1",
          latestUserMessageAt: "not-a-date",
          createdAt: "2026-03-09T10:00:00.000Z",
          updatedAt: "2026-03-09T10:05:00.000Z",
        }),
        makeThread({
          id: "thread-2",
          latestUserMessageAt: "still-not-a-date",
          createdAt: "invalid-created-at",
          updatedAt: "invalid-updated-at",
        }),
        makeThread({
          id: "thread-3",
          latestUserMessageAt: "invalid-latest-user-message-at",
          createdAt: "2026-03-09T10:06:00.000Z",
          updatedAt: "invalid-updated-at",
        }),
      ],
      "updated_at",
    );

    expect(sorted.map((thread) => thread.id)).toEqual([
      "thread-3",
      "thread-1",
      "thread-2",
    ]);
  });

  it("falls back to the latest valid user message when latestUserMessageAt is invalid", () => {
    const sorted = sortThreads(
      [
        makeThread({
          id: "thread-1",
          latestUserMessageAt: "invalid-latest-user-message-at",
          updatedAt: "2026-03-09T10:00:00.000Z",
          messages: [
            { role: "user", createdAt: "2026-03-09T10:05:00.000Z" },
            { role: "assistant", createdAt: "2026-03-09T10:30:00.000Z" },
            { role: "user", createdAt: "2026-03-09T10:20:00.000Z" },
          ],
        }),
        makeThread({
          id: "thread-2",
          createdAt: "2026-03-09T10:15:00.000Z",
          updatedAt: "2026-03-09T10:15:00.000Z",
        }),
      ],
      "updated_at",
    );

    expect(sorted.map((thread) => thread.id)).toEqual(["thread-1", "thread-2"]);
  });
});

describe("planPinnedReorder with hidden rows", () => {
  it("keeps hidden slots available when inserting between visible neighbors", () => {
    const midpoint = pinOrderKeyBetween("f", "t")!;
    const keysById = new Map([
      ["a", "f"],
      ["b", "t"],
      ["moved", "z"],
      ["snoozed", midpoint],
    ]);
    const assignments = planPinnedReorder({
      orderedIds: ["a", "moved", "b"],
      keysById,
      movedId: "moved",
    });
    expect(assignments).toHaveLength(1);
    const key = assignments[0]!.orderKey;
    expect(key > "f" && key < "t").toBe(true);
    expect(key).not.toBe(midpoint);
    expect(assignments[0]!.id).toBe("moved");
  });

  it("materializes keyless rows without overwriting hidden slots", () => {
    const reserved = generateSpreadPinOrderKeys(6);
    const keysById = new Map<string, string | null>([
      ["a", null],
      ["b", null],
      ["c", null],
      ...reserved.map((key, i) => [`hidden-${i}`, key] as const),
    ]);
    const assignments = planPinnedReorder({
      orderedIds: ["c", "a", "b"],
      keysById,
      movedId: "c",
    });
    expect(assignments.map(({ id }) => id)).toEqual(["c", "a", "b"]);
    const keys = assignments.map(({ orderKey }) => orderKey);
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(3);
    expect(keys.every((key) => !reserved.includes(key))).toBe(true);
  });
});

describe("generateSpreadPinOrderKeys", () => {
  it.each([0, 1, 650, 675, 676, 1_001, 2_000])(
    "leaves unique, insertable keys for %i threads",
    (count) => {
      const keys = generateSpreadPinOrderKeys(count);
      expect(keys).toHaveLength(count);
      expect(new Set(keys).size).toBe(count);
      expect([...keys].sort()).toEqual(keys);
      for (let index = 0; index < keys.length; index += 1) {
        const before = keys[index - 1] ?? null;
        const after = keys[index]!;
        expect(after).toMatch(/^[a-z]*[b-z]$/);
        const between = pinOrderKeyBetween(before, after);
        expect(between).not.toBeNull();
        expect(between! < after).toBe(true);
        if (before !== null) expect(between! > before).toBe(true);
      }
    },
  );
});

describe("sortActiveThreadsByOrderKey", () => {
  it("keeps new and reopened threads ahead of the saved order", () => {
    const sorted = sortActiveThreadsByOrderKey([
      {
        id: "arranged-first",
        createdAt: "2026-03-09T09:00:00.000Z",
        activeOrderKey: "f",
      },
      {
        id: "new",
        createdAt: "2026-03-09T11:00:00.000Z",
        activeOrderKey: null,
      },
      {
        id: "arranged-last",
        createdAt: "2026-03-09T12:00:00.000Z",
        unsettledAt: "2026-03-09T13:00:00.000Z",
        activeOrderKey: "t",
      },
      {
        id: "reopened",
        createdAt: "2026-03-01T09:00:00.000Z",
        unsettledAt: "2026-03-09T12:00:00.000Z",
      },
    ]);
    expect(sorted.map((thread) => thread.id)).toEqual([
      "reopened",
      "new",
      "arranged-first",
      "arranged-last",
    ]);
  });

  it("applies every move across a mixed keyless and keyed section", () => {
    const threads = Array.from({ length: 6 }, (_, index) => ({
      id: String(index),
      createdAt: `2026-03-09T0${6 - index}:00:00.000Z`,
      activeOrderKey: index < 3 ? null : ["f", "m", "t"][index - 3]!,
    }));
    const ids = threads.map((thread) => thread.id);
    const keysById = new Map(
      threads.map((thread) => [thread.id, thread.activeOrderKey]),
    );
    for (const movedId of ids) {
      for (let targetIndex = 0; targetIndex < ids.length; targetIndex += 1) {
        const desired = ids.filter((id) => id !== movedId);
        desired.splice(targetIndex, 0, movedId);
        const assignments = planPinnedReorder({
          orderedIds: desired,
          keysById,
          movedId,
        });
        const nextKeys = new Map(
          assignments.map((assignment) => [assignment.id, assignment.orderKey]),
        );
        const updated = threads.map((thread) => ({
          ...thread,
          activeOrderKey: nextKeys.get(thread.id) ?? thread.activeOrderKey,
        }));
        expect(
          sortActiveThreadsByOrderKey(updated).map((thread) => thread.id),
        ).toEqual(desired);
      }
    }
  });

  it("materializes a large active list without changing the requested order", () => {
    const threads = Array.from({ length: 1_200 }, (_, index) => ({
      id: String(index),
      createdAt: "2026-03-09T10:00:00.000Z",
      activeOrderKey: null as string | null,
    }));
    const orderedIds = threads.map((thread) => thread.id).toReversed();
    const assignments = planPinnedReorder({
      orderedIds,
      movedId: orderedIds[0]!,
      keysById: new Map(
        threads.map((thread) => [thread.id, thread.activeOrderKey]),
      ),
    });
    const keys = new Map(
      assignments.map((assignment) => [assignment.id, assignment.orderKey]),
    );
    const updated = threads.map((thread) => ({
      ...thread,
      activeOrderKey: keys.get(thread.id),
    }));
    expect(
      sortActiveThreadsByOrderKey(updated).map((thread) => thread.id),
    ).toEqual(orderedIds);
  });
});
