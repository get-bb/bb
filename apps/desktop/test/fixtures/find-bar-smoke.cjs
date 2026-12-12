const assert = require("node:assert/strict");
const { once } = require("node:events");
const { join } = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");

async function run() {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(__dirname, "../../dist/find-bar-preload.cjs"),
    },
  });
  const contents = window.webContents;
  await window.loadURL(process.env.BB_FIND_BAR_URL);
  await contents.insertText("cache");
  contents.send("bb-desktop:find-bar:result", {
    activeMatchOrdinal: 1,
    matches: 3,
  });

  for (const step of ["next", "previous"]) {
    const { x, y } = await contents.executeJavaScript(`
      (() => {
        const rect = document.querySelector('[data-step="${step}"]').getBoundingClientRect();
        return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
      })()
    `);
    const stepped = once(ipcMain, "bb-desktop:find-bar:step");
    for (const type of ["mouseDown", "mouseUp"]) {
      contents.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
    }
    const [, request] = await stepped;
    assert.equal(request.forward, step === "next");
    assert.equal(
      await contents.executeJavaScript("document.activeElement.id"),
      "bb-find-input",
    );
  }
  await contents.insertText(" key");
  assert.equal(
    await contents.executeJavaScript("document.querySelector('input').value"),
    "cache key",
  );
}

app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
