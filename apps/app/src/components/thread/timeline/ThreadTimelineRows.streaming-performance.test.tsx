// @vitest-environment jsdom

import { createElement, useCallback } from "react";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import {
  SearchMessageLocationProvider,
  useScrollToSearchedMessage,
} from "./useScrollToSearchedMessage";

const work = vi.hoisted(() => ({ estimates: 0 }));

vi.mock("./TimelineWindowedItems", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./TimelineWindowedItems")>();
  return {
    ...actual,
    TimelineWindowedItems: (
      props: Parameters<typeof actual.TimelineWindowedItems>[0],
    ) => {
      const { estimateItemHeight: estimate } = props;
      const estimateItemHeight = useCallback(
        (index: number) => {
          work.estimates += 1;
          return estimate(index);
        },
        [estimate],
      );
      return createElement(actual.TimelineWindowedItems, {
        ...props,
        estimateItemHeight,
      });
    },
  };
});

afterEach(() => {
  cleanup();
  work.estimates = 0;
});

describe("timeline streaming work", () => {
  it("does not reestimate unchanged history while the final message streams", async () => {
    const queryClient = new QueryClient();
    const history = Array.from({ length: 100 }, (_, index) =>
      conversationRow({
        id: `history-${index}`,
        role: "assistant",
        text: `Historical response ${index}`,
        threadId: "thr_performance",
        seq: index + 1,
      }),
    );
    const timeline = (text: string, update = 0) => (
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <ThreadTimelineRows
            threadId="thr_performance"
            timelineRows={[
              ...history,
              conversationRow({
                id: "streaming",
                role: "assistant",
                text,
                threadId: "thr_performance",
                seq: 101,
                sourceSeqEnd: 101 + update,
              }),
            ]}
            threadRuntimeDisplayStatus="active"
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const view = render(timeline("stream 0"));
    await screen.findByText("stream 0");
    expect(work.estimates).toBeGreaterThanOrEqual(history.length);
    work.estimates = 0;
    for (let update = 1; update <= 3; update += 1) {
      view.rerender(timeline(`stream ${update}`, update));
    }
    expect(await screen.findByText("stream 3")).toBeDefined();
    expect(work.estimates).toBe(0);

    const tallerReply = "long stream ".repeat(20).trimEnd();
    view.rerender(timeline(tallerReply, 4));
    expect(await screen.findByText(tallerReply)).toBeDefined();
    expect(work.estimates).toBeGreaterThan(0);
  });

  it("does not read sequence ranges without an active search", () => {
    const readSequence = vi.fn(() => 1);
    const row = {
      id: "nested",
      get sourceSeqStart() {
        return readSequence();
      },
      get sourceSeqEnd() {
        return readSequence();
      },
    };
    const { result, rerender } = renderHook(
      ({ rows }) => useScrollToSearchedMessage(rows, "thr_search"),
      {
        initialProps: { rows: [{ ...row, childRows: [row] }] },
        wrapper: ({ children }) => (
          <MemoryRouter>
            <SearchMessageLocationProvider threadId="thr_search">
              {children}
            </SearchMessageLocationProvider>
          </MemoryRouter>
        ),
      },
    );
    readSequence.mockClear();
    for (let update = 1; update <= 3; update += 1) {
      rerender({
        rows: [
          {
            id: "parent",
            sourceSeqStart: 1,
            sourceSeqEnd: 1,
            childRows: [row],
          },
        ],
      });
    }
    expect(result.current).toBe(false);
    expect(readSequence).not.toHaveBeenCalled();
  });
});
