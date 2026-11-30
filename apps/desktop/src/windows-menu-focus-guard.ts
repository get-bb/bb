import type { WebContents } from "electron";

export function registerWindowsMenuFocusGuard(webContents: WebContents): void {
  webContents.on("before-input-event", (event, input) => {
    if (
      input.type === "keyDown" &&
      input.key === "Alt" &&
      input.shift &&
      !input.control &&
      !input.meta
    ) {
      event.preventDefault();
    }
  });
}
