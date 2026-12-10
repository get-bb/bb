// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { buildTimelineViewRows } from "@bb/thread-view";
import { describe, expect, it } from "vitest";
import type { TimelineRow } from "@bb/server-contract";
import type {
  PluginTimelineTransformEntry,
  PluginTimelineTransformRow,
} from "@get-bb/plugin-sdk";
import type { PluginTimelineTransformSlot } from "@/lib/plugin-slots";
import {
  commandRow,
  conversationRow,
  systemRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import type { ThreadTimelineUnreadDividerPlacement } from "./types";
import {
  buildTimelineRowsListItems,
  useLoadedUnreadDividerPlacement,
} from "./ThreadTimelineRows";
import { applyTimelineTransforms } from "./timeline-transforms";

const DIVIDER = "__divider__";

function readUntil(cutoffAt: number): ThreadTimelineUnreadDividerPlacement {
  return { cutoffAt };
}

const FOLD_WORK: PluginTimelineTransformSlot = {
  pluginId: "fold-work",
  generation: 1,
  id: "fold-work",
  transform({ rows }) {
    const out: PluginTimelineTransformEntry[] = [];
    let run: PluginTimelineTransformRow[] = [];
    const flush = () => {
      if (run.length > 0) {
        out.push({ kind: "group", id: run[0]!.id, label: "Worked", rows: run });
      }
      run = [];
    };
    for (const row of rows) {
      if (row.kind === "user-message" || row.kind === "assistant-message") {
        flush();
        out.push(row);
      } else {
        run.push(row);
      }
    }
    flush();
    return out;
  },
};

function renderTopLevelSequence(
  timelineRows: TimelineRow[],
  unreadDividerPlacement: ThreadTimelineUnreadDividerPlacement | null,
  scopeActive = false,
  transforms: readonly PluginTimelineTransformSlot[] = [],
): string[] {
  return buildTimelineRowsListItems({
    rows: applyTimelineTransforms(
      buildTimelineViewRows(timelineRows),
      transforms,
      {
        thread: { id: "thr_1", providerId: "codex" },
        scope: "top-level",
        running: scopeActive,
      },
    ),
    scopeActive,
    unreadDividerPlacement,
  }).map((item) => {
    if (item.kind !== "row") return DIVIDER;
    return item.row.kind === "conversation" ? item.row.role : item.row.kind;
  });
}

function userMessage(createdAt: number, turnId = "turn-1"): TimelineRow {
  return conversationRow({
    id: `user-${createdAt}`,
    seq: createdAt,
    role: "user",
    text: "PROMPT",
    createdAt,
    startedAt: createdAt,
    turnId,
  });
}

function agentMessage(createdAt: number, turnId: string): TimelineRow {
  return conversationRow({
    id: `agent-${createdAt}`,
    seq: createdAt,
    role: "user",
    initiator: "agent",
    text: "REPORT",
    createdAt,
    startedAt: createdAt,
    turnId,
  });
}

function assistantMessage(createdAt: number, turnId = "turn-1"): TimelineRow {
  return conversationRow({
    id: `assistant-${createdAt}`,
    seq: createdAt,
    role: "assistant",
    text: "ANSWER",
    createdAt,
    startedAt: createdAt,
    turnId,
  });
}

function command(createdAt: number, turnId = "turn-1"): TimelineRow {
  return commandRow({
    id: `command-${createdAt}`,
    seq: createdAt,
    command: `echo ${createdAt}`,
    createdAt,
    startedAt: createdAt,
    turnId,
  });
}

describe("unread divider placement", () => {
  it("lands on the final answer of a flat turn that ran after the reader's prompt", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100),
        command(200),
        assistantMessage(300),
        command(400),
        command(500),
        assistantMessage(600),
      ],
      readUntil(100),
    );

    expect(sequence).toEqual([
      "user",
      "work",
      "assistant",
      "step-summary",
      DIVIDER,
      "assistant",
    ]);
  });

  it("skips thread setup rows above the work of a new thread", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100),
        systemRow({ id: "provisioned", seq: 150, startedAt: 150 }),
        command(200),
        assistantMessage(300),
      ],
      readUntil(100),
    );

    expect(sequence).toEqual(["user", "system", "work", DIVIDER, "assistant"]);
  });

  it("lands on the final answer when a plugin folds the setup row into the turn's work", () => {
    const timelineRows = [
      userMessage(100),
      systemRow({ id: "provisioned", seq: 150, startedAt: 150 }),
      command(200),
      command(250),
      assistantMessage(300),
    ];

    expect(renderTopLevelSequence(timelineRows, readUntil(100))).toEqual([
      "user",
      "system",
      "step-summary",
      DIVIDER,
      "assistant",
    ]);
    expect(
      renderTopLevelSequence(timelineRows, readUntil(100), false, [FOLD_WORK]),
    ).toEqual(["user", "group", DIVIDER, "assistant"]);
  });

  it("lands on the final answer of a collapsed turn the same way", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100),
        turnRow({
          id: "turn-row",
          seq: 100,
          createdAt: 500,
          startedAt: 150,
          turnId: "turn-1",
          summaryCount: 3,
          children: [command(200), command(300), command(400)],
        }),
        assistantMessage(600),
      ],
      readUntil(100),
    );

    expect(sequence).toEqual(["user", "turn", DIVIDER, "assistant"]);
  });

  it("keeps the divider on an agent message that started a turn", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100, "turn-1"),
        assistantMessage(200, "turn-1"),
        agentMessage(400, "turn-2"),
        command(500, "turn-2"),
        assistantMessage(600, "turn-2"),
      ],
      readUntil(300),
    );

    expect(sequence).toEqual([
      "user",
      "assistant",
      DIVIDER,
      "user",
      "work",
      "assistant",
    ]);
  });

  it("lands on an error that ended the turn", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100),
        command(200),
        systemRow({
          id: "error-300",
          seq: 300,
          createdAt: 300,
          startedAt: 300,
          systemKind: "error",
          title: "Provider failed",
          detail: null,
          turnId: "turn-1",
        }),
      ],
      readUntil(100),
    );

    expect(sequence).toEqual(["user", "work", DIVIDER, "system"]);
  });

  it("falls back to the first new row in a turn with no reply", () => {
    const sequence = renderTopLevelSequence(
      [userMessage(100), command(200), command(300)],
      readUntil(100),
    );

    expect(sequence).toEqual(["user", DIVIDER, "bundle-summary"]);
  });

  it("does not move the divider onto the streaming reply of a running turn", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100, "turn-1"),
        assistantMessage(200, "turn-1"),
        agentMessage(400, "turn-2"),
        command(500, "turn-2"),
        assistantMessage(600, "turn-2"),
      ],
      readUntil(450),
      true,
    );

    expect(sequence).toEqual([
      "user",
      "assistant",
      "user",
      DIVIDER,
      "work",
      "assistant",
    ]);
  });

  it("keeps the divider below a work group the reader already saw part of", () => {
    const sequence = renderTopLevelSequence(
      [
        userMessage(100),
        command(200),
        command(300),
        command(400),
        assistantMessage(500),
      ],
      readUntil(350),
    );

    expect(sequence).toEqual(["user", "step-summary", DIVIDER, "assistant"]);
  });

  it("never anchors the divider on the reader's own message", () => {
    const sequence = renderTopLevelSequence(
      [
        assistantMessage(100, "turn-1"),
        userMessage(400, "turn-2"),
        command(500, "turn-2"),
      ],
      readUntil(300),
    );

    expect(sequence).toEqual(["assistant", "user", DIVIDER, "work"]);
  });

  it("omits the divider when no row started after the cutoff", () => {
    const sequence = renderTopLevelSequence(
      [userMessage(100), command(200), assistantMessage(300)],
      readUntil(400),
    );

    expect(sequence).not.toContain(DIVIDER);
  });
});

