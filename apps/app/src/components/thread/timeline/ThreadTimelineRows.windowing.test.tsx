// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  MemoryRouter,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { buildTimelineViewRows } from "@bb/thread-view";
import {
  BottomAnchorContext,
  type BottomAnchorContextValue,
} from "@/components/ui/bottom-anchored-scroll-body";
import {
  conversationRow,
  delegationRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { collectSearchedMessageAncestorRowIds } from "./useScrollToSearchedMessage";
import { createInertScrollPositionKeeper } from "@/test/scroll-position-keeper";

function rect(top: number, height: number): DOMRect {
  return {
    bottom: top + height,
    height,
    left: 0,
    right: 600,
    top,
    width: 600,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

class IntersectionObserverStub implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "0px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];
  disconnect = vi.fn();
  observe = vi.fn();
  takeRecords = vi.fn(() => []);
  unobserve = vi.fn();
}

class ResizeObserverStub implements ResizeObserver {
  disconnect = vi.fn();
  observe = vi.fn();
  unobserve = vi.fn();
}

const nestedRows = Array.from({ length: 30 }, (_, index) =>
  conversationRow({
    id: `nested-${index}`,
    role: index % 2 === 0 ? "assistant" : "user",
    seq: index + 2,
    text: `Nested message ${index}`,
    turnId: `turn-${index}`,
  }),
);

function renderDelegation() {
  const queryClient = new QueryClient();
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ThreadTimelineRows
          incomingMessageDisplay="full"
          initialExpanded={new Set(["large-delegation"])}
          timelineRows={[
            delegationRow({
              childRows: nestedRows,
              id: "large-delegation",
              output: "",
              sourceSeqEnd: 31,
              sourceSeqStart: 1,
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-detail-scroll-area")) return 200;
      if (this.hasAttribute("data-test-main-scroll")) return 800;
      return 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-detail-scroll-area")) return 200;
      if (this.hasAttribute("data-test-main-scroll")) return 800;
      return 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-detail-scroll-area")) {
        return rect(0, 200);
      }
      if (this.hasAttribute("data-test-main-scroll")) {
        return rect(0, 800);
      }
      const rowId = this.dataset.timelineRowId;
      const match = rowId?.match(/^nested-(\d+)$/);
      if (match?.[1] !== undefined) {
        const index = Number(match[1]);
        return index < 4 ? rect(index * 40, 32) : rect(2_000, 32);
      }
      const windowMatch = rowId?.match(/^window-message-(\d+)$/);
      if (windowMatch?.[1] !== undefined) {
        return rect(Number(windowMatch[1]) * 400, 400);
      }
      const searchMatch = rowId?.match(/^search-message-(\d+)$/);
      if (searchMatch?.[1] !== undefined) {
        return rect(Number(searchMatch[1]) * 100, 32);
      }
      return rect(0, 32);
    },
  );
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ThreadTimelineRows windowing", () => {
  it("windows the rows inside a large expanded detail", async () => {
    const view = renderDelegation();
    const detailScroll = view.container.querySelector<HTMLElement>(
      "[data-detail-scroll-area]",
    );

    expect(detailScroll?.clientHeight).toBe(200);
    await waitFor(() => {
      const nestedList = view.container.querySelector(
        '[data-timeline-row-list="nested"]',
      );
      const wrappers = nestedList?.querySelectorAll(
        ":scope > [data-timeline-virtual-spacer] > [data-timeline-row-id]",
      );
      expect(wrappers?.length).toBeGreaterThan(0);
      expect(wrappers?.length).toBeLessThan(30);
      expect(nestedList?.textContent).toContain("Nested message 0");
      expect(nestedList?.textContent).not.toContain("Nested message 20");
    });
  });

  it.each([
    { count: 19, compact: false, iPhone: false },
    { count: 20, compact: false, iPhone: false },
    { count: 59, compact: false, iPhone: false },
    { count: 19, compact: true, iPhone: false },
    { count: 20, compact: true, iPhone: false },
    { count: 39, compact: true, iPhone: false },
    { count: 59, compact: true, iPhone: true },
  ])(
    "bounds mounted content for $count top-level rows (compact: $compact, iPhone: $iPhone)",
    async ({ count, compact, iPhone }) => {
      if (iPhone) {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
          "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1",
        );
      }
      const scrollElement = document.createElement("div");
      scrollElement.setAttribute("data-test-main-scroll", "");
      const bottomAnchor: BottomAnchorContextValue = {
        positionKeeper: createInertScrollPositionKeeper(),
        holdContentPosition: vi.fn(),
        getScrollElement: () => scrollElement,
        isAtBottom: false,
        scrollElementIntoView: vi.fn(),
        scrollToBottom: vi.fn(),
      };
      const rows = Array.from({ length: count }, (_, index) =>
        conversationRow({
          id: `window-message-${index}`,
          role: index % 2 === 0 ? "user" : "assistant",
          seq: index + 1,
          text: `Window message ${index}\n\n${"A paragraph of detailed output.\n\n".repeat(15)}`,
        }),
      );
      const view = render(
        <MemoryRouter>
          <QueryClientProvider client={new QueryClient()}>
            <BottomAnchorContext.Provider value={bottomAnchor}>
              <CompactViewportOverrideProvider isCompactViewport={compact}>
                <ThreadTimelineRows
                  incomingMessageDisplay="full"
                  timelineRows={rows}
                  threadRuntimeDisplayStatus="idle"
                />
              </CompactViewportOverrideProvider>
            </BottomAnchorContext.Provider>
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await waitFor(() => {
        const mountedRows = view.container.querySelectorAll(
          "[data-timeline-row-id]",
        );
        expect(view.container.textContent).toContain("Window message 0");
        expect(view.container.textContent).toContain(
          `Window message ${count - 1}`,
        );
        if (count < 20 || iPhone) {
          expect(mountedRows.length).toBe(count);
          expect(
            view.container.querySelector("[data-timeline-virtual-spacer]"),
          ).toBeNull();
        } else {
          expect(mountedRows.length).toBeLessThan(count);
          expect(view.container.textContent).not.toContain("Window message 15");
        }
      });
    },
  );

  it("keeps an offscreen steer realized and reveals it by its message seq", async () => {
    const scrollElement = document.createElement("div");
    scrollElement.setAttribute("data-test-main-scroll", "");
    Object.defineProperty(scrollElement, "clientHeight", { value: 800 });
    Object.defineProperty(scrollElement, "scrollHeight", { value: 8_000 });
    const scrollElementIntoView = vi.fn();
    const bottomAnchor: BottomAnchorContextValue = {
      positionKeeper: createInertScrollPositionKeeper(),
      holdContentPosition: vi.fn(),
      getScrollElement: () => scrollElement,
      isAtBottom: false,
      scrollElementIntoView,
      scrollToBottom: vi.fn(),
    };
    const rows = Array.from({ length: 80 }, (_, index) => {
      const row = conversationRow({
        id: `steer-window-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        sourceSeqEnd: (index + 1) * 10,
        sourceSeqStart: (index + 1) * 10,
        text: `Steer window message ${index}`,
        threadId: "thr_steer_window",
      });
      return index === 30 ? { ...row, messageSeq: 305 } : row;
    });
    const view = render(
      <MemoryRouter initialEntries={["/threads/thr_steer_window#msg=305"]}>
        <QueryClientProvider client={new QueryClient()}>
          <BottomAnchorContext.Provider value={bottomAnchor}>
            <CompactViewportOverrideProvider isCompactViewport>
              <ThreadTimelineRows
                incomingMessageDisplay="full"
                threadId="thr_steer_window"
                timelineRows={rows}
                threadRuntimeDisplayStatus="idle"
              />
            </CompactViewportOverrideProvider>
          </BottomAnchorContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const target = view.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="steer-window-30"]',
    );

    expect(target).not.toBeNull();
    await waitFor(() =>
      expect(scrollElementIntoView).toHaveBeenCalledWith({
        element: target,
        options: { block: "start", inline: "nearest" },
      }),
    );
  });

  it("keeps an offscreen search target realized", async () => {
    const scrollElement = document.createElement("div");
    scrollElement.setAttribute("data-test-main-scroll", "");
    Object.defineProperty(scrollElement, "clientHeight", { value: 800 });
    Object.defineProperty(scrollElement, "scrollHeight", { value: 8_000 });
    const scrollElementIntoView = vi.fn();
    const bottomAnchor: BottomAnchorContextValue = {
      positionKeeper: createInertScrollPositionKeeper(),
      holdContentPosition: vi.fn(),
      getScrollElement: () => scrollElement,
      isAtBottom: false,
      scrollElementIntoView,
      scrollToBottom: vi.fn(),
    };
    const rows = Array.from({ length: 80 }, (_, index) =>
      conversationRow({
        id: `search-message-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        sourceSeqEnd: index === 20 ? 22 : index + 1,
        sourceSeqStart: index + 1,
        text: `Search message ${index}`,
        threadId: "thr_large_search",
      }),
    );
    const queryClient = new QueryClient();
    expect(
      collectSearchedMessageAncestorRowIds(
        buildTimelineViewRows(rows),
        21,
        "sequence",
      ),
    ).toContain("search-message-20");
    const view = render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/thread",
            state: {
              searchMessageSeq: 21,
              searchThreadId: "thr_large_search",
            },
          },
        ]}
      >
        <QueryClientProvider client={queryClient}>
          <BottomAnchorContext.Provider value={bottomAnchor}>
            <CompactViewportOverrideProvider isCompactViewport>
              <ThreadTimelineRows
                incomingMessageDisplay="full"
                threadId="thr_large_search"
                timelineRows={rows}
                threadRuntimeDisplayStatus="idle"
              />
            </CompactViewportOverrideProvider>
          </BottomAnchorContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const target = view.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="search-message-20"]',
    );

    expect(target).not.toBeNull();
    expect(target?.textContent).toContain("Search message 20");
    await waitFor(() =>
      expect(scrollElementIntoView).toHaveBeenCalledWith({
        element: target,
        options: { block: "start", inline: "nearest" },
      }),
    );
  });

  it("keeps an offscreen message-link target realized and reveals it again when the link replaces itself", async () => {
    const scrollElement = document.createElement("div");
    scrollElement.setAttribute("data-test-main-scroll", "");
    Object.defineProperty(scrollElement, "clientHeight", { value: 800 });
    Object.defineProperty(scrollElement, "scrollHeight", { value: 8_000 });
    const scrollElementIntoView = vi.fn();
    const bottomAnchor: BottomAnchorContextValue = {
      positionKeeper: createInertScrollPositionKeeper(),
      holdContentPosition: vi.fn(),
      getScrollElement: () => scrollElement,
      isAtBottom: false,
      scrollElementIntoView,
      scrollToBottom: vi.fn(),
    };
    const rows = Array.from({ length: 80 }, (_, index) =>
      conversationRow({
        id: `search-message-${index}`,
        role: index % 2 === 0 ? "user" : "assistant",
        sourceSeqEnd: index === 20 ? 22 : index + 1,
        sourceSeqStart: index + 1,
        text: `Search message ${index}`,
        threadId: "thr_large_search",
      }),
    );
    const queryClient = new QueryClient();
    const navigation: { navigate: NavigateFunction | null } = {
      navigate: null,
    };
    function CaptureNavigate() {
      navigation.navigate = useNavigate();
      return null;
    }
    const view = render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/thread",
            state: {
              searchMessageSeq: 21,
              searchThreadId: "thr_large_search",
            },
          },
        ]}
      >
        <CaptureNavigate />
        <QueryClientProvider client={queryClient}>
          <BottomAnchorContext.Provider value={bottomAnchor}>
            <CompactViewportOverrideProvider isCompactViewport>
              <ThreadTimelineRows
                incomingMessageDisplay="full"
                threadId="thr_large_search"
                timelineRows={rows}
                threadRuntimeDisplayStatus="idle"
              />
            </CompactViewportOverrideProvider>
          </BottomAnchorContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const navigate = (path: string, options?: { replace: boolean }) =>
      act(() => {
        void navigation.navigate?.(path, options);
      });
    await waitFor(() => expect(scrollElementIntoView).toHaveBeenCalled());
    scrollElementIntoView.mockClear();
    navigate("/threads/thr_other#msg=41");
    expect(
      view.container.querySelector(
        '[data-timeline-row-id="search-message-40"]',
      ),
    ).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scrollElementIntoView).not.toHaveBeenCalled();
    navigate("/threads/thr_large_search#msg=41", { replace: true });
    const target = view.container.querySelector<HTMLElement>(
      '[data-timeline-row-id="search-message-40"]',
    );
    expect(target).not.toBeNull();
    expect(target?.textContent).toContain("Search message 40");
    const revealed = {
      element: target,
      options: { block: "start", inline: "nearest" },
    };
    await waitFor(() =>
      expect(scrollElementIntoView).toHaveBeenCalledWith(revealed),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    scrollElementIntoView.mockClear();
    navigate("/threads/thr_large_search#msg=41", { replace: true });
    await waitFor(() =>
      expect(scrollElementIntoView).toHaveBeenCalledWith(revealed),
    );
  });
});
