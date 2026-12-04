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
import { machinesApp, pairDaemon, stopDaemons } from "./helpers.ts";

let platform: Running;
let browser: Browser;
let ada: Page;
let bea: Page;

const frame = (page: Page): FrameLocator =>
  page.frameLocator("iframe.app-frame");

beforeAll(async () => {
  platform = await startPlatform({
    apps: appsDir(machinesApp),
    env: { HOME: tempDir("home") },
  });
  await platform.waitFor(/\[machines\] ready/, 60_000);
  browser = await launch("chromium");
  ada = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
  await ada.getByLabel("Name").fill("Ada Lovelace");
  await ada.getByLabel("Email").fill("ada@example.com");
  await ada.getByLabel("Password").fill("correct horse");
  await ada.getByRole("button", { name: "Create account" }).click();
  await ada.getByRole("navigation", { name: "Apps" }).waitFor();
  // Bea, a member with no computer, by an invitation link.
  await ada.goto(`${platform.url}/settings`);
  await ada.getByRole("button", { name: "Create an invitation link" }).click();
  const link = await ada.getByLabel("Invitation link").inputValue();
  bea = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await bea.goto(link);
  await bea.getByLabel("Name").fill("Bea Hopper");
  await bea.getByLabel("Email").fill("bea@example.com");
  await bea.getByLabel("Password").fill("correct horse");
  await bea.getByRole("button", { name: "Create account" }).click();
  await bea.getByRole("navigation", { name: "Apps" }).waitFor();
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
    const title = await page
      .locator("span", { hasText: /^Pairing code$/ })
      .boundingBox();
    expect(title!.width).toBeGreaterThan(80);
    expect(title!.height).toBeLessThan(40);
    // The field and Continue within the page.
    const continueBox = await page
      .getByRole("button", { name: "Continue" })
      .boundingBox();
    expect(continueBox!.x + continueBox!.width).toBeLessThanOrEqual(390);
    expect((await code.boundingBox())!.width).toBeGreaterThan(120);
    const overflow = await page
      .locator("body")
      .evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
    expect(overflow).toBe(0);
    await ada.setViewportSize({ width: 1440, height: 900 });
  });

  test("an empty list is a quiet line with a row's room round it, not a squashed pill", async () => {
    // Bea has none: one quiet line in the box, with a row's room round it, not a squashed pill.
    await bea.goto(`${platform.url}/a/machines/`);
    const empty = frame(bea).getByText("No computers yet", { exact: false });
    await empty.waitFor({ timeout: 30_000 });
    // Where its words are drawn (not its element), against the box round it.
    const { line, box } = await empty.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const words = range.getBoundingClientRect();
      const round = element.closest(".bbx-group-box")!.getBoundingClientRect();
      return {
        line: { x: words.x, y: words.y, height: words.height },
        box: { x: round.x, y: round.y, height: round.height },
      };
    });
    expect(line.y - box.y).toBeGreaterThanOrEqual(10);
    expect(box.y + box.height - (line.y + line.height)).toBeGreaterThanOrEqual(
      10,
    );
    expect(line.x - box.x).toBeGreaterThanOrEqual(12);
  });

  test("the server's own computer says what it is, not that someone paired it", async () => {
    await ada.goto(`${platform.url}/a/machines/`);
    const server = frame(ada).locator('[data-machine-row="server"]');
    await server.waitFor({ timeout: 30_000 });
    await expect
      .poll(async () => (await server.textContent()) ?? "")
      .toContain("home ");
    expect(await server.textContent()).not.toContain("Paired on");
    expect(await server.textContent()).toContain("The computer bb box runs on");
  });

  test("the Share dialog says what sharing lets others do in a person's words, without daemon", async () => {
    await ada.goto(`${platform.url}/a/machines/`);
    const server = frame(ada).locator('[data-machine-row="server"]');
    await server.waitFor({ timeout: 30_000 });
    await server.getByRole("button", { name: "Share server" }).click();
    const dialog = frame(ada).locator('[data-share-dialog="server"]');
    await dialog.waitFor();
    const said = (await dialog.textContent()) ?? "";
    expect(said).toContain("as the user its program was started by");
    expect(said).not.toMatch(/daemon/i);
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  test("Cancel on the confirm page refuses the computer asking: its program hears it and stops", async () => {
    const laptop = await pairDaemon(
      `${platform.url}/open/machines`,
      "--name",
      "not-mine",
    );
    await bea.goto(laptop.verifyUrl);
    const page = frame(bea);
    await page
      .getByRole("heading", { name: "Connect this computer?" })
      .waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: "Cancel" }).click();
    // Back on Computers, and nothing of it there.
    await page
      .getByRole("textbox", { name: "Pairing code" })
      .waitFor({ timeout: 30_000 });
    await new Promise<void>((resolve) =>
      laptop.child.exitCode !== null
        ? resolve()
        : laptop.child.once("exit", () => resolve()),
    );
    expect(laptop.child.exitCode).toBe(1);
    expect(laptop.output()).toContain(
      "Pairing was cancelled on the page. To pair this computer, run the command again.",
    );
    expect((await page.locator("body").textContent()) ?? "").not.toContain(
      "not-mine",
    );
  });
});
