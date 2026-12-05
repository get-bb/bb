// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BottomAnchorContext,
  type BottomAnchorContextValue,
} from "@/components/ui/bottom-anchored-scroll-body";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { createInertScrollPositionKeeper } from "@/test/scroll-position-keeper";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

class ObserverStub {
  disconnect = vi.fn();
  observe = vi.fn();
  takeRecords = vi.fn(() => []);
  unobserve = vi.fn();
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", ObserverStub);
  vi.stubGlobal("ResizeObserver", ObserverStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rows(count: number) {
  return Array.from({ length: count }, (_, index) =>
    conversationRow({
      id: `row-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      seq: index + 1,
      text: `Message ${index}`,
      threadId: "thr_release",
    }),
  );
}

function renderRows({
  attached,
  entry = "/threads/thr_release",
}: {
  attached: boolean;
  entry?: string;
}) {
  const positionKeeper = createInertScrollPositionKeeper();
  vi.spyOn(positionKeeper, "isAttached").mockReturnValue(attached);
  const bottomAnchor: BottomAnchorContextValue = {
    positionKeeper,
    holdContentPosition: vi.fn(),
    getScrollElement: () => null,
    isAtBottom: attached,
    scrollElementIntoView: vi.fn(),
    scrollToBottom: vi.fn(),
  };
  const onPinnedToLatestRows = vi.fn();
  const client = new QueryClient();
  const tree = (timelineRows: ReturnType<typeof rows>) => (
    <MemoryRouter initialEntries={[entry]}>
      <QueryClientProvider client={client}>
        <BottomAnchorContext.Provider value={bottomAnchor}>
          <ThreadTimelineRows
            incomingMessageDisplay="full"
            threadId="thr_release"
            timelineRows={timelineRows}
            threadRuntimeDisplayStatus="active"
            onPinnedToLatestRows={onPinnedToLatestRows}
          />
        </BottomAnchorContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(tree(rows(3)));
  return {
    onPinnedToLatestRows,
    push: (count: number) => view.rerender(tree(rows(count))),
  };
}

describe("releasing rows above the latest window", () => {
  it("asks on each push while the reader is pinned to the latest rows", () => {
    const view = renderRows({ attached: true });
    const initialCalls = view.onPinnedToLatestRows.mock.calls.length;
    expect(initialCalls).toBeGreaterThan(0);
    view.push(4);
    expect(view.onPinnedToLatestRows.mock.calls.length).toBeGreaterThan(
      initialCalls,
    );
  });

  it("never asks while the reader has scrolled up", () => {
    const view = renderRows({ attached: false });
    view.push(4);
    expect(view.onPinnedToLatestRows).not.toHaveBeenCalled();
  });

  it("never asks while a searched message is being revealed", () => {
    const view = renderRows({
      attached: true,
      entry: "/threads/thr_release#msg=2",
    });
    view.push(4);
    expect(view.onPinnedToLatestRows).not.toHaveBeenCalled();
  });
});
