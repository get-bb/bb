// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@bb/shared-ui/hooks/use-compact-viewport";
import { CompactSecondaryPanelShelf } from "@/components/secondary-panel/CompactSecondaryPanelShelf";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "./sidebar";

const mobileImport = vi.hoisted(() => {
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { gate, finish: () => finish() };
});

vi.mock("@/lib/define-split", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/define-split")>()),
  loadWithDownloadRetries: <T,>(load: () => Promise<T>) =>
    mobileImport.gate.then(load),
}));

afterEach(cleanup);

function Page() {
  const [panelOpen, setPanelOpen] = useState(false);
  return (
    <CompactViewportOverrideProvider isCompactViewport>
      <SidebarProvider>
        <Sidebar>Sidebar content</Sidebar>
        <SidebarInset>
          <SidebarTrigger />
        </SidebarInset>
        <CompactSecondaryPanelShelf
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          onOpen={() => setPanelOpen(true)}
          srLabel="Right panel"
        >
          <div />
        </CompactSecondaryPanelShelf>
        <button type="button" onClick={() => setPanelOpen(true)}>
          Open panel
        </button>
      </SidebarProvider>
    </CompactViewportOverrideProvider>
  );
}

it("drops an open tapped before the drawer loads once the right panel takes the page", async () => {
  render(<Page />);
  const inset = document.querySelector<HTMLElement>('[data-sidebar="inset"]');
  const shelf = screen.getByTestId("secondary-panel-shelf");

  fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
  fireEvent.click(screen.getByRole("button", { name: "Open panel" }));
  expect(shelf.dataset.state).toBe("full");
  expect(document.querySelector('[data-sidebar="panel"]')).toBeNull();

  mobileImport.finish();
  await waitFor(() =>
    expect(document.querySelector('[data-sidebar="panel"]')).not.toBeNull(),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });

  expect(document.querySelector('[data-sidebar="panel"]')).not.toBeNull();
  expect(
    document
      .querySelector('[data-sidebar="panel"]')
      ?.getAttribute("data-state"),
  ).not.toBe("open");
  expect(inset?.style.translate).toBe("");
  expect(shelf.dataset.state).toBe("full");
});
