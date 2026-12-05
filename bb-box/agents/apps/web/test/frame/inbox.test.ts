// Agents' web app in bb box's frame, in Chromium, Firefox and WebKit, against a real platform
// started by the platform's own test harness. The app is installed frontend-only (its build, as
// `agents`), with no backend: the Inbox's chrome must draw with the person the shell signed in,
// say honestly that Agents' server cannot be reached, ask nothing of another host or an old
// address, be given no browser storage in any document of its frame, and keep its place with the shell's address through Back, Forward and a
// reload. `pnpm --filter @bb-box/agents-web test:frame` (it builds the app first); screenshots with
// BB_BOX_WEB_SHOTS=1 (Chromium) to /tmp/bbn-web-*.png.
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
import { watchRequests, watchStorage } from "./watch.ts";

const dist = fileURLToPath(new URL("../../dist", import.meta.url));
/**
 * One port of this checkout's (20294 to 20299 are this work's): join-suite.ts's lanes take 20270
 * to 20293, the settings lane's apps the five above its 20288.
 */
const port = Number(process.env["AGENTS_FRAME_PORT"] ?? 20294);
const shots = process.env["BB_BOX_WEB_SHOTS"] === "1";

/** The app as the platform installs it: its manifest, and a copy of the build beside it. */
function agentsApp(): string {
  if (!existsSync(join(dist, "index.html")))
    throw new Error(`Build the web app first: ${dist}`);
  const dir = join(tempDir("agents-web"), "agents");
  mkdirSync(dir);
  cpSync(dist, join(dir, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".map"),
  });
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id: "agents",
      name: "Agents",
      frontend: { dir: "dist" },
      uses: ["app.bb.agents"],
    }),
  );
  return dir;
}

const rail = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name, exact: true });

afterAll(cleanUp);

