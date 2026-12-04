// Machines' page in a browser (Chromium), as a person sees it: how it is laid out, and its words.
// The page's behaviour with Do Code is the frame suite's (do-code/apps/web/test/frame); this is
// what Machines' page looks like on its own. Run `pnpm build` first: the platform serves the
// built shell, and Machines its built page.
import type { Browser, FrameLocator, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  startPlatform,
  tempDir,
  type Running,
} from "../../../platform/test/platform.ts";
import { machinesApp, stopDaemons } from "./helpers.ts";

let platform: Running;
let browser: Browser;
let ada: Page;

const frame = (page: Page): FrameLocator => page.frameLocator("iframe.app-frame");

beforeAll(async () => {
  platform = await startPlatform({ apps: appsDir(machinesApp), env: { HOME: tempDir("home") } });
  await platform.waitFor(/\[machines\] ready/, 60_000);
  browser = await launch("chromium");
  ada = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
  await ada.getByLabel("Name").fill("Ada Lovelace");
  await ada.getByLabel("Email").fill("ada@example.com");
  await ada.getByLabel("Password").fill("correct horse");
  await ada.getByRole("button", { name: "Create account" }).click();
  await ada.getByRole("navigation", { name: "Apps" }).waitFor();
});

afterAll(async () => {
  await browser?.close();
  await stopDaemons();
  await cleanUp();
});

describe("Machines' page", () => {
  test("at 390 px wide, Connect a computer reads in lines and nothing runs past the page's edge", async () => {
    await ada.setViewportSize({ width: 390, height: 844 });
    await ada.goto(`${platform.url}/a/machines/`);
    const page = frame(ada);
    const code = page.getByRole("textbox", { name: "Pairing code" });
    await code.waitFor({ timeout: 30_000 });
    // The row's title on one line, not a column a letter or two wide.
    const title = await page.locator("span", { hasText: /^Pairing code$/ }).boundingBox();
    expect(title!.width).toBeGreaterThan(80);
    expect(title!.height).toBeLessThan(40);
    // The field and Continue within the page.
    const continueBox = await page.getByRole("button", { name: "Continue" }).boundingBox();
    expect(continueBox!.x + continueBox!.width).toBeLessThanOrEqual(390);
    expect((await code.boundingBox())!.width).toBeGreaterThan(120);
    const overflow = await page
      .locator("body")
      .evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
    await ada.setViewportSize({ width: 1440, height: 900 });
  });
});
