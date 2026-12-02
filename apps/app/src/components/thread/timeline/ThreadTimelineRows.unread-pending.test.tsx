// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import type { ThreadTimelineUnreadDividerPlacement } from "./types";

afterEach(() => {
  cleanup();
});

const rows = [
  conversationRow({
    id: "user_1",
    role: "user",
    text: "Please look into it.",
    seq: 1,
    startedAt: 100,
  }),
  conversationRow({
    id: "assistant_1",
    role: "assistant",
    text: "Read before.",
    seq: 2,
    startedAt: 150,
  }),
  conversationRow({
    id: "assistant_2",
    role: "assistant",
    text: "Arrived while away.",
    seq: 3,
    startedAt: 300,
  }),
];

function timeline(
  pendingCutoffAt: number | null,
  placement: ThreadTimelineUnreadDividerPlacement | null,
) {
  return (
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <ThreadTimelineRows
          threadId="thr_main"
          timelineRows={rows}
          threadRuntimeDisplayStatus="idle"
          unreadDividerPendingCutoffAt={pendingCutoffAt}
          unreadDividerPlacement={placement}
        />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe("ThreadTimelineRows unread rows awaiting the fresh thread", () => {
  it("withholds rows after the cached read cutoff, then shows them with the divider in one render", () => {
    const view = render(timeline(200, null));
    const rowIds = () =>
      Array.from(
        view.container.querySelectorAll("[data-timeline-row-id]"),
        (row) => row.getAttribute("data-timeline-row-id"),
      );
    expect(rowIds()).toEqual(["user_1", "assistant_1"]);
    expect(view.queryByTestId("thread-unread-divider")).toBeNull();

    view.rerender(timeline(null, { cutoffAt: 200 }));
    expect(rowIds()).toEqual(["user_1", "assistant_1", "assistant_2"]);
    const divider = view.getByTestId("thread-unread-divider");
    const newRow = view.container.querySelector(
      '[data-timeline-row-id="assistant_2"]',
    );
    expect(
      divider.compareDocumentPosition(newRow!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
