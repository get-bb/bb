import { lazyWithPreload } from "../lib/lazyWithPreload";

// do-code: the terminal emulator (ghostty) loads when a terminal first opens, or ahead of that on
// intent or once the page has settled (preloadThreadTerminal), not with the page.
export const ThreadTerminalDrawer = lazyWithPreload(
  () => import("./ThreadTerminalDrawer"),
);

export function preloadThreadTerminal(): void {
  void ThreadTerminalDrawer.preload().catch(() => undefined);
}
