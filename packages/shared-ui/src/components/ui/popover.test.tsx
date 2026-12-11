// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "./hooks/use-compact-viewport";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const WINDOW_HEIGHT_CAP =
  "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))]";

function renderPopover(className?: string, isCompactViewport = false) {
  render(
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <Popover defaultOpen>
        <PopoverTrigger>Notifications</PopoverTrigger>
        <PopoverContent aria-label="Long list" className={className}>
          {Array.from({ length: 60 }, (_, index) => (
            <p key={index}>{"Row " + index}</p>
          ))}
        </PopoverContent>
      </Popover>
    </CompactViewportOverrideProvider>,
  );
}

afterEach(cleanup);

describe("PopoverContent", () => {
  it("stops a long popover at the window edge and scrolls it", () => {
    renderPopover();

    const popover = screen.getByRole("dialog", { name: "Long list" });
    expect(popover.className).toContain(WINDOW_HEIGHT_CAP);
    expect(popover.className).toContain("overflow-y-auto");
    expect(popover.className).toContain("overscroll-contain");
  });

  it("keeps a caller's own height and inner scroll area so the popover does not scroll twice", () => {
    renderPopover("flex max-h-72 flex-col overflow-hidden");

    const popover = screen.getByRole("dialog", { name: "Long list" });
    expect(popover.className).toContain("max-h-72");
    expect(popover.className).toContain("overflow-hidden");
    expect(popover.className).not.toContain(WINDOW_HEIGHT_CAP);
    expect(popover.className).not.toContain("overflow-y-auto");
  });

  it("lets a caller keep content that draws outside the box, such as a card shadow", () => {
    renderPopover("overflow-visible");

    const popover = screen.getByRole("dialog", { name: "Long list" });
    expect(popover.className).toContain("overflow-visible");
    expect(popover.className).not.toContain("overflow-y-auto");
    expect(popover.className).not.toContain("overflow-x-hidden");
  });

  it("leaves the phone drawer's own scrolling alone", async () => {
    renderPopover(undefined, true);

    const list = (await screen.findByText("Row 0")).parentElement;
    expect(list?.className).toContain("overflow-y-auto");
    expect(list?.className).not.toContain(WINDOW_HEIGHT_CAP);
  });
});
