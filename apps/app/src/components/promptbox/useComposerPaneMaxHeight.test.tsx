// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect, useRef } from "react";
import {
  COMPACT_POINTER_COARSE_QUERY,
  TOUCH_INPUT_QUERY,
} from "@bb/shared-ui/hooks/use-pointer-coarse";
import { registerPaneComposerFocus } from "@/lib/pane-composer-focus";
import { useComposerPaneMaxHeight } from "./useComposerPaneMaxHeight";

const scrollMocks = vi.hoisted(() => ({
  scrollElement: null as HTMLElement | null,
}));

vi.mock("@/components/ui/bottom-anchored-scroll-body", () => ({
  useBottomAnchoredScroll: () => ({
    getScrollElement: () => scrollMocks.scrollElement,
  }),
}));

afterEach(() => {
  cleanup();
  scrollMocks.scrollElement = null;
  vi.restoreAllMocks();
});

type Screen = "phone" | "wide-touch" | "desktop";

const MATCHING_QUERIES: Record<Screen, readonly string[]> = {
  phone: [TOUCH_INPUT_QUERY, COMPACT_POINTER_COARSE_QUERY],
  "wide-touch": [TOUCH_INPUT_QUERY],
  desktop: [],
};

function mockScreen(screenKind: Screen) {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: MATCHING_QUERIES[screenKind].includes(query),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as MediaQueryList,
  );
}

function mockPaneGeometry({
  viewportHeight,
  paneHeight,
  composerHeight,
}: {
  viewportHeight: number;
  paneHeight: number;
  composerHeight: number;
}) {
  const viewport = document.createElement("div");
  Object.defineProperty(viewport, "clientHeight", { value: viewportHeight });
  scrollMocks.scrollElement = viewport;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === "pane") {
        return new DOMRect(0, 0, 393, paneHeight);
      }
      if (this.dataset.testid === "composer-root") {
        return new DOMRect(0, 0, 393, composerHeight);
      }
      return new DOMRect();
    },
  );
}

function ComposerRoot() {
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => registerPaneComposerFocus(rootRef.current!, () => false),
    [],
  );
  return <div ref={rootRef} data-testid="composer-root" />;
}

function PaneHarness() {
  const shellRef = useRef<HTMLDivElement>(null);
  const maxHeight = useComposerPaneMaxHeight(shellRef);
  return (
    <div data-testid="pane">
      <div ref={shellRef} data-max-height={maxHeight} data-testid="shell">
        <ComposerRoot />
      </div>
    </div>
  );
}

describe("useComposerPaneMaxHeight", () => {
  it("shrinks the composer by what the pane overflows the timeline viewport on a phone", async () => {
    mockScreen("phone");
    mockPaneGeometry({
      viewportHeight: 252,
      paneHeight: 324,
      composerHeight: 158,
    });

    render(<PaneHarness />);

    await waitFor(() =>
      expect(screen.getByTestId("shell").dataset.maxHeight).toBe("86"),
    );
  });

  it("caps the composer on a wide touch screen, where the keyboard shortens the pane too", async () => {
    mockScreen("wide-touch");
    mockPaneGeometry({
      viewportHeight: 157,
      paneHeight: 183,
      composerHeight: 159,
    });

    render(<PaneHarness />);

    await waitFor(() =>
      expect(screen.getByTestId("shell").dataset.maxHeight).toBe("133"),
    );
  });

  it("leaves room to grow when the pane already fits", async () => {
    mockScreen("phone");
    mockPaneGeometry({
      viewportHeight: 468,
      paneHeight: 300,
      composerHeight: 120,
    });

    render(<PaneHarness />);

    await waitFor(() =>
      expect(screen.getByTestId("shell").dataset.maxHeight).toBe("288"),
    );
  });

  it("never caps the composer on desktop", async () => {
    mockScreen("desktop");
    mockPaneGeometry({
      viewportHeight: 252,
      paneHeight: 324,
      composerHeight: 158,
    });

    render(<PaneHarness />);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId("shell").dataset.maxHeight).toBeUndefined();
  });
});
