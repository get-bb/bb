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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const reply = conversationRow({
  id: "assistant_1",
  role: "assistant",
  text: "Earlier reply.",
  seq: 1,
  startedAt: 100,
});

function timeline(
  timelineRows: ReturnType<typeof conversationRow>[],
  {
    entry = "/projects/p/threads/thr_main",
    status = "idle",
  }: { entry?: string; status?: ThreadRuntimeDisplayStatus } = {},
) {
  return (
    <MemoryRouter initialEntries={[entry]}>
      <SearchMessageLocationProvider threadId="thr_main">
        <QueryClientProvider client={new QueryClient()}>
          <ThreadTimelineRows
            incomingMessageDisplay="full"
            threadId="thr_main"
            timelineRows={timelineRows}
            threadRuntimeDisplayStatus={status}
          />
        </QueryClientProvider>
      </SearchMessageLocationProvider>
    </MemoryRouter>
  );
}

describe("ThreadTimelineRows sent messages", () => {
  it("keeps an expanded sent message expanded, on the same element and window key, when the server row replaces its optimistic row", () => {
    const optimistic = conversationRow({
      id: "optimistic-user-123",
      role: "user",
      text: "Long sentence. ".repeat(2000),
      seq: 0,
      startedAt: 200,
    });
    const view = render(timeline([reply, optimistic]));
    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    const sentElement = view.container.querySelector(
      '[data-timeline-row-id="optimistic-user-123"]',
    );

    view.rerender(
      timeline([reply, { ...optimistic, id: "user_canonical", messageSeq: 2 }]),
    );
    const canonicalElement = view.container.querySelector(
      '[data-timeline-row-id="user_canonical"]',
    );
    expect(view.getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(canonicalElement).toBe(sentElement);
    expect(canonicalElement?.getAttribute("data-timeline-window-key")).toBe(
      "optimistic-user-123",
    );

    const canonical = { ...optimistic, id: "user_canonical", messageSeq: 2 };
    const answer = conversationRow({
      id: "assistant_2",
      role: "assistant",
      text: "Answer.",
      seq: 3,
      startedAt: 300,
    });
    view.rerender(timeline([reply, canonical, answer]));
    expect(
      view.container.querySelector('[data-timeline-row-id="user_canonical"]'),
    ).toBe(sentElement);
    expect(view.getByRole("button", { name: "Show less" })).toBeTruthy();
    expect(sentElement?.getAttribute("data-timeline-window-key")).toBe(
      "optimistic-user-123",
    );
  });
});

describe("ThreadTimelineRows rows as they arrive", () => {
  it("finds a message link's target without reporting it missing", () => {
    const toast = vi.spyOn(appToast, "message").mockReturnValue("toast-1");
    const answer = conversationRow({
      id: "assistant_2",
      role: "assistant",
      text: "Arrived while away.",
      seq: 3,
      startedAt: 300,
    });
    const view = render(
      timeline([reply, answer], {
        entry: "/projects/p/threads/thr_main#msg=3",
      }),
    );
    expect(toast).not.toHaveBeenCalled();
    expect(
      view.container.querySelector('[data-timeline-row-id="assistant_2"]'),
    ).not.toBeNull();
  });

  it("keeps an older reply settled while the newest reply is the one streaming", () => {
    const olderReply = conversationRow({
      id: "assistant_0",
      role: "assistant",
      text: "Read **before",
      seq: 0,
      startedAt: 50,
    });
    const view = render(timeline([olderReply, reply], { status: "active" }));
    const older = view.container.querySelector(
      '[data-timeline-row-id="assistant_0"]',
    );
    expect(older?.querySelector("strong")).toBeNull();
    expect(older?.textContent).toContain("**before");
  });
});