describe("loaded unread divider placement", () => {
  it("drops a divider whose cutoff is older than the loaded rows, and keeps it dropped after older rows load", () => {
    const placement = readUntil(350);
    const latestPage = buildTimelineViewRows([
      command(400),
      assistantMessage(500),
    ]);
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useLoadedUnreadDividerPlacement>[0]) =>
        useLoadedUnreadDividerPlacement(props),
      {
        initialProps: {
          hasOlderRows: true,
          rows: latestPage,
          unreadDividerPlacement: placement,
        },
      },
    );
    expect(result.current).toBeNull();

    rerender({
      hasOlderRows: false,
      rows: buildTimelineViewRows([
        userMessage(100),
        command(200),
        command(400),
        assistantMessage(500),
      ]),
      unreadDividerPlacement: placement,
    });
    expect(result.current).toBeNull();
  });

  it("keeps a divider whose cutoff falls inside the loaded rows", () => {
    const placement = readUntil(350);
    const { result } = renderHook(() =>
      useLoadedUnreadDividerPlacement({
        hasOlderRows: true,
        rows: buildTimelineViewRows([
          userMessage(300),
          command(400),
          assistantMessage(500),
        ]),
        unreadDividerPlacement: placement,
      }),
    );
    expect(result.current).toBe(placement);
  });
});
