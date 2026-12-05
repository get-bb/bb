// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "./resizable";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderGroup(orientation: "horizontal" | "vertical") {
  return render(
    <ResizablePanelGroup orientation={orientation} className="custom-group">
      <ResizablePanel defaultSize="30">Left</ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel defaultSize="70">Right</ResizablePanel>
    </ResizablePanelGroup>,
  );
}

describe("ResizablePanelGroup", () => {
  it("lays a horizontal group out as a row with a vertical handle", () => {
    const { container } = renderGroup("horizontal");
    const group = container.querySelector<HTMLElement>("[data-group]");
    expect(group?.className).toContain("custom-group");
    expect(group?.style.flexDirection).toBe("row");
    const handle = screen.getByRole("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.querySelector("div")).not.toBeNull();
    expect(screen.getByText("Left")).toBeDefined();
    expect(screen.getByText("Right")).toBeDefined();
  });

  it("stacks a vertical group with a horizontal handle the styles rotate", () => {
    const { container } = renderGroup("vertical");
    const group = container.querySelector<HTMLElement>("[data-group]");
    expect(group?.style.flexDirection).toBe("column");
    const handle = screen.getByRole("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    expect(handle.className).toContain("aria-[orientation=horizontal]:h-px");
  });

  it("clips panel content instead of scrolling it unless the panel asks to scroll", () => {
    render(
      <ResizablePanelGroup orientation="horizontal">
        <ResizablePanel defaultSize="30">Clipped</ResizablePanel>
        <ResizableHandle />
        <ResizablePanel defaultSize="70" style={{ overflow: "auto" }}>
          Scrolling
        </ResizablePanel>
      </ResizablePanelGroup>,
    );

    expect(screen.getByText("Clipped").style.overflow).toBe("hidden");
    expect(screen.getByText("Scrolling").style.overflow).toBe("auto");
  });
});
