// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./context-menu";

afterEach(() => {
  cleanup();
});

it("stops a long context menu at the window edge and scrolls it instead of clipping the lower items", () => {
  render(
    <ContextMenu modal={false}>
      <ContextMenuTrigger>Task</ContextMenuTrigger>
      <ContextMenuContent aria-label="Move to project">
        {Array.from({ length: 40 }, (_, index) => (
          <ContextMenuItem key={index}>{`Project ${index}`}</ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>,
  );

  fireEvent.contextMenu(screen.getByText("Task"));

  const menu = screen.getByRole("menu", { name: "Move to project" });
  expect(menu.className).toContain(
    "max-h-[min(var(--radix-context-menu-content-available-height),calc(100dvh-0.5rem))]",
  );
  expect(menu.className).toContain("overflow-y-auto");
  expect(menu.className).not.toContain("overflow-hidden");
});
