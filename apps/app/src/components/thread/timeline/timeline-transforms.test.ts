import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  PluginTimelineTransformEntry,
  PluginTimelineTransformRow,
  PluginTimelineTransformRegistration,
} from "@get-bb/plugin-sdk";
import type { ThreadTimelineViewRow } from "@bb/thread-view";
import type { PluginTimelineTransformSlot } from "@/lib/plugin-slots";
import {
  commandRow,
  conversationRow,
  toolRow,
} from "@/test/fixtures/thread-timeline-rows";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { applyTimelineTransforms } from "./timeline-transforms";

const CONTEXT = {
  thread: { id: "thr_1", providerId: "codex" },
  scope: "top-level",
  running: false,
} as const;

function slot(
  registration: PluginTimelineTransformRegistration,
  pluginId = "fold-plugin",
  generation = 1,
): PluginTimelineTransformSlot {
  return { ...registration, pluginId, generation };
}

afterEach(() => {
  resetAllCrashedPluginSlotsForTest();
  vi.restoreAllMocks();
});

const foldWork = slot({
  id: "fold-work",
  transform({ rows }) {
    const out: PluginTimelineTransformEntry[] = [];
    let run: PluginTimelineTransformRow[] = [];
    const flush = () => {
      if (run.length > 1) {
        out.push({
          kind: "group",
          id: run[0]!.id,
          label: `Called ${run.length} tools`,
          rows: run,
        });
      } else {
        out.push(...run);
      }
      run = [];
    };
    for (const row of rows) {
      if (row.kind === "work") {
        run.push(row);
        continue;
      }
      flush();
      out.push(row);
    }
    flush();
    return out;
  },
});

const FOLD_WORK = [foldWork];

function rows(): ThreadTimelineViewRow[] {
  return [
    conversationRow({ id: "u1", role: "user", text: "fix it" }),
    commandRow({ id: "c1", command: "ls" }),
    toolRow({ id: "t1" }),
    commandRow({ id: "c2", command: "pnpm test", status: "pending" }),
    conversationRow({ id: "a1", text: "done" }),
  ];
}

