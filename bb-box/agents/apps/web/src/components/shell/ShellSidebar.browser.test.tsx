import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";

import { render } from "../../../test/render";
import { AppSidebarProvider, useAppSidebar } from "./appSidebar";
import { ShellSidebar } from "./ShellSidebar";

function Opener() {
  const { setOpenMobile } = useAppSidebar();
  return (
    <button type="button" onClick={() => setOpenMobile(true)}>
      Open
    </button>
  );
}

it("on a phone, Escape closes the thread list's drawer", async () => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 844);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(before.width, before.height),
  };
  await using screen = await render(
    <AppSidebarProvider>
      <Opener />
      <ShellSidebar label="Inbox" minWidth={200} maxWidth={400} animate={false}>
        <a href="#one">A thread</a>
      </ShellSidebar>
    </AppSidebarProvider>,
  );
  await screen.getByRole("button", { name: "Open" }).click();
  const nav = screen.getByRole("navigation", { name: "Inbox" });
  await expect.element(nav).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(nav).not.toBeInTheDocument();
});
