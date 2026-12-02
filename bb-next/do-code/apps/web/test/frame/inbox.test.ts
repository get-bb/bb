// Do Code's web app in bb next's frame, in Chromium, Firefox and WebKit, against a real platform
// started by the platform's own test harness. The app is installed frontend-only (its build, as
// `do-code`), with no backend: the Inbox's chrome must draw with the person the shell signed in,
// say honestly that Do Code's server cannot be reached, ask nothing of an old address, read no
// browser storage, and keep its place with the shell's address through Back, Forward and a
// reload. `pnpm --filter @do-code/web test:frame` (it builds the app first); screenshots with
// BB_NEXT_WEB_SHOTS=1 (Chromium) to /tmp/bbn-web-*.png.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Browser,
  BrowserContext,
  ConsoleMessage,
  Frame,
  FrameLocator,
  Page,
} from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";

import { engines, launch } from "../../../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  startPlatform,
  tempDir,
  type Running,
} from "../../../../../platform/test/platform.ts";

const dist = fileURLToPath(new URL("../../dist", import.meta.url));
/** One port of this checkout's (20290 to 20299 are this work's). */
const port = Number(process.env["DO_CODE_FRAME_PORT"] ?? 20290);
const shots = process.env["BB_NEXT_WEB_SHOTS"] === "1";

/** The app as the platform installs it: its manifest, and a copy of the build beside it. */
function doCodeApp(): string {
  if (!existsSync(join(dist, "index.html"))) throw new Error(`Build the web app first: ${dist}`);
  const dir = join(tempDir("do-code-web"), "do-code");
  mkdirSync(dir);
  cpSync(dist, join(dir, "dist"), { recursive: true, filter: (path) => !path.endsWith(".map") });
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id: "do-code",
      name: "Do Code",
      frontend: { dir: "dist" },
      uses: ["app.bb.docode"],
    }),
  );
  return dir;
}

/**
 * Counts every read of the browser's storage in the app's frame. It runs before any script of
 * each document; in the frame, where the storage throws, the count is the proof nothing tried.
 */
const watchStorage = () => {
  const reads: string[] = [];
  (globalThis as { __storageReads?: string[] }).__storageReads = reads;
  for (const name of ["localStorage", "sessionStorage", "indexedDB"] as const) {
    const owner = name === "indexedDB" ? globalThis : Window.prototype;
    const described = Object.getOwnPropertyDescriptor(owner, name);
    if (described?.get === undefined) continue;
    const get = described.get;
    Object.defineProperty(window, name, {
      configurable: true,
      get() {
        reads.push(name);
        return get.call(this);
      },
    });
  }
};

const rail = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Apps" }).getByRole("link", { name, exact: true });

afterAll(cleanUp);

