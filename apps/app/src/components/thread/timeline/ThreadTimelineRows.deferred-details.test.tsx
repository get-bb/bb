// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineRow } from "@bb/server-contract";
import {
  commandRow,
  conversationRow,
  delegationRow,
  systemRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { sdk } from "@/lib/sdk";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

vi.mock("@/lib/sdk", () => ({
  sdk: { threads: { timelineTurnSummaryDetails: vi.fn() } },
}));

const timelineTurnSummaryDetails = vi.mocked(
  sdk.threads.timelineTurnSummaryDetails,
);

function renderExpandedRow(row: TimelineRow) {
  return renderRow(row, new Set([row.id]));
}

function renderRow(row: TimelineRow, initialExpanded: ReadonlySet<string>) {
  const { wrapper: Wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter>
      <Wrapper>
        <ThreadTimelineRows
          incomingMessageDisplay="full"
          initialExpanded={initialExpanded}
          threadId="thr_main"
          timelineRows={[row]}
          threadRuntimeDisplayStatus="idle"
        />
      </Wrapper>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  timelineTurnSummaryDetails.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("deferred timeline details", () => {
  it("loads a settled delegation's children by call when it is expanded", async () => {
    const deferred = delegationRow({
      callId: "agent-call",
      childRows: null,
      sourceSeqEnd: 30,
      sourceSeqStart: 12,
      threadId: "thr_main",
      turnId: "turn_1",
    });
    timelineTurnSummaryDetails.mockResolvedValue({
      olderCursor: null,
      rows: [
        delegationRow({
          callId: "agent-call",
          childRows: [
            conversationRow({
              id: "child-message",
              text: "Child mapped the integration.",
              threadId: "thr_main",
              turnId: "turn_1",
            }),
          ],
          sourceSeqEnd: 30,
          sourceSeqStart: 12,
          threadId: "thr_main",
          turnId: "turn_1",
        }),
      ],
    });

    renderExpandedRow(deferred);

    expect(
      await screen.findByText("Child mapped the integration."),
    ).toBeTruthy();
    expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(1);
    expect(timelineTurnSummaryDetails.mock.calls[0]?.[0]).toMatchObject({
      deferContent: "true",
      itemId: "agent-call",
      sourceSeqEnd: "30",
      sourceSeqStart: "12",
      threadId: "thr_main",
      turnId: "turn_1",
    });
    expect(screen.queryByText("Load earlier activity")).toBeNull();
  });

  it("keeps a settled turn's activity on screen while its growing range reloads", async () => {
    let releaseReload: (() => void) | undefined;
    timelineTurnSummaryDetails.mockImplementation(async (input) => {
      if (input.sourceSeqEnd !== "40") {
        await new Promise<void>((resolve) => {
          releaseReload = resolve;
        });
      }
      return {
        olderCursor: null,
        rows: [
          conversationRow({
            id: "turn-message",
            text: "Started the dev server.",
            threadId: "thr_main",
            turnId: "turn_1",
          }),
        ],
      };
    });
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const renderTurn = (sourceSeqEnd: number) => (
      <MemoryRouter>
        <Wrapper>
          <ThreadTimelineRows
            incomingMessageDisplay="full"
            initialExpanded={new Set(["turn_1"])}
            threadId="thr_main"
            timelineRows={[
              turnRow({
                id: "turn_1",
                sourceSeqEnd,
                threadId: "thr_main",
                turnId: "turn_1",
              }),
            ]}
            threadRuntimeDisplayStatus="idle"
          />
        </Wrapper>
      </MemoryRouter>
    );
    const view = render(renderTurn(40));
    expect(await screen.findByText("Started the dev server.")).toBeTruthy();

    view.rerender(renderTurn(41));

    await vi.waitFor(() =>
      expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByText("Started the dev server.")).toBeTruthy();
    expect(screen.queryByText("Loading turn details...")).toBeNull();
    releaseReload?.();
  });

  it("loads earlier turn activity only when asked", async () => {
    timelineTurnSummaryDetails.mockImplementation(async (input) =>
      input.beforeCursor === undefined
        ? {
            olderCursor: "older-page",
            rows: [
              conversationRow({
                id: "latest-message",
                text: "Latest turn activity.",
                threadId: "thr_main",
                turnId: "turn_1",
              }),
            ],
          }
        : {
            olderCursor: null,
            rows: [
              conversationRow({
                id: "earlier-message",
                text: "Earlier turn activity.",
                threadId: "thr_main",
                turnId: "turn_1",
              }),
            ],
          },
    );

    renderExpandedRow(
      turnRow({ sourceSeqEnd: 40, threadId: "thr_main", turnId: "turn_1" }),
    );

    expect(await screen.findByText("Latest turn activity.")).toBeTruthy();
    expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Earlier turn activity.")).toBeNull();

    fireEvent.click(screen.getByText("Load earlier activity"));

    expect(await screen.findByText("Earlier turn activity.")).toBeTruthy();
    expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(2);
    expect(timelineTurnSummaryDetails.mock.calls[1]?.[0]).toMatchObject({
      beforeCursor: "older-page",
      turnId: "turn_1",
    });
    expect(screen.queryByText("Load earlier activity")).toBeNull();
  });

  it.each([
    { deferredChildren: false, retainedOutput: false },
    { deferredChildren: true, retainedOutput: false },
    { deferredChildren: false, retainedOutput: true },
    { deferredChildren: true, retainedOutput: true },
  ])(
    "loads subagent command details in the enclosing delegation scope: %j",
    async ({ deferredChildren, retainedOutput }) => {
      const loaded = commandRow({
        callId: "child-command",
        command: "inspect-child",
        output: "SUBAGENT COMMAND OUTPUT",
        sourceSeqStart: 20,
        sourceSeqEnd: 22,
        threadId: "thr_main",
        turnId: "child-turn",
      });
      const child: TimelineRow = retainedOutput
        ? {
            ...loaded,
            output: "preview",
            outputPreview: {
              experimental_fullOutputAvailability: "available",
              totalChars: loaded.output.length,
            },
          }
        : { ...loaded, output: "", contentDeferred: true };
      const delegation = delegationRow({
        callId: "agent-call",
        childRows: [child],
        sourceSeqStart: 12,
        sourceSeqEnd: 30,
        threadId: "thr_main",
        turnId: "parent-turn",
      });
      timelineTurnSummaryDetails.mockImplementation(async (input) => ({
        olderCursor: null,
        rows: input.itemId === "agent-call" ? [delegation] : [loaded],
      }));

      renderExpandedRow(
        deferredChildren ? { ...delegation, childRows: null } : delegation,
      );
      const header = await screen.findByText(/inspect-child/);
      fireEvent.pointerDown(header);

      await vi.waitFor(() => {
        expect(timelineTurnSummaryDetails).toHaveBeenCalledWith(
          expect.objectContaining({
            itemId: loaded.callId,
            sourceSeqEnd: "30",
            sourceSeqStart: "12",
            threadId: "thr_main",
            turnId: "parent-turn",
          }),
        );
      });
      fireEvent.click(header);

      expect(await screen.findByText(/SUBAGENT COMMAND OUTPUT/)).toBeTruthy();
      expect(
        timelineTurnSummaryDetails.mock.calls.filter(
          ([input]) => input.itemId === loaded.callId,
        ),
      ).toHaveLength(1);
    },
  );

  it("loads a deferred command's output by item when it is expanded", async () => {
    const loaded = commandRow({
      id: "cmd-deferred",
      command: "pnpm test",
      output: "FULL OUTPUT FROM SERVER",
      sourceSeqStart: 4,
      sourceSeqEnd: 7,
      threadId: "thr_main",
      turnId: "turn_1",
    });
    timelineTurnSummaryDetails.mockResolvedValue({
      olderCursor: null,
      rows: [loaded],
    });

    renderExpandedRow({ ...loaded, output: "", contentDeferred: true });

    expect(await screen.findByText(/FULL OUTPUT FROM SERVER/)).toBeTruthy();
    expect(timelineTurnSummaryDetails.mock.calls[0]?.[0]).toMatchObject({
      deferContent: "true",
      itemId: loaded.callId,
      sourceSeqEnd: "7",
      sourceSeqStart: "4",
      turnId: "turn_1",
    });
  });

  it("keeps a deferred reasoning row expandable and loads its text", async () => {
    const reasoning = systemRow({
      detail: "Considered every cursor edge case.",
      id: "reasoning-row",
      operationKind: "reasoning",
      sourceSeqEnd: 3,
      sourceSeqStart: 2,
      threadId: "thr_main",
      title: "Thought",
      turnId: "turn_1",
    });
    if (
      reasoning.systemKind !== "operation" ||
      reasoning.operationKind === "parent-change"
    ) {
      throw new Error("Expected a reasoning operation row");
    }
    const loaded = { ...reasoning, reasoningId: "reasoning-item" };
    timelineTurnSummaryDetails.mockResolvedValue({
      olderCursor: null,
      rows: [loaded],
    });

    renderExpandedRow({ ...loaded, detail: null, contentDeferred: true });

    expect(
      await screen.findByText("Considered every cursor edge case."),
    ).toBeTruthy();
    expect(timelineTurnSummaryDetails.mock.calls[0]?.[0]).toMatchObject({
      itemId: "reasoning-item",
    });
  });

  it("keeps showing streamed output while a settled row loads its deferred content", async () => {
    let resolveDetails: (value: {
      olderCursor: null;
      rows: TimelineRow[];
    }) => void = () => {};
    timelineTurnSummaryDetails.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDetails = resolve;
        }),
    );
    const running = commandRow({
      id: "cmd-streaming",
      command: "long-task",
      output: "STREAMED LINE 1",
      sourceSeqStart: 4,
      sourceSeqEnd: 7,
      status: "pending",
      threadId: "thr_main",
      turnId: "turn_1",
    });
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const renderRows = (rows: TimelineRow[]) => (
      <MemoryRouter>
        <Wrapper>
          <ThreadTimelineRows
            incomingMessageDisplay="full"
            initialExpanded={new Set([running.id])}
            threadId="thr_main"
            timelineRows={rows}
            threadRuntimeDisplayStatus="idle"
          />
        </Wrapper>
      </MemoryRouter>
    );
    const view = render(renderRows([running]));
    const streamed = await screen.findByText(/STREAMED LINE 1/);

    view.rerender(
      renderRows([
        {
          ...running,
          status: "completed",
          exitCode: 0,
          output: "",
          contentDeferred: true,
        },
      ]),
    );

    expect(screen.queryByText("Loading details...")).toBeNull();
    expect(screen.getByText(/STREAMED LINE 1/)).toBe(streamed);
    await vi.waitFor(() => {
      expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(1);
    });

    resolveDetails({
      olderCursor: null,
      rows: [
        {
          ...running,
          status: "completed",
          exitCode: 0,
          output: "STREAMED LINE 1\nFINAL LINE 2",
        },
      ],
    });
    expect(await screen.findByText(/FINAL LINE 2/)).toBeTruthy();
    expect(screen.queryByText("Loading details...")).toBeNull();
  });

  it("starts loading a collapsed row's deferred content when its header is pressed", async () => {
    const loaded = commandRow({
      id: "cmd-pressed",
      command: "pnpm lint",
      output: "LINT OUTPUT FROM SERVER",
      sourceSeqStart: 4,
      sourceSeqEnd: 7,
      threadId: "thr_main",
      turnId: "turn_1",
    });
    timelineTurnSummaryDetails.mockResolvedValue({
      olderCursor: null,
      rows: [loaded],
    });

    renderRow({ ...loaded, output: "", contentDeferred: true }, new Set());
    fireEvent.pointerDown(screen.getByText(/pnpm lint/));

    expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(1);
    expect(timelineTurnSummaryDetails.mock.calls[0]?.[0]).toMatchObject({
      itemId: loaded.callId,
    });
    expect(screen.queryByText(/LINT OUTPUT FROM SERVER/)).toBeNull();

    fireEvent.click(screen.getByText(/pnpm lint/));

    expect(await screen.findByText(/LINT OUTPUT FROM SERVER/)).toBeTruthy();
    expect(timelineTurnSummaryDetails).toHaveBeenCalledTimes(1);
  });
});
