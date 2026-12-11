// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarTrigger,
} from "./menubar";

afterEach(cleanup);

it("stops a long menubar menu at the window edge and scrolls it", () => {
  render(
    <Menubar>
      <MenubarMenu>
        <MenubarTrigger>File</MenubarTrigger>
        <MenubarContent>
          {Array.from({ length: 40 }, (_, index) => (
            <MenubarItem key={index}>{"Recent " + index}</MenubarItem>
          ))}
        </MenubarContent>
      </MenubarMenu>
    </Menubar>,
  );

  fireEvent.pointerDown(screen.getByText("File"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });

  const menu = screen.getByRole("menu", { name: "File" });
  expect(menu.className).toContain(
    "max-h-[min(var(--radix-menubar-content-available-height),calc(100dvh-0.5rem))]",
  );
  expect(menu.className).toContain("overflow-y-auto");
  expect(menu.className).not.toContain("overflow-hidden");
});
