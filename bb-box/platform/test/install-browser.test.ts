/**
 * What an open shell sees as apps are installed, replaced and removed (docs/installing-apps.md,
 * "What open pages see"), in Chromium: the rail gains, renames and loses apps without a reload;
 * a frame of an app whose live version changed is loaded again; a frame of a removed app is
 * closed and the workspace's first page shown; every other frame is told `apis`.
 */
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, describe, expect, test } from "vitest";
import { appArchive } from "./archives.ts";
import { engines } from "./engines.ts";
import { appsDir, cleanUp, fixture, withTwo } from "./platform.ts";

afterAll(cleanUp);

const notes = (version: string) =>
  appArchive({
    id: "notes",
    name: "Notes",
    version,
    api: { name: "test.bb.notes", operations: ["hello"] },
  });

const rail = (page: Page) => page.getByRole("navigation", { name: "Apps" });
describe.runIf(engines.includes("chromium"))("an open shell", () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await browser?.close();
  });

  test("follows installs, replacements and removals without a reload", async () => {
    // Watcher uses notes' API, which nothing serves yet: it comes with bb box, unchecked.
    const { platform, ada } = await withTwo({
      apps: appsDir(fixture("apps", "drawn"), fixture("installs", "watcher")),
    });
    browser = await chromium.launch();
    const context = await browser.newContext();
    await context.addCookies(
      [...ada.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${platform.url}/a/watcher/`);
    // A mark on the shell's page: a reload would lose it.
    await page.evaluate(() => {
      (window as unknown as { mark: number }).mark = 1;
    });
    const watcher = page.frameLocator("iframe.app-frame");
    await watcher.getByText("init: none").waitFor();
    await rail(page).getByRole("link", { name: "Watcher" }).waitFor();

    // Installed: the rail gains it, and the open frame of another app is told the APIs.
    expect((await ada.call("POST", "/shell/apps", notes("1"))).status).toBe(
      200,
    );
    await rail(page)
      .getByRole("link", { name: "Notes", exact: true })
      .waitFor();
    await watcher.getByText("apis: test.bb.notes").waitFor();
    expect(await watcher.locator("li").allTextContents()).toEqual([
      "init: none",
      "apis: test.bb.notes",
    ]);

    // Its frame open, a new version loads it again, where it was.
    await rail(page).getByRole("link", { name: "Notes", exact: true }).click();
    const frame = page.frameLocator("iframe.app-frame");
    await frame.getByRole("heading", { name: "Notes 1" }).waitFor();
    expect((await ada.call("POST", "/shell/apps", notes("2"))).status).toBe(
      200,
    );
    await frame.getByRole("heading", { name: "Notes 2" }).waitFor();
    expect(new URL(page.url()).pathname).toBe("/a/notes/");

    // Renamed: a new version of an app that came with bb box, by another name.
    expect(
      (
        await ada.call(
          "POST",
          "/shell/apps",
          appArchive({ id: "drawn", name: "Drawn again", version: "2" }),
        )
      ).status,
    ).toBe(200);
    await rail(page).getByRole("link", { name: "Drawn again" }).waitFor();

    // Removed, with Watcher, which uses its API: the frame is closed and the first page shown.
    const removed = await ada.call("DELETE", "/shell/apps/notes", {
      with: ["watcher"],
    });
    expect(removed.status).toBe(200);
    await page.waitForURL((url) => url.pathname === "/a/drawn/");
    await page
      .frameLocator("iframe.app-frame")
      .getByRole("heading", { name: "Drawn again 2" })
      .waitFor();
    await rail(page)
      .getByRole("link", { name: "Notes", exact: true })
      .waitFor({ state: "detached" });
    await rail(page)
      .getByRole("link", { name: "Watcher" })
      .waitFor({ state: "detached" });
    expect(
      await page.evaluate(() => (window as unknown as { mark?: number }).mark),
    ).toBe(1);
  });
});
