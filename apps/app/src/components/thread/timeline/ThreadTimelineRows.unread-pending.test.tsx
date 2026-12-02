// @vitest-environment jsdom

import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadRuntimeDisplayStatus } from "@bb/domain";
import { appToast } from "@/components/ui/app-toast";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { SearchMessageLocationProvider } from "./useScrollToSearchedMessage";
import type { ThreadTimelineUnreadDividerPlacement } from "./types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const userRow = conversationRow({
  id: "user_1",
  role: "user",
  text: "Please look into it.",
  seq: 1,
  startedAt: 100,
});
const readReplyRow = conversationRow({
  id: "assistant_1",
  role: "assistant",
  text: "Read **before",
  seq: 2,
  startedAt: 150,
});
const unreadReplyRow = conversationRow({
  id: "assistant_2",
  role: "assistant",
  text: "Arrived while away.",
  seq: 3,
  startedAt: 300,
});
const rows = [userRow, readReplyRow, unreadReplyRow];

interface TimelineOptions {
  messageLink?: boolean;
  status?: ThreadRuntimeDisplayStatus;
  timelineRows?: typeof rows;
}

function timeline(
  pendingCutoffAt: number | null,
  placement: ThreadTimelineUnreadDividerPlacement | null,
  {
    messageLink = false,
    status = "idle",
    timelineRows = rows,
  }: TimelineOptions = {},
) {
  return (
    <MemoryRouter
      initialEntries={[
        messageLink
          ? "/projects/p/threads/thr_main#msg=3"
          : "/projects/p/threads/thr_main",
      ]}
    >
      <SearchMessageLocationProvider threadId="thr_main">
        <QueryClientProvider client={new QueryClient()}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={timelineRows}
            threadRuntimeDisplayStatus={status}
            unreadDividerPendingCutoffAt={pendingCutoffAt}
            unreadDividerPlacement={placement}
          />
        </QueryClientProvider>
      </SearchMessageLocationProvider>
    </MemoryRouter>
  );
}

function renderedRowIds(container: HTMLElement): (string | null)[] {
  return Array.from(
    container.querySelectorAll("[data-timeline-row-id]"),
    (row) => row.getAttribute("data-timeline-row-id"),
  );
}

describe("ThreadTimelineRows unread rows awaiting the fresh thread", () => {
  it("withholds rows after the cached read cutoff, then shows them with the divider in one render", () => {
    const view = render(timeline(200, null));
    expect(renderedRowIds(view.container)).toEqual(["user_1", "assistant_1"]);
    expect(view.queryByTestId("thread-unread-divider")).toBeNull();

    view.rerender(timeline(null, { cutoffAt: 200 }));
    expect(renderedRowIds(view.container)).toEqual([
      "user_1",
      "assistant_1",
      "assistant_2",
    ]);
    const divider = view.getByTestId("thread-unread-divider");
    const newRow = view.container.querySelector(
      '[data-timeline-row-id="assistant_2"]',
    );
    expect(
      divider.compareDocumentPosition(newRow!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("withholds every row after the first unread one, so nothing appears above a row already shown", () => {
    const followUp = conversationRow({
      id: "user_2",
      role: "user",
      text: "Follow-up",
      seq: 4,
      startedAt: 400,
    });
    const timelineRows = [...rows, followUp];
    const view = render(timeline(200, null, { timelineRows }));
    expect(renderedRowIds(view.container)).toEqual(["user_1", "assistant_1"]);

    view.rerender(timeline(null, { cutoffAt: 200 }, { timelineRows }));
    expect(renderedRowIds(view.container)).toEqual([
      "user_1",
      "assistant_1",
      "assistant_2",
      "user_2",
    ]);
  });

  it("shows a message sent from this device at once, with the rows before it, while newer rows are withheld", () => {
    const sent = conversationRow({
      id: "optimistic-user-sent",
      role: "user",
      text: "Sent just now",
      seq: 0,
      startedAt: 500,
    });
    const view = render(timeline(200, null, { timelineRows: [...rows, sent] }));
    expect(renderedRowIds(view.container)).toEqual([
      "user_1",
      "assistant_1",
      "assistant_2",
      "optimistic-user-sent",
    ]);
  });

  it("waits for withheld rows before deciding a message link has no target", () => {
    const toast = vi.spyOn(appToast, "message").mockReturnValue("toast-1");
    const view = render(timeline(200, null, { messageLink: true }));
    expect(toast).not.toHaveBeenCalled();

    view.rerender(timeline(null, { cutoffAt: 200 }, { messageLink: true }));
    expect(toast).not.toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-timeline-row-id="assistant_2"]'),
    ).not.toBeNull();
  });

  it("keeps an older reply settled while the withheld newest reply is the one streaming", () => {
    const view = render(timeline(200, null, { status: "active" }));
    const olderReply = view.container.querySelector(
      '[data-timeline-row-id="assistant_1"]',
    );
    expect(olderReply).not.toBeNull();
    expect(olderReply!.querySelector("strong")).toBeNull();
    expect(olderReply!.textContent).toContain("**before");
  });
});

describe("ThreadTimelineRows sent messages", () => {
  it("keeps an expanded sent message expanded when its optimistic row is replaced by the server row", () => {
    const longText = "Long sentence. ".repeat(2000);
    const optimistic = {
      ...userRow,
      id: "optimistic-user-123",
      text: longText,
    };
    const view = render(
      timeline(null, null, { timelineRows: [optimistic, readReplyRow] }),
    );
    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    expect(view.getByRole("button", { name: "Show less" })).toBeTruthy();

    view.rerender(
      timeline(null, null, {
        timelineRows: [{ ...optimistic, id: "user_canonical" }, readReplyRow],
      }),
    );
    expect(view.getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(
      view.container.querySelector('[data-timeline-row-id="user_canonical"]'),
    ).not.toBeNull();
  });
});
