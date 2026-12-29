// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backgroundCommandRow,
  backgroundScriptRow,
} from "@/test/fixtures/thread-timeline-rows";
import type { TimelineWorkflowWorkRow } from "@bb/server-contract";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { ThreadBackgroundCommandsCard } from "./ThreadBackgroundCommandsCard";

let resizeObserverCallback: ResizeObserverCallback | null = null;
let resizeObserver: TestResizeObserver | null = null;

class TestResizeObserver implements ResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    resizeObserverCallback = callback;
    resizeObserver = this;
  }

  observe() {}
  unobserve() {}
  disconnect() {}
}

function reportCardWidth(target: Element, width: number): void {
  if (!resizeObserverCallback || !resizeObserver) {
    throw new Error("Expected the background card to observe its width.");
  }
  const callback = resizeObserverCallback;
  const observer = resizeObserver;
  const size: ResizeObserverSize = { inlineSize: width, blockSize: 32 };
  const entry: ResizeObserverEntry = {
    target,
    contentRect: new DOMRect(0, 0, width, 32),
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
  act(() => callback([entry], observer));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resizeObserverCallback = null;
  resizeObserver = null;
});

function scriptRow(
  args: Parameters<typeof backgroundScriptRow>[0] = {},
): TimelineWorkflowWorkRow {
  return backgroundScriptRow({
    startedAt: 1,
    status: "pending",
    taskStatus: "running",
    stoppable: true,
    ...args,
  });
}

describe("ThreadBackgroundCommandsCard", () => {
  it("names a background script as one, on one line with its Stop until it is opened", () => {
    const onStop = vi.fn();
    const onToggle = vi.fn();
    const row = scriptRow({
      script: {
        jobId: "j_42",
        startedAt: null,
        currentCall: 'bash {"command":"pnpm test"}',
        lastNotice: "half way",
        outputTail: "83 passed, 1 failed\n",
        outputBytes: 20,
        result: null,
      },
    });
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[row]}
          isExpanded={false}
          onToggle={onToggle}
          onStop={onStop}
        />
      </CompactViewportOverrideProvider>,
    );

    expect(
      screen.getByRole("region", { name: "Background scripts" }),
    ).not.toBeNull();
    const toggle = screen.getByRole("button", {
      name: "Running 1 background script: Running the integration suite",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Stop background script: Running the integration suite",
      }),
    );
    expect(onStop).toHaveBeenCalledWith(row);
    expect(onToggle).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("shows what an opened background script waits for, said and printed, and stops it", () => {
    const onStop = vi.fn();
    const row = scriptRow({
      script: {
        jobId: "j_42",
        startedAt: null,
        currentCall: 'bash {"command":"pnpm test"}',
        lastNotice: "half way",
        outputTail: "83 passed, 1 failed\n",
        outputBytes: 20,
        result: null,
      },
    });
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[row]}
          isExpanded
          onToggle={() => {}}
          onStop={onStop}
        />
      </CompactViewportOverrideProvider>,
    );

    const details = screen.getByLabelText(
      "What Running the integration suite is doing",
    );
    expect(details.textContent).toContain(
      'Waiting forbash {"command":"pnpm test"}',
    );
    expect(details.textContent).toContain("Saidhalf way");
    expect(
      screen.getByLabelText("Output of Running the integration suite")
        .textContent,
    ).toBe("83 passed, 1 failed\n");
    expect(details.textContent).not.toContain("Nothing printed yet");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Stop background script: Running the integration suite",
      }),
    );
    expect(onStop).toHaveBeenCalledWith(row);
  });

  it("says that a background script printed nothing yet, and gives a command no details", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={[
            scriptRow({ id: "script", description: "Waiting for the deploy" }),
            backgroundCommandRow({
              id: "command",
              description: "Run the dev server",
              startedAt: 1,
              status: "pending",
              taskStatus: "running",
            }),
          ]}
          isExpanded
          onToggle={() => {}}
          onStop={() => {}}
        />
      </CompactViewportOverrideProvider>,
    );

    expect(
      screen.getByRole("region", { name: "Background activity" }),
    ).not.toBeNull();
    expect(
      screen.getByLabelText("What Waiting for the deploy is doing").textContent,
    ).toBe("Nothing printed yet");
    expect(
      screen.queryByLabelText("What Run the dev server is doing"),
    ).toBeNull();
  });

  it("shows row icons only when the card mixes kinds", () => {
    const command = backgroundCommandRow({
      id: "command",
      description: "Run the dev server",
      startedAt: 1,
      status: "pending",
      taskStatus: "running",
    });
    const rowIconCount = (commands: TimelineWorkflowWorkRow[]) => {
      const { unmount } = render(
        <CompactViewportOverrideProvider isCompactViewport={false}>
          <ThreadBackgroundCommandsCard
            commands={commands}
            isExpanded
            onToggle={() => {}}
            onStop={() => {}}
          />
        </CompactViewportOverrideProvider>,
      );
      const count = commands.filter(
        (row) =>
          screen
            .getByTitle(row.description)
            .parentElement?.parentElement?.querySelector(
              ":scope > span:first-child svg",
            ) != null,
      ).length;
      unmount();
      return count;
    };

    expect(
      rowIconCount([
        command,
        { ...command, id: "other", description: "Watch tests" },
      ]),
    ).toBe(0);
    expect(rowIconCount([scriptRow({ id: "script" }), command])).toBe(2);
  });

  it("opens a truncated title and the call it waits for to their full text", () => {
    const row = scriptRow({
      script: {
        jobId: "j_42",
        startedAt: null,
        currentCall: 'bash {"command":"pnpm test"}',
        lastNotice: null,
        outputTail: null,
        outputBytes: 0,
        result: null,
      },
    });
    render(
      <ThreadBackgroundCommandsCard
        commands={[row]}
        isExpanded
        onToggle={() => {}}
        onStop={() => {}}
      />,
    );

    for (const name of [row.description, 'bash {"command":"pnpm test"}']) {
      const text = screen.getByRole("button", { name });
      expect(text.className).toContain("truncate");
      fireEvent.click(text);
      expect(text.getAttribute("aria-expanded")).toBe("true");
      expect(text.className).not.toContain("truncate");
    }
  });

  it("uses the card width when a narrow composer sits in a wide viewport, even when the first command starts after mount", () => {
    const description = "Poll all CI runs for batching head until completion";
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    const renderCard = (commands: TimelineWorkflowWorkRow[]) => (
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ThreadBackgroundCommandsCard
          commands={commands}
          isExpanded={false}
          onToggle={() => {}}
          onStop={() => {}}
        />
      </CompactViewportOverrideProvider>
    );
    const { rerender } = render(renderCard([]));
    rerender(
      renderCard([
        backgroundCommandRow({
          description,
          startedAt: 1,
          status: "pending",
          taskStatus: "running",
        }),
      ]),
    );

    const card = screen.getByRole("region", { name: "Background commands" });
    expect(screen.queryByRole("button")).toBeNull();

    reportCardWidth(card, 320);

    expect(
      screen.getByRole("button", { name: "Running 1 background command" }),
    ).not.toBeNull();
  });
});
