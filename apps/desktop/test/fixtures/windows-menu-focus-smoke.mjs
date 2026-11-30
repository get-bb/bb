import assert from "node:assert/strict";
import { app, BrowserWindow, Menu } from "electron";
import { registerWindowsMenuFocusGuard } from "../../src/windows-menu-focus-guard.ts";

app.setPath("userData", process.argv[2]);
app.on("window-all-closed", () => {});

const altDown = { type: "keyDown", keyCode: "Alt", modifiers: ["alt"] };
const altUp = { type: "keyUp", keyCode: "Alt" };
const shiftDown = { type: "keyDown", keyCode: "Shift", modifiers: ["shift"] };
const shiftUp = { type: "keyUp", keyCode: "Shift" };
const shiftAltDown = { ...altDown, modifiers: ["alt", "shift"] };
const shiftAltUp = { ...altUp, modifiers: ["shift"] };

async function showsMenu(events) {
  const window = new BrowserWindow({
    autoHideMenuBar: true,
    show: false,
  });
  try {
    window.setMenu(
      Menu.buildFromTemplate([
        { label: "File", submenu: [{ label: "Close", role: "close" }] },
      ]),
    );
    registerWindowsMenuFocusGuard(window.webContents);
    await window.loadURL("data:text/html,%3Cinput%20autofocus%3E");
    for (const event of events) {
      window.webContents.sendInputEvent(event);
      await window.webContents.executeJavaScript("void 0");
    }
    return window.isMenuBarVisible();
  } finally {
    window.destroy();
  }
}

async function run() {
  const shiftThenAlt = [shiftDown, shiftAltDown, shiftAltUp, shiftUp];
  assert.equal(await showsMenu(shiftThenAlt), false, "Shift then Alt");
  assert.equal(
    await showsMenu([
      altDown,
      { ...shiftDown, modifiers: ["alt", "shift"] },
      { ...shiftUp, modifiers: ["alt"] },
      altUp,
    ]),
    false,
    "Alt then Shift",
  );
  assert.equal(
    await showsMenu([
      shiftDown,
      shiftAltDown,
      { ...shiftUp, modifiers: ["alt"] },
      altUp,
    ]),
    false,
    "Shift then Alt, releasing Shift first",
  );
  assert.equal(await showsMenu([altDown, altUp]), true, "standalone Alt");
  process.stdout.write("Windows native menu checks passed\n", () =>
    app.exit(0),
  );
}

app
  .whenReady()
  .then(run)
  .catch((error) => {
    process.stderr.write(String(error.stack ?? error) + "\n", () =>
      app.exit(1),
    );
  });
