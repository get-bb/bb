/**
 * The pieces in a browser: the gallery (gallery/main.tsx) built with Vite and served from one
 * origin, in the engines `BB_BOX_ENGINES` names (Chromium unset). It checks what a theme and the
 * pieces promise an app: BB's type and colors in light and dark, Inter from the page's own
 * origin, the layout's sizes (the 48px header, the 272px sidebar with its pinned shelf and its
 * workspace row at the foot, 28px rows, the 728px column), a thread's status as BB draws it,
 * with its motion stopped under reduced motion, and the shelf opening.
 *
 * `BB_BOX_UI_SHOTS=<folder>` also writes the gallery there, light and dark.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { build, preview, type PreviewServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { engines, launch } from "../../../platform/test/browsers.ts";
import { threadIndicatorLabels } from "../src/status.tsx";

const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = fileURLToPath(
  new URL("../node_modules/.gallery", import.meta.url),
);
const shots = process.env["BB_BOX_UI_SHOTS"];
let server: PreviewServer;
let url: string;

beforeAll(async () => {
  await build({
    root: `${root}/gallery`,
    configFile: `${root}/vite.config.ts`,
    logLevel: "warn",
    build: { outDir, emptyOutDir: true },
  });
  server = await preview({
    root: `${root}/gallery`,
    configFile: `${root}/vite.config.ts`,
    logLevel: "warn",
    build: { outDir },
    preview: { host: "127.0.0.1", port: 0 },
  });
  url = server.resolvedUrls!.local[0]!;
});
afterAll(async () => {
  await server?.close();
});

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).first().boundingBox();
  if (found === null) throw new Error(`${selector} is not drawn`);
  return found;
};
const style = (page: Page, selector: string, property: string) =>
  page
    .locator(selector)
    .first()
    .evaluate(
      (element, name) => getComputedStyle(element).getPropertyValue(name),
      property,
    );

describe.concurrent.each(engines)("@bb-box/ui in %s", (engine) => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await launch(engine);
  });
  afterAll(async () => {
    await browser?.close();
  });
  const open = async (
    scheme: "light" | "dark",
    reducedMotion: "reduce" | "no-preference" = "no-preference",
  ) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: scheme,
      reducedMotion,
    });
    const page = await context.newPage();
    const elsewhere: string[] = [];
    page.on("request", (request) => {
      if (!request.url().startsWith(url) && !request.url().startsWith("data:"))
        elsewhere.push(request.url());
    });
    await page.goto(`${url}?mode=${scheme}`);
    await page.getByRole("heading", { name: "Machines", level: 1 }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    return { page, elsewhere };
  };

  it("draws BB's type and colors, light and dark, with Inter from its own origin", async () => {
    for (const scheme of ["light", "dark"] as const) {
      const { page, elsewhere } = await open(scheme);
      // The theme is bb box's, and the page is drawn in the scheme asked for.
      expect(await page.locator("html").getAttribute("data-astryx-theme")).toBe(
        "bb",
      );
      // Inter at 13px, and loaded: from the page's own origin, never another.
      expect(await style(page, ".bbx-row-title", "font-size")).toBe("13px");
      expect(await style(page, "body", "font-family")).toMatch(
        /^"?Inter Variable"?/,
      );
      expect(
        await page.evaluate(() =>
          document.fonts.check('13px "Inter Variable"'),
        ),
      ).toBe(true);
      expect(elsewhere).toEqual([]);
      // BB's canvas under the view, its sidebar a step of ink into it, the rail a step further.
      const canvas = await style(page, ".bbx-view", "background-color");
      const sidebar = await style(page, ".bbx-sidebar", "background-color");
      const rail = await style(page, ".bbx-rail", "background-color");
      expect(canvas).toBe(
        scheme === "light" ? "oklch(1 0 0)" : "oklch(0.195 0 0)",
      );
      expect(new Set([canvas, sidebar, rail]).size).toBe(3);
      // Cards are flat: a border, no shadow; 8px corners.
      expect(await style(page, "[data-card]", "box-shadow")).toBe("none");
      expect(await style(page, "[data-card]", "border-top-left-radius")).toBe(
        "8px",
      );
      if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: `${shots}/gallery-${scheme}.png` });
      }
      await page.context().close();
    }
  });

  it("lays a view out as BB does", async () => {
    const { page } = await open("light");
    const sidebar = await box(page, ".bbx-sidebar");
    expect(sidebar.width).toBe(272);
    expect(sidebar.height).toBe(900);
    expect((await box(page, ".bbx-rail")).width).toBe(48);
    expect((await box(page, ".bbx-header")).height).toBe(48);
    expect((await box(page, ".bbx-sidebar-top")).height).toBe(48);
    expect((await box(page, ".bbx-nav-row[data-thread]")).height).toBe(28);
    // The column is 728px at most, centred in the view.
    const column = await box(page, ".bbx-column");
    const view = await box(page, ".bbx-view");
    expect(column.width).toBe(728);
    expect(
      Math.abs(column.x - view.x - (view.width - column.width) / 2),
    ).toBeLessThan(1);
    // The workspace's row is the sidebar's foot, the pinned shelf just above it.
    const foot = await box(page, ".bbx-workspace-foot");
    expect(foot.height).toBe(44);
    expect(foot.y + foot.height).toBe(sidebar.y + sidebar.height);
    const pinned = await box(page, ".bbx-sidebar-pinned");
    expect(pinned.y + pinned.height).toBe(foot.y);
    await expect(
      page
        .getByRole("link", { name: "Agents settings, in Ada's workspace" })
        .count(),
    ).resolves.toBe(1);
    // The open row is marked, and filled.
    const current = page.locator('.bbx-nav-row[aria-current="page"]');
    expect(await current.count()).toBe(1);
    expect(
      await style(
        page,
        '.bbx-nav-row[aria-current="page"]',
        "background-color",
      ),
    ).not.toBe("rgba(0, 0, 0, 0)");
    await page.context().close();
  });

  it("draws each thread status as BB does, and stills it under reduced motion", async () => {
    const { page } = await open("light");
    for (const [indicator, label] of Object.entries(threadIndicatorLabels)) {
      const glyph = page.locator(
        `[data-thread="${indicator}"] [data-thread-status]`,
      );
      expect(await glyph.getAttribute("role")).toBe("img");
      expect(await glyph.getAttribute("aria-label")).toBe(label);
      // Its own width: the working ring's box turns with it.
      expect(
        await glyph.evaluate((element) => (element as HTMLElement).offsetWidth),
      ).toBe(indicator === "unread-success" ? 5 : 16);
    }
    expect(
      await page.locator('[data-thread="none"] [data-thread-status]').count(),
    ).toBe(0);
    const spin = '[data-thread-status="runtime"]';
    const shine = '[data-thread-status="workflow"]';
    expect(await style(page, spin, "animation-name")).toBe("bbx-spin");
    expect(await style(page, shine, "mask-image")).toMatch(/^url\(/);
    await page.context().close();

    const still = await open("light", "reduce");
    expect(await style(still.page, spin, "animation-name")).toBe("none");
    expect(await style(still.page, shine, "mask-image")).toBe("none");
    await still.page.context().close();
  });

  it("opens the pinned shelf upward", async () => {
    const { page } = await open("light");
    const head = page.getByRole("button", { name: /^Archived/ });
    expect(await head.getAttribute("aria-expanded")).toBe("false");
    const archived = page.getByRole("link", { name: "Try pi 1.8.0" });
    // Shut, its rows are out of reach.
    expect(
      await archived.evaluate((element) => element.closest("[inert]") !== null),
    ).toBe(true);
    const before = await box(page, ".bbx-sidebar-pinned");
    await head.click();
    expect(await head.getAttribute("aria-expanded")).toBe("true");
    await archived.waitFor();
    await page.waitForTimeout(300);
    const after = await box(page, ".bbx-sidebar-pinned");
    // It grew upward: its foot stays, its top rose.
    expect(after.y + after.height).toBe(before.y + before.height);
    expect(after.y).toBeLessThan(before.y);
    expect(
      await archived.evaluate((element) => element.closest("[inert]") !== null),
    ).toBe(false);
    await page.context().close();
  });
});