describe("applyTimelineTransforms", () => {
  it("folds a run into a group row that keeps bb's own row objects", () => {
    const input = rows();
    const result = applyTimelineTransforms(input, FOLD_WORK, CONTEXT);

    expect(result.map((row) => row.kind)).toEqual([
      "conversation",
      "group",
      "conversation",
    ]);
    const group = result[1]!;
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.label).toBe("Called 3 tools");
    expect(group.owner).toBe("fold-plugin");
    expect(group.id).toBe("fold-plugin/fold-work:c1");
    expect(group.status).toBe("pending");
    expect(group.children).toEqual([input[1], input[2], input[3]]);
    expect(group.children[0]).toBe(input[1]);
    expect(result[0]).toBe(input[0]);
  });

  it("returns the same array for the same input, and the same group when only an unrelated row changes", () => {
    const input = rows();
    const first = applyTimelineTransforms(input, FOLD_WORK, CONTEXT);
    expect(applyTimelineTransforms(input, FOLD_WORK, CONTEXT)).toBe(first);

    const streamed = [
      ...input.slice(0, 4),
      conversationRow({ id: "a1", text: "done, and" }),
    ];
    const second = applyTimelineTransforms(streamed, FOLD_WORK, CONTEXT);
    expect(second).not.toBe(first);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe(streamed[4]);
  });

  it("builds a new group when a folded row changes", () => {
    const input = rows();
    const first = applyTimelineTransforms(input, FOLD_WORK, CONTEXT);
    const finished = [
      ...input.slice(0, 3),
      commandRow({ id: "c2", command: "pnpm test", status: "completed" }),
      input[4]!,
    ];
    const second = applyTimelineTransforms(finished, FOLD_WORK, CONTEXT);
    expect(second[1]).not.toBe(first[1]);
    const group = second[1];
    expect(group?.kind === "group" ? group.status : null).toBe("completed");
  });

  it("hands every run the same frozen descriptor for an unchanged row", () => {
    const input = rows();
    const seen: PluginTimelineTransformRow[][] = [];
    const spy = slot({
      id: "spy",
      transform({ rows: descriptors }) {
        seen.push([...descriptors]);
        return undefined;
      },
    });
    applyTimelineTransforms(input, [spy], CONTEXT);
    applyTimelineTransforms([...input], [spy], CONTEXT);
    expect(seen[1]![1]).toBe(seen[0]![1]);
    expect(Object.isFrozen(seen[0]![1])).toBe(true);
    expect(seen[0]![1]?.turnId).toBe(input[1]?.turnId);
    expect(seen[0]!.map((row) => [row.kind, row.workKind])).toEqual([
      ["user-message", null],
      ["work", "command"],
      ["work", "tool"],
      ["work", "command"],
      ["assistant-message", null],
    ]);
  });

  it("hides rows a transform leaves out", () => {
    const input = rows();
    const hideWork = slot({
      id: "hide-work",
      transform: ({ rows: descriptors }) =>
        descriptors.filter((row) => row.kind !== "work"),
    });
    expect(applyTimelineTransforms(input, [hideWork], CONTEXT)).toEqual([
      input[0],
      input[4],
    ]);
  });

  it("chains transforms, the later one seeing the earlier one's groups", () => {
    const input = rows();
    const kinds: string[][] = [];
    const observe = slot(
      {
        id: "observe",
        transform({ rows: descriptors }) {
          kinds.push(descriptors.map((row) => row.kind));
          return undefined;
        },
      },
      "z-plugin",
    );
    applyTimelineTransforms(input, [foldWork, observe], CONTEXT);
    expect(kinds).toEqual([["user-message", "group", "assistant-message"]]);
  });

  it.each<[string, PluginTimelineTransformRegistration["transform"], string]>([
    [
      "throws",
      () => {
        throw new Error("boom");
      },
      "boom",
    ],
    [
      "returns a row it was not given",
      ({ rows: descriptors }) => [...descriptors, { ...descriptors[0]! }],
      "returned a row it was not given",
    ],
    [
      "returns a row twice",
      ({ rows: descriptors }) => [...descriptors, descriptors[0]!],
      "twice",
    ],
    [
      "folds a message",
      ({ rows: descriptors }) => [
        { kind: "group", id: "all", label: "All", rows: descriptors },
      ],
      "put a message in group",
    ],
    [
      "returns an empty group",
      ({ rows: descriptors }) => [
        ...descriptors,
        { kind: "group", id: "empty", label: "Empty", rows: [] },
      ],
      "with no rows",
    ],
  ])(
    "draws the list without a transform that %s, and keeps it off until the plugin reloads",
    (_, fn, reason) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const transform = vi.fn(fn);
      const broken = slot({ id: "broken", transform }, "broken-plugin");
      const slots = [broken, foldWork];
      const result = applyTimelineTransforms(rows(), slots, CONTEXT);
      expect(result.map((row) => row.kind)).toEqual([
        "conversation",
        "group",
        "conversation",
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("broken-plugin");
      expect(String(warn.mock.calls[0]?.[0])).toContain(reason);

      applyTimelineTransforms(rows(), slots, CONTEXT);
      expect(transform).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);

      const reloaded = slot({ id: "broken", transform }, "broken-plugin", 2);
      applyTimelineTransforms(rows(), [reloaded, foldWork], CONTEXT);
      expect(transform).toHaveBeenCalledTimes(2);
    },
  );

  it("does not call transforms when none are registered", () => {
    const input = rows();
    expect(applyTimelineTransforms(input, [], CONTEXT)).toBe(input);
  });

  it("reruns when the context changes for the same rows", () => {
    const input = rows();
    const transform = vi.fn(() => undefined);
    const spy = slot({ id: "spy", transform });
    applyTimelineTransforms(input, [spy], CONTEXT);
    applyTimelineTransforms(input, [spy], { ...CONTEXT, running: true });
    expect(transform).toHaveBeenCalledTimes(2);
  });
});
