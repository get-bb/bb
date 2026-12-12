import { describe, expect, it, vi } from "vitest";
import type {
  PluginTimelineTransformContext,
  PluginTimelineTransformEntry,
  PluginTimelineTransformGroup,
  PluginTimelineTransformRegistration,
  PluginTimelineTransformRow,
} from "@get-bb/plugin-sdk";
import type { TimelineRow } from "@bb/server-contract";
import {
  buildTimelineViewRows,
  buildTimelineWorkSummaryLabel,
  createTimelineView,
  type ThreadTimelineViewRow,
  type TimelineView,
} from "../src/timeline-view.js";
import type { TimelineTransform } from "../src/timeline-transforms.js";
import {
  assistantRow,
  commandRow,
  delegationRow,
  readIntent,
  searchIntent,
  toolRow,
  userRow,
} from "./timeline-row-fixtures.js";
import { FOLD_WORK_TRANSFORM } from "./timeline-view-rows.js";

function plugin(
  registration: PluginTimelineTransformRegistration,
  pluginId = "fold-plugin",
): TimelineTransform {
  return { ...registration, pluginId };
}

function view(
  transforms: readonly TimelineTransform[],
  onTransformError = vi.fn(),
): TimelineView {
  return createTimelineView({
    transforms,
    thread: { id: "thread-1", providerId: "codex" },
    activeTurnDisplay: "rows",
    onTransformError,
  });
}

function build(
  timelineView: TimelineView,
  rows: readonly TimelineRow[],
): ThreadTimelineViewRow[] {
  return buildTimelineViewRows(timelineView, rows, {
    scope: "top-level",
    running: false,
  });
}

function isMessage(entry: PluginTimelineTransformEntry): boolean {
  return entry.kind === "user-message" || entry.kind === "assistant-message";
}

const foldBetweenMessages = plugin({
  id: "fold-work",
  transform({ rows }) {
    const out: PluginTimelineTransformEntry[] = [];
    let run: PluginTimelineTransformEntry[] = [];
    const flush = () => {
      if (run.length > 1) {
        out.push({
          kind: "group",
          id: run[0]!.id,
          label: `Did ${run.length} things`,
          style: "bundle",
          rows: run,
        });
      } else {
        out.push(...run);
      }
      run = [];
    };
    for (const row of rows) {
      if (isMessage(row)) {
        flush();
        out.push(row);
      } else {
        run.push(row);
      }
    }
    flush();
    return out;
  },
});

function rows(): TimelineRow[] {
  return [
    userRow({ id: "u1", request: "accepted" }),
    commandRow({ id: "c1", command: "ls", sourceSeqStart: 2 }),
    toolRow({ id: "t1", sourceSeqStart: 3 }),
    commandRow({
      id: "c2",
      command: "pnpm test",
      status: "pending",
      sourceSeqStart: 4,
    }),
    assistantRow({ id: "a1", text: "done", sourceSeqStart: 5 }),
  ];
}