for (const engine of engines) {
  describe(engine, () => {
    let platform: Running;
    let browser: Browser;
    let context: BrowserContext;
    let page: Page;
    const errors: string[] = [];
    const requests: string[] = [];

    const app = (): FrameLocator => page.frameLocator("iframe.app-frame");
    const appFrame = (): Frame => {
      const found = page
        .frames()
        .find((one) => new URL(one.url()).pathname.startsWith("/apps/do-code/"));
      if (found === undefined) throw new Error("The app's frame is not there.");
      return found;
    };
    /**
     * Wait until the page has asked for nothing for a while: the app fetches code it will likely
     * need when the page is idle, and a document left in the middle of such a fetch reports it
     * as an error in Firefox and WebKit, which is the test's doing, not the app's.
     */
    const settled = async () => {
      let seen = -1;
      for (let tries = 0; tries < 40 && seen !== requests.length; tries++) {
        seen = requests.length;
        await page.waitForTimeout(1_000);
      }
    };
    const shot = async (name: string) => {
      if (shots && engine === "chromium")
        await page.screenshot({ path: `/tmp/bbn-web-${name}.png` });
    };

    beforeAll(async () => {
      platform = await startPlatform({ apps: appsDir(doCodeApp()), port });
      browser = await launch(engine);
      context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await context.addInitScript(watchStorage);
      page = await context.newPage();
      const said = (message: ConsoleMessage) => {
        if (message.type() === "error")
          errors.push(`console: ${message.text()} (${message.location().url})`);
      };
      page.on("console", said);
      page.on("pageerror", (error) => errors.push(`uncaught: ${error.message}`));
      page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    });
    afterAll(async () => {
      await browser?.close();
      await platform?.stop();
    });

    test("signs up, opens Do Code from the rail, and draws the Inbox", async () => {
      await page.goto(`${platform.url}/setup/${platform.setupToken}`);
      await page.getByLabel("Name").fill("Ada");
      await page.getByLabel("Email").fill("ada@example.com");
      await page.getByLabel("Password").fill("correct horse");
      await page.getByRole("button", { name: "Create account" }).click();
      await rail(page, "Do Code").waitFor();
      // What the shell said before the app was opened is the shell's (it asks who is signed in,
      // and is told nobody before the account is made).
      errors.length = 0;
      await rail(page, "Do Code").click();
      expect(new URL(page.url()).pathname).toBe("/a/do-code/");

      // The Inbox's chrome, with the person the shell signed in (from `init`).
      await app().getByRole("navigation", { name: "Inbox" }).waitFor({ timeout: 30_000 });
      await app().locator("[data-sidebar-person]").getByText("Ada", { exact: true }).waitFor();
      // Do Code's server is not there: said as it is, in the sidebar and on the page.
      await app().getByText("Can’t reach the server").first().waitFor({ timeout: 30_000 });
      await shot("1-inbox-light");
      await settled();
    });

    test("opens Settings from its link, and walks Back and Forward without a reload", async () => {
      const frameDocument = await appFrame().evaluate(() => performance.timeOrigin);
      const settings = app().getByRole("link", { name: "Settings" });
      // A real link: the shell's address of the place.
      expect(await settings.getAttribute("href")).toBe("/a/do-code/settings");
      await settings.click();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/do-code/settings/general");
      await app()
        .getByRole("link", { name: "Back" })
        .or(app().getByRole("button", { name: "Back" }))
        .first()
        .waitFor();
      await shot("3-settings");

      await page.goBack();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/do-code/");
      await app().locator("[data-sidebar-person]").waitFor();
      await page.goForward();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/do-code/settings/general");
      await app()
        .getByRole("link", { name: "Back" })
        .or(app().getByRole("button", { name: "Back" }))
        .first()
        .waitFor();
      // The same document all along: no reload of the frame.
      expect(await appFrame().evaluate(() => performance.timeOrigin)).toBe(frameDocument);
    });

    test("comes back to a deep address with a query after a reload", async () => {
      await settled();
      await page.goto(`${platform.url}/a/do-code/settings/appearance?from=test#top`);
      await expect
        .poll(() => page.url())
        .toBe(`${platform.url}/a/do-code/settings/appearance?from=test#top`);
      await app().getByRole("heading", { name: "Appearance" }).first().waitFor({ timeout: 30_000 });
      await settled();
      await page.reload();
      await app().getByRole("heading", { name: "Appearance" }).first().waitFor({ timeout: 30_000 });
      expect(page.url()).toBe(`${platform.url}/a/do-code/settings/appearance?from=test#top`);
      await settled();
    });

    test("in dark, and on a phone", async () => {
      if (!shots || engine !== "chromium") return;
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(`${platform.url}/a/do-code/`);
      await app().getByText("Can’t reach the server").first().waitFor({ timeout: 30_000 });
      await shot("2-inbox-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${platform.url}/a/do-code/`);
      await app().getByRole("button", { name: "Toggle main sidebar" }).first().click();
      await app().locator("[data-sidebar-person]").waitFor();
      await page.mouse.move(200, 700);
      await page.waitForTimeout(800); // the drawer slides in, and the toggle's tooltip goes
      await shot("4-phone");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${platform.url}/a/do-code/`);
      await app().locator("[data-server-unreached=page]").waitFor({ timeout: 30_000 });
      await shot("5-cannot-reach");
    });

    test("said no error, asked no old address, read no storage", async () => {
      expect(errors).toEqual([]);
      expect(requests.filter((path) => /^\/api\/(v1|account)\//.test(path))).toEqual([]);
      const reads = await appFrame().evaluate(
        () => (globalThis as { __storageReads?: string[] }).__storageReads ?? ["(no watcher)"],
      );
      expect(reads).toEqual([]);
    });
  });
}
