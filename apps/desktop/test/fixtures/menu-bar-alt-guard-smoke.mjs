import { setTimeout as sleep } from "node:timers/promises";
import { app, BrowserWindow, Menu } from "electron";
import { guardMenuBarAgainstShiftAlt } from "../../src/menu-bar-alt-guard.ts";

const MENU_BAR_OPEN_TIMEOUT_MS = 1_000;

app.on("window-all-closed", () => {});

const altPress = [
  { type: "keyDown", keyCode: "Alt", modifiers: ["alt"] },
  { type: "keyUp", keyCode: "Alt" },
];
const shiftAltPress = [
  { type: "keyDown", keyCode: "Shift", modifiers: ["shift"] },
  { type: "keyDown", keyCode: "Alt", modifiers: ["alt", "shift"] },
  { type: "keyUp", keyCode: "Alt", modifiers: ["shift"] },
  { type: "keyUp", keyCode: "Shift" },
];

async function menuBarOpensAfter(events, guarded) {
  const window = new BrowserWindow({ autoHideMenuBar: true, show: false });
  try {
    window.setMenu(
      Menu.buildFromTemplate([
        { label: "File", submenu: [{ label: "Close", role: "close" }] },
      ]),
    );
    if (guarded) {
      guardMenuBarAgainstShiftAlt(window.webContents);
    }
    await window.loadURL("data:text/html,%3Ctextarea%20autofocus%3E");
    for (const event of events) {
      window.webContents.sendInputEvent(event);
    }
    const deadline = Date.now() + MENU_BAR_OPEN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (window.isMenuBarVisible()) {
        return true;
      }
      await sleep(20);
    }
    return false;
  } finally {
    window.destroy();
  }
}

async function run() {
  const results = {
    unguardedShiftAlt: await menuBarOpensAfter(shiftAltPress, false),
    guardedShiftAlt: await menuBarOpensAfter(shiftAltPress, true),
    guardedAlt: await menuBarOpensAfter(altPress, true),
  };
  process.stdout.write(`${JSON.stringify(results)}\n`, () => app.exit(0));
}

app
  .whenReady()
  .then(run)
  .catch((error) => {
    process.stderr.write(`${String(error.stack ?? error)}\n`, () =>
      app.exit(1),
    );
  });