describe("timeline transforms", () => {
  it("folds a run into a fold row that keeps bb's own row objects", () => {
    const input = rows();
    const result = build(view([foldBetweenMessages]), input);

    expect(result.map((row) => row.kind)).toEqual([
      "conversation",
      "bundle-summary",
      "conversation",
    ]);
    const fold = result[1]!;
    if (fold.kind !== "bundle-summary") throw new Error("expected a fold");
    expect(fold.label).toBe("Did 3 things");
    expect(buildTimelineWorkSummaryLabel(fold)).toBe("Did 3 things");
    expect(fold.id).toBe("fold-plugin/fold-work:c1");
    expect(fold.status).toBe("pending");
    expect(fold.children).toEqual([input[1], input[2], input[3]]);
    expect(fold.children[0]).toBe(input[1]);
    expect(result[0]).toBe(input[0]);
  });

  it("keeps the same fold row when only an unrelated row changes, and builds a new one when a folded row changes", () => {
    const timelineView = view([foldBetweenMessages]);
    const input = rows();
    const first = build(timelineView, input);

    const streamed = [
      ...input.slice(0, 4),
      assistantRow({ id: "a1", text: "done, and", sourceSeqStart: 5 }),
    ];
    const second = build(timelineView, streamed);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe(streamed[4]);

    const finished = [
      ...input.slice(0, 3),
      commandRow({ id: "c2", command: "pnpm test", sourceSeqStart: 4 }),
      input[4]!,
    ];
    const third = build(timelineView, finished);
    expect(third[1]).not.toBe(first[1]);
    expect(third[1]?.kind === "bundle-summary" && third[1].status).toBe(
      "completed",
    );
  });

  it("hands every run the same frozen descriptor for an unchanged row", () => {
    const seen: PluginTimelineTransformEntry[][] = [];
    const spy = plugin({
      id: "spy",
      transform({ rows: entries }) {
        seen.push([...entries]);
        return undefined;
      },
    });
    const input = rows();
    build(view([spy]), input);
    build(view([spy]), [...input]);
    expect(seen[1]![1]).toBe(seen[0]![1]);
    expect(Object.isFrozen(seen[0]![1])).toBe(true);
    expect(
      seen[0]!.map((entry) =>
        entry.kind === "group" ? ["group"] : [entry.kind, entry.workKind],
      ),
    ).toEqual([
      ["user-message", null],
      ["work", "command"],
      ["work", "tool"],
      ["work", "command"],
      ["assistant-message", null],
    ]);
  });

  it("describes what bb's folding needs: intents, queued messages, thread messages and tool calls with nested calls", () => {
    let described: readonly PluginTimelineTransformEntry[] = [];
    const spy = plugin({
      id: "spy",
      transform({ rows: entries }) {
        described = entries;
        return undefined;
      },
    });
    build(view([spy]), [
      userRow({ id: "queued", request: "pending" }),
      commandRow({
        id: "explore",
        activityIntents: [readIntent("src/a.ts"), searchIntent("foo", "src")],
      }),
      commandRow({
        id: "tell",
        command: 'bb thread tell thr_wrkr234567 "Is it ready?"',
      }),
      { ...delegationRow({ id: "nested-tool" }), toolArgs: { q: "x" } },
      delegationRow({ id: "subagent" }),
    ]);
    const [queued, explore, tell, nestedTool, subagent] =
      described as PluginTimelineTransformRow[];
    expect(queued).toMatchObject({ kind: "user-message", queued: true });
    expect(explore?.intents).toEqual([
      { type: "read", path: "src/a.ts" },
      { type: "search", query: "foo", path: "src" },
    ]);
    expect(tell?.workKind).toBe("thread-message");
    expect(nestedTool).toMatchObject({
      workKind: "tool",
      toolName: "spawnAgent",
    });
    expect(subagent).toMatchObject({ workKind: "delegation", toolName: null });
  });

  it("hides rows a transform leaves out", () => {
    const input = rows();
    const hideWork = plugin({
      id: "hide-work",
      transform: ({ rows: entries }) =>
        entries.filter((entry) => entry.kind !== "work"),
    });
    expect(build(view([hideWork]), input)).toEqual([input[0], input[4]]);
  });

  it("gives a later transform bb's folds as groups it can keep, take apart, or refold", () => {
    const input = [
      userRow({ id: "u1", request: "accepted" }),
      commandRow({ id: "c1", sourceSeqStart: 2 }),
      toolRow({ id: "t1", sourceSeqStart: 3, toolName: "noisy" }),
      commandRow({ id: "c2", sourceSeqStart: 4 }),
      assistantRow({ id: "a1", sourceSeqStart: 5 }),
    ];
    let seen: readonly PluginTimelineTransformEntry[] = [];
    const hideNoisy = plugin({
      id: "hide-noisy",
      transform({ rows: entries }) {
        seen = entries;
        return entries.map((entry) =>
          entry.kind === "group"
            ? {
                ...entry,
                rows: entry.rows.filter(
                  (row) => row.kind === "group" || row.toolName !== "noisy",
                ),
              }
            : entry,
        );
      },
    });
    const result = build(view([FOLD_WORK_TRANSFORM, hideNoisy]), input);

    const group = seen[1] as PluginTimelineTransformGroup;
    expect(group).toMatchObject({
      kind: "group",
      id: "bb--core/fold-work:c1",
      label: null,
      style: "step",
    });
    expect(group.rows.map((row) => row.id)).toEqual(["c1", "t1", "c2"]);

    const fold = result[1]!;
    if (fold.kind !== "step-summary") throw new Error("expected a step fold");
    expect(fold.id).toBe("fold-plugin/hide-noisy:bb--core/fold-work:c1");
    expect(fold.children).toEqual([input[1], input[3]]);
    expect(buildTimelineWorkSummaryLabel(fold)).toBe("Ran 2 commands");
  });

  it("keeps an input group that a later transform returns as is", () => {
    const keep = plugin({
      id: "keep",
      transform: ({ rows: entries }) => [...entries],
    });
    const input = rows();
    const timelineView = view([FOLD_WORK_TRANSFORM]);
    const withKeep = view([FOLD_WORK_TRANSFORM, keep]);
    expect(build(withKeep, input)).toEqual(build(timelineView, input));
  });

  it("draws a one-row step group as the row itself with the step's quiet header", () => {
    const single = plugin({
      id: "single",
      transform: ({ rows: entries }) =>
        entries.map((entry) =>
          entry.kind === "work"
            ? { kind: "group" as const, id: entry.id, rows: [entry] }
            : entry,
        ),
    });
    const input = [commandRow({ id: "c1" })];
    const [row] = build(view([single]), input);
    expect(row).toMatchObject({ kind: "work", id: "c1", inClosedStep: true });
  });

  it("drops a read that repeats the one right before it inside a group", () => {
    const foldAll = plugin({
      id: "fold-all",
      transform: ({ rows: entries }) => [
        { kind: "group", id: "all", style: "bundle", rows: entries },
      ],
    });
    const first = commandRow({
      id: "r1",
      activityIntents: [readIntent("src/a.ts")],
    });
    const repeat = commandRow({
      id: "r2",
      activityIntents: [readIntent("src/a.ts")],
    });
    const [fold] = build(view([foldAll]), [first, repeat]);
    if (fold?.kind !== "bundle-summary") throw new Error("expected a fold");
    expect(fold.children).toEqual([first]);
  });

  it("passes the list's scope, running state and the provider's active turn display", () => {
    const contexts: Omit<PluginTimelineTransformContext, "rows">[] = [];
    const spy = plugin({
      id: "spy",
      transform({ rows: _rows, ...context }) {
        contexts.push(context);
        return undefined;
      },
    });
    const timelineView = createTimelineView({
      transforms: [spy],
      thread: { id: "thread-1", providerId: "codex" },
      activeTurnDisplay: "rollup",
      onTransformError: vi.fn(),
    });
    buildTimelineViewRows(
      timelineView,
      [delegationRow({ status: "pending", childRows: [commandRow()] })],
      { scope: "top-level", running: true },
    );
    expect(contexts).toEqual([
      {
        thread: { id: "thread-1", providerId: "codex" },
        scope: "delegation",
        running: true,
        activeTurnDisplay: "rollup",
      },
      {
        thread: { id: "thread-1", providerId: "codex" },
        scope: "top-level",
        running: true,
        activeTurnDisplay: "rollup",
      },
    ]);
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
      ({ rows: entries }) => [
        ...entries,
        { ...(entries[0] as PluginTimelineTransformRow) },
      ],
      "returned a row it was not given",
    ],
    [
      "returns a row twice",
      ({ rows: entries }) => [...entries, entries[0]!],
      "twice",
    ],
    [
      "returns a row both alone and inside a group",
      ({ rows: entries }) => [
        ...entries,
        { kind: "group", id: "again", rows: [entries[1]!] },
      ],
      "twice",
    ],
    [
      "folds a message",
      ({ rows: entries }) => [{ kind: "group", id: "all", rows: entries }],
      "put a message in group",
    ],
    [
      "returns an empty group",
      ({ rows: entries }) => [
        ...entries,
        { kind: "group", id: "empty", rows: [] },
      ],
      "with no rows",
    ],
  ])(
    "draws the list without a transform that %s and reports it",
    (_, transform, reason) => {
      const onError = vi.fn();
      const broken = plugin({ id: "broken", transform }, "broken-plugin");
      const result = build(
        view([broken, foldBetweenMessages], onError),
        rows(),
      );
      expect(result.map((row) => row.kind)).toEqual([
        "conversation",
        "bundle-summary",
        "conversation",
      ]);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]?.[0]).toBe(broken);
      expect(String(onError.mock.calls[0]?.[1])).toContain(reason);
    },
  );

  it("returns the projected rows when no transform is registered", () => {
    const input = rows();
    expect(build(view([]), input)).toEqual(input);
  });
});