for (const engine of engines) {
  describe(engine, () => {
    let platform: Running;
    let browser: Browser;
    let context: BrowserContext;
    let page: Page;
    const errors: string[] = [];
    let requests: ReturnType<typeof watchRequests>;
    let storage: Awaited<ReturnType<typeof watchStorage>>;

    const app = (): FrameLocator => page.frameLocator("iframe.app-frame");
    const appFrame = (): Frame => {
      const found = page
        .frames()
        .find((one) => new URL(one.url()).pathname.startsWith("/apps/agents/"));
      if (found === undefined) throw new Error("The app's frame is not there.");
      return found;
    };
    /**
     * Wait until nothing the page asked for is on its way: the app fetches code it will likely
     * need when the page is idle, and a document left in the middle of such a fetch reports it
     * as an error in Firefox and WebKit, which is the test's doing, not the app's.
     */
    const settled = () => requests.quiet();
    const shot = async (name: string) => {
      if (shots && engine === "chromium")
        await page.screenshot({ path: `/tmp/bbn-web-${name}.png` });
    };
    /**
     * On a phone, open the drawer from the main view's toggle, knowing first that it stands
     * closed. A drawer that was closed keeps its own toggle in the page, before the main view's,
     * until its exit has ended: pressing "the first toggle" then pressed that one, which was
     * leaving, and waited on it after it was hidden.
     */
    const openDrawer = async () => {
      const shown = app()
        .getByRole("button", { name: "Toggle main sidebar" })
        .filter({
          visible: true,
        });
      await expect.poll(() => shown.count()).toBe(1);
      expect(await shown.getAttribute("aria-pressed")).toBe("false");
      await shown.click();
      await expect
        .poll(() =>
          app()
            .locator("[data-slot=sidebar][data-mobile=true]")
            .getAttribute("data-open"),
        )
        .toBe("");
    };

    beforeAll(async () => {
      platform = await startPlatform({ apps: appsDir(agentsApp()), port });
      browser = await launch(engine);
      context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      storage = await watchStorage(context);
      page = await context.newPage();
      requests = watchRequests(page);
      const said = (message: ConsoleMessage) => {
        if (message.type() === "error")
          errors.push(`console: ${message.text()} (${message.location().url})`);
      };
      page.on("console", said);
      page.on("pageerror", (error) =>
        errors.push(`uncaught: ${error.message}`),
      );
    });
    afterAll(async () => {
      await browser?.close();
      await platform?.stop();
    });

    test("signs up, opens Agents from the rail, and draws the Inbox", async () => {
      await page.goto(`${platform.url}/setup/${platform.setupToken}`);
      await page.getByLabel("Name").fill("Ada");
      await page.getByLabel("Email").fill("ada@example.com");
      await page.getByLabel("Password").fill("correct horse");
      await page.getByRole("button", { name: "Create account" }).click();
      await rail(page, "Agents").waitFor();
      // What the shell said before the app was opened is the shell's (it asks who is signed in,
      // and is told nobody before the account is made).
      errors.length = 0;
      await rail(page, "Agents").click();
      expect(new URL(page.url()).pathname).toBe("/a/agents/");

      // The threads' chrome. Who is signed in is the shell's rail's, not the sidebar's. Agents'
      // own settings are the workspace's row at its foot, as BB's: the workspace, the app and a
      // gear (the rail's gear is the workspace's).
      await app()
        .getByRole("navigation", { name: "Threads" })
        .waitFor({ timeout: 30_000 });
      await page
        .getByRole("button", { name: "Ada (owner)", exact: true })
        .waitFor();
      expect(await app().locator("[data-sidebar-person]").count()).toBe(0);
      const footerSettings = app().locator(
        "[data-sidebar-footer] [data-sidebar-settings]",
      );
      await footerSettings.waitFor();
      expect(await footerSettings.getAttribute("aria-label")).toMatch(
        /^Agents settings, in ./,
      );
      expect(await footerSettings.innerText()).toContain("Agents");
      // No avatar and no person's name: those are the rail's.
      expect(await footerSettings.locator("svg").count()).toBe(1);
      // Agents' server is not there: said as it is, in the sidebar and on the page.
      await app()
        .getByText("Can’t reach the server")
        .first()
        .waitFor({ timeout: 30_000 });
      await shot("1-inbox-light");
      await settled();
    });

    test("on a phone, one Escape closes the drawer opened from the toggle; its Settings opens Agents'", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      try {
        await onAPhone();
      } finally {
        // Back to the desktop, whatever happened: the tests after this one are on it.
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${platform.url}/a/agents/`);
        await app()
          .getByRole("navigation", { name: "Threads" })
          .waitFor({ timeout: 30_000 });
        await settled();
      }
    });
    const onAPhone = async () => {
      await page.goto(`${platform.url}/a/agents/`);
      const drawer = app().locator("[data-slot=sidebar][data-mobile=true]");
      await openDrawer();
      await app().getByRole("navigation", { name: "Threads" }).waitFor();
      // The pointer stays where it opened it, over the drawer's own toggle, as the drawer comes
      // to rest. That toggle's tooltip once opened there and took the first Escape.
      await expect
        .poll(() =>
          appFrame().evaluate(
            () =>
              document
                .getAnimations()
                .filter(
                  (one) =>
                    one.playState === "running" &&
                    one.effect?.getComputedTiming().endTime !== Infinity,
                ).length,
          ),
        )
        .toBe(0);
      // No tooltip of the toggle's, shown or waiting to be.
      expect(
        await app()
          .locator("[role=tooltip]", { hasText: "Toggle sidebar" })
          .count(),
      ).toBe(0);
      await page.keyboard.press("Escape");
      await expect.poll(() => drawer.getAttribute("data-open")).toBeNull();
      await settled();

      // The drawer's foot has Agents' Settings too: it opens them, and the drawer closes.
      await openDrawer();
      await drawer
        .locator("[data-sidebar-footer] [data-sidebar-settings]")
        .click();
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe("/a/agents/settings/models");
      await expect.poll(() => drawer.getAttribute("data-open")).toBeNull();
      await app()
        .getByRole("heading", { name: "Models and sign-ins" })
        .first()
        .waitFor({ timeout: 30_000 });
      await settled();
    };

    test("opens its settings from the workspace's row, and Back to threads returns", async () => {
      const frameDocument = await appFrame().evaluate(
        () => performance.timeOrigin,
      );
      await app()
        .locator("[data-sidebar-footer] [data-sidebar-settings]")
        .click();
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe("/a/agents/settings/models");
      await app()
        .getByRole("heading", { name: "Models and sign-ins" })
        .first()
        .waitFor({ timeout: 30_000 });
      // In Settings the workspace's row is lit, and the way back is at the top, as BB's.
      await expect
        .poll(() =>
          app().locator("[data-sidebar-settings]").getAttribute("aria-current"),
        )
        .toBe("page");
      await app()
        .getByRole("button", { name: "Back to threads", exact: true })
        .click();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/agents/");
      await app()
        .locator("[data-sidebar-footer] [data-sidebar-settings]")
        .waitFor();
      expect(
        await app()
          .locator("[data-sidebar-settings]")
          .getAttribute("aria-current"),
      ).toBeNull();
      expect(await appFrame().evaluate(() => performance.timeOrigin)).toBe(
        frameDocument,
      );
      await settled();
    });

    test("opens workspace search from the frame, and walks Back and Forward without a reload", async () => {
      const frameDocument = await appFrame().evaluate(
        () => performance.timeOrigin,
      );
      // Ctrl K belongs to the workspace, including while this frame has focus.
      await app()
        .getByRole("navigation", { name: "Threads" })
        .click({ position: { x: 5, y: 5 } });
      await page.keyboard.press("ControlOrMeta+k");
      const search = page.getByRole("combobox", {
        name: "Search apps, threads and computers",
      });
      // The input can be laid out before the dialog opens and moves focus out of the frame.
      await expect
        .poll(() =>
          search.evaluate(
            (input) => input.ownerDocument.activeElement === input,
          ),
        )
        .toBe(true);
      await page.keyboard.press("Escape");
      await page
        .getByRole("dialog", { name: "Search the workspace" })
        .waitFor({ state: "hidden" });
      await app()
        .locator("[data-sidebar-footer] [data-sidebar-settings]")
        .click();
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe("/a/agents/settings/models");
      await app()
        .getByRole("link", { name: "Back" })
        .or(app().getByRole("button", { name: "Back" }))
        .first()
        .waitFor();
      await shot("3-settings");

      await page.goBack();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/agents/");
      await app().getByRole("navigation", { name: "Threads" }).waitFor();
      await page.goForward();
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe("/a/agents/settings/models");
      await app()
        .getByRole("link", { name: "Back" })
        .or(app().getByRole("button", { name: "Back" }))
        .first()
        .waitFor();
      // The same document all along: no reload of the frame.
      expect(await appFrame().evaluate(() => performance.timeOrigin)).toBe(
        frameDocument,
      );
    });

    test("General settings: every select sits in its row, on one line", async () => {
      await page.goto(`${platform.url}/a/agents/settings/general`);
      await app()
        .getByText("Response streaming")
        .first()
        .waitFor({ timeout: 30_000 });
      const misplaced = await appFrame().evaluate(() =>
        [...document.querySelectorAll("[data-slot=settings-row]")].flatMap(
          (row) => {
            const title = row.querySelector("h3")?.textContent ?? "";
            const within = row.getBoundingClientRect();
            return [...row.querySelectorAll(".astryx-selector")].flatMap(
              (select) => {
                const box = select.getBoundingClientRect();
                const field =
                  select.closest(".astryx-field")?.getBoundingClientRect() ??
                  box;
                const value = select.querySelector("button")!;
                const lines =
                  value.getBoundingClientRect().height /
                  parseFloat(getComputedStyle(value).lineHeight);
                const wrong: string[] = [];
                if (box.right > within.right || box.right > field.right + 0.5)
                  wrong.push(`${title}: out of its row`);
                if (lines >= 1.5)
                  wrong.push(`${title}: on ${Math.round(lines)} lines`);
                return wrong;
              },
            );
          },
        ),
      );
      // Time format once stuck out of its row, and Response streaming wrapped onto two lines.
      expect(misplaced).toEqual([]);
    });

    test("comes back to a deep address with a query after a reload", async () => {
      await settled();
      await page.goto(
        `${platform.url}/a/agents/settings/appearance?from=test#top`,
      );
      await expect
        .poll(() => page.url())
        .toBe(`${platform.url}/a/agents/settings/appearance?from=test#top`);
      await app()
        .getByRole("heading", { name: "Appearance" })
        .first()
        .waitFor({ timeout: 30_000 });
      await settled();
      await page.reload();
      await app()
        .getByRole("heading", { name: "Appearance" })
        .first()
        .waitFor({ timeout: 30_000 });
      expect(page.url()).toBe(
        `${platform.url}/a/agents/settings/appearance?from=test#top`,
      );
      await settled();
    });

    test("in dark, and on a phone", async () => {
      if (!shots || engine !== "chromium") return;
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(`${platform.url}/a/agents/`);
      await app()
        .getByText("Can’t reach the server")
        .first()
        .waitFor({ timeout: 30_000 });
      await shot("2-inbox-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${platform.url}/a/agents/`);
      await openDrawer();
      await app().getByRole("navigation", { name: "Threads" }).waitFor();
      await page.mouse.move(200, 700);
      await page.waitForTimeout(800); // the drawer slides in, and the toggle's tooltip goes
      await shot("4-phone");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${platform.url}/a/agents/`);
      await app()
        .locator("[data-server-unreached=page]")
        .waitFor({ timeout: 30_000 });
      await shot("5-cannot-reach");
    });

    test("said no error, asked nothing of another host or an old address, was given no storage", async () => {
      expect(errors).toEqual([]);
      expect(requests.elsewhere(platform.url)).toEqual([]);
      expect(
        requests.paths().filter((path) => /^\/api\/(v1|account)\//.test(path)),
      ).toEqual([]);
      // Every document of the frame was watched, and none was given the browser's storage.
      expect(storage.unwatched).toEqual([]);
      expect(storage.documents.length).toBeGreaterThan(0);
      expect(storage.given).toEqual([]);
    });
  });
}
