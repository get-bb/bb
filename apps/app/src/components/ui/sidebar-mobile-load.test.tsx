// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "./sidebar";

const mobileImports = vi.hoisted(() => ({ count: 0 }));

vi.mock("./sidebar-mobile.js", async (importOriginal) => {
  mobileImports.count += 1;
  return importOriginal();
});

afterEach(cleanup);

function renderSidebar(isCompactViewport: boolean) {
  render(
    <CompactViewportOverrideProvider isCompactViewport={isCompactViewport}>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <SidebarTrigger />
        </SidebarInset>
      </SidebarProvider>
    </CompactViewportOverrideProvider>,
  );
}

it("never imports the compact drawer on desktop", async () => {
  renderSidebar(false);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mobileImports.count).toBe(0);
  expect(screen.queryByTestId("sidebar-mobile-backdrop")).toBeNull();
  expect(screen.getByText("Sidebar content")).toBeTruthy();
});

it("holds an open tapped before the drawer loads, then slides it open", async () => {
  renderSidebar(true);
  const inset = document.querySelector<HTMLElement>('[data-sidebar="inset"]');
  expect(document.querySelector('[data-sidebar="panel"]')).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));

  expect(inset?.style.translate).toBe("");
  await waitFor(() =>
    expect(
      document
        .querySelector('[data-sidebar="panel"]')
        ?.getAttribute("data-state"),
    ).toBe("open"),
  );
  expect(mobileImports.count).toBe(1);
  expect(
    document.querySelector('[data-sidebar="panel"]')?.getAttribute("role"),
  ).toBe("dialog");
});
