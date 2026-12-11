// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { conversationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import { TimelineImageGallery } from "./TimelineImageGallery";
import { stubResizeObserverDeliveries } from "@/test/resize-observer-deliveries";

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderTimeline(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(children, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });
}

function lightboxImage() {
  return within(screen.getByRole("dialog")).getByRole("img");
}

it("stops at each end of the loaded page without fetching older history, preserving duplicate URLs", () => {
  const history = vi.spyOn(sdk.threads, "timeline");
  renderTimeline(
    <>
      <MarkdownPreview content="![Outside](https://example.com/outside.png)" />
      <ThreadTimelineRows
        incomingMessageDisplay="full"
        threadId="thread-1"
        threadRuntimeDisplayStatus="idle"
        hasOlderTimelineRows
        timelineRows={[
          conversationRow({
            id: "earlier",
            text: "![Earlier](https://example.com/a.png)",
            sourceSeqStart: 1,
          }),
          conversationRow({
            id: "recent",
            text: "![Inline](https://example.com/b.png)\n\n| Preview |\n| --- |\n| ![Table](https://example.com/a.png) |",
            sourceSeqStart: 10,
          }),
        ]}
      />
    </>,
  );
  fireEvent.click(screen.getByRole("img", { name: "Table" }));
  expect(screen.getByRole("status").textContent).toBe("3 / 3");
  expect(
    screen.getByRole("button", { name: "Next image" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(lightboxImage().getAttribute("alt")).toBe("Table");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(lightboxImage().getAttribute("alt")).toBe("Inline");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(lightboxImage().getAttribute("alt")).toBe("Earlier");
  expect(
    screen
      .getByRole("button", { name: "Previous image" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Previous image" }));
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(lightboxImage().getAttribute("alt")).toBe("Earlier");
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Inline");
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Table");
  expect(history).not.toHaveBeenCalled();
});

it("uses rendered footnote order and excludes unused definitions", () => {
  render(
    <TimelineImageGallery>
      <MarkdownPreview
        content={
          "See note[^n].\n\n[^unused]: ![Unused](https://example.com/u.png)\n\n[^n]: ![Footnote](https://example.com/f.png)\n\n![Inline](https://example.com/i.png)"
        }
      />
    </TimelineImageGallery>,
  );
  fireEvent.click(screen.getByRole("img", { name: "Inline" }));
  expect(screen.getByRole("status").textContent).toBe("1 / 2");
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Footnote");
});

it("preserves occurrence identity as streaming images settle into cached blocks", async () => {
  const { rerender } = renderTimeline(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="active"
      timelineRows={[
        conversationRow({
          id: "streaming",
          text: "![A](https://example.com/a.png)\n\n![B](https://example.com/a.png)\nStill streaming",
        }),
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("img", { name: "B" }));
  expect(screen.getByRole("status").textContent).toBe("2 / 2");
  rerender(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="active"
      timelineRows={[
        conversationRow({
          id: "streaming",
          sourceSeqEnd: 2,
          text: "![A](https://example.com/a.png)\n\n![B](https://example.com/a.png)\n\n![C](https://example.com/c.png)\nStill streaming",
        }),
      ]}
    />,
  );
  await waitFor(() => {
    expect(screen.getByRole("status").textContent).toBe("2 / 3");
  });
  rerender(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="idle"
      timelineRows={[
        conversationRow({
          id: "streaming",
          sourceSeqEnd: 3,
          text: "![A](https://example.com/a.png)\n\n![B](https://example.com/a.png)\n\n![C](https://example.com/c.png)\nFinished",
        }),
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Previous image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("A");
});

it("preserves identical inline and footnote occurrences when normalized streaming content settles", async () => {
  const text =
    "---\ntitle: Images\n---\n\n$$ x\n y $$\n\nSee[^n].\n\n[^n]: ![Same](https://example.com/same.png)\n\n![Same](https://example.com/same.png)\n";
  const timeline = (status: "active" | "idle") => (
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus={status}
      timelineRows={[conversationRow({ id: "streaming", text })]}
    />
  );
  const { container, rerender } = renderTimeline(timeline("active"));
  const occurrenceOffsets = () =>
    Array.from(
      container.querySelectorAll("img[data-markdown-image]"),
      (image) => image.getAttribute("data-markdown-image-offset"),
    );
  const streamedOffsets = occurrenceOffsets();
  fireEvent.click(screen.getAllByRole("img", { name: "Same" })[1]!);
  expect(screen.getByRole("status").textContent).toBe("2 / 2");
  rerender(timeline("idle"));
  expect(occurrenceOffsets()).toEqual(streamedOffsets);
  await waitFor(() => {
    expect(screen.getByRole("status").textContent).toBe("2 / 2");
  });
  expect(
    screen.getByRole("button", { name: "Next image" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Previous image" }));
  expect(screen.getByRole("status").textContent).toBe("1 / 2");
  expect(
    screen
      .getByRole("button", { name: "Previous image" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it("includes lazy turn details only while expanded, including during the collapse transition", async () => {
  vi.spyOn(sdk.threads, "timelineTurnSummaryDetails").mockResolvedValue({
    rows: [
      conversationRow({
        id: "nested",
        text: "![Nested](https://example.com/n.png)",
        sourceSeqStart: 11,
      }),
    ],
    olderCursor: null,
  });
  const { container } = renderTimeline(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="idle"
      timelineRows={[
        turnRow({
          id: "completed-turn",
          sourceSeqStart: 10,
          sourceSeqEnd: 12,
          children: null,
        }),
        conversationRow({
          id: "final",
          text: "![Final](https://example.com/f.png)",
          sourceSeqStart: 13,
        }),
      ]}
    />,
  );
  const turn = container.querySelector(
    '[data-timeline-row-id="completed-turn"]',
  );
  const toggle = turn?.querySelector("button[aria-expanded]");
  if (!(toggle instanceof HTMLButtonElement)) {
    throw new Error("Missing turn toggle");
  }
  if (toggle.getAttribute("aria-expanded") === "true") fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("img", { name: "Final" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole("img", { name: "Nested" }));
  expect(screen.getByRole("status").textContent).toBe("1 / 2");
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Final");
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole("img", { name: "Final" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
  await waitFor(() =>
    expect(screen.queryByRole("img", { name: "Nested" })).toBeNull(),
  );
});

it("never includes images suppressed in ordinary worker messages", () => {
  renderTimeline(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="idle"
      timelineRows={[
        conversationRow({
          id: "worker-message",
          role: "user",
          initiator: "agent",
          senderThreadId: "worker",
          text: "![Suppressed](https://example.com/private.png)",
          sourceSeqStart: 1,
        }),
        conversationRow({
          id: "visible",
          text: "![Visible](https://example.com/visible.png)",
          sourceSeqStart: 2,
        }),
      ]}
    />,
  );
  expect(screen.queryByRole("img", { name: "Suppressed" })).toBeNull();
  fireEvent.click(screen.getByRole("img", { name: "Visible" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Visible");
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
});

function galleryContent({ hidden = false, removed = false, extra = false }) {
  return (
    <TimelineImageGallery>
      <div data-timeline-row-id="earlier" hidden={hidden}>
        <MarkdownPreview content="![Earlier](https://example.com/earlier.png)" />
      </div>
      {removed ? null : (
        <div data-timeline-row-id="selected" hidden={hidden}>
          <MarkdownPreview content="![Selected](https://example.com/selected.png)" />
        </div>
      )}
      <div data-timeline-row-id="later">
        <MarkdownPreview content="![Later](https://example.com/later.png)" />
      </div>
      {extra ? (
        <div data-timeline-row-id="new">
          <MarkdownPreview content="![New](https://example.com/new.png)" />
        </div>
      ) : null}
    </TimelineImageGallery>
  );
}

it("retains only the displayed image after hiding and removing its source", async () => {
  const { rerender } = render(galleryContent({}));
  fireEvent.click(screen.getByRole("img", { name: "Selected" }));
  rerender(galleryContent({ hidden: true }));
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe("1 / 2"),
  );
  expect(lightboxImage().getAttribute("alt")).toBe("Selected");
  rerender(galleryContent({ hidden: true, removed: true }));
  expect(lightboxImage().getAttribute("src")).toBe(
    "https://example.com/selected.png",
  );
  fireEvent.click(screen.getByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Later");
  expect(screen.queryByRole("button", { name: "Previous image" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(screen.getByRole("img", { name: "Later" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
});

it("keeps the selected image source until close even when no eligible images remain", async () => {
  const { rerender } = render(
    <TimelineImageGallery>
      <MarkdownPreview content="![Selected](https://example.com/selected.png)" />
    </TimelineImageGallery>,
  );
  fireEvent.click(screen.getByRole("img", { name: "Selected" }));
  rerender(
    <TimelineImageGallery>
      <div hidden>
        <MarkdownPreview content="![Changed](https://example.com/changed.png)" />
      </div>
    </TimelineImageGallery>,
  );
  await waitFor(() =>
    expect(lightboxImage().getAttribute("alt")).toBe("Selected"),
  );
  expect(lightboxImage().getAttribute("src")).toBe(
    "https://example.com/selected.png",
  );
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("enables navigation when a second image arrives without reopening", async () => {
  const { rerender } = render(galleryContent({ hidden: true, removed: true }));
  fireEvent.click(screen.getByRole("img", { name: "Later" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
  rerender(galleryContent({ hidden: true, removed: true, extra: true }));
  fireEvent.click(await screen.findByRole("button", { name: "Next image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("New");
  expect(screen.getByRole("status").textContent).toBe("2 / 2");
});

it("excludes clipped user-message images until expanded", () => {
  const deliverResizes = stubResizeObserverDeliveries();
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this instanceof HTMLImageElement && this.alt === "Clipped") {
        return new DOMRect(0, 300, 100, 100);
      }
      return new DOMRect(0, 0, 200, 200);
    },
  );
  renderTimeline(
    <ThreadTimelineRows
      incomingMessageDisplay="full"
      threadId="thread-1"
      threadRuntimeDisplayStatus="idle"
      timelineRows={[
        conversationRow({
          id: "user",
          role: "user",
          initiator: "user",
          text: `${"A line\n\n".repeat(20)}![Clipped](https://example.com/clipped.png)`,
          sourceSeqStart: 1,
        }),
        conversationRow({
          id: "assistant",
          text: "![Visible](https://example.com/visible.png)",
          sourceSeqStart: 2,
        }),
      ]}
    />,
  );
  deliverResizes();
  fireEvent.click(screen.getByRole("img", { name: "Visible" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  fireEvent.click(screen.getByRole("img", { name: "Visible" }));
  expect(screen.getByRole("status").textContent).toBe("2 / 2");
  fireEvent.click(screen.getByRole("button", { name: "Previous image" }));
  expect(lightboxImage().getAttribute("alt")).toBe("Clipped");
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Show less" }));
  fireEvent.click(screen.getByRole("img", { name: "Visible" }));
  expect(screen.queryByRole("button", { name: "Next image" })).toBeNull();
});
