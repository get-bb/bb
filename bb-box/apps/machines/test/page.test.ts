// Machines' page in a browser (Chromium), as a person sees it: how it is laid out, and its words.
// Run pnpm build first: the platform serves the built shell and Machines its built page.
import type { Browser, FrameLocator, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  startPlatform,
  tempDir,
  waitUntil,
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

  test("the app fills its frame without a sidebar, with a 48px header and a 728px column", async () => {
    await ada.goto(`${platform.url}/a/machines/`);
    const page = frame(ada);
    const header = page.locator("header");
    const column = page.locator(".bbx-column");
    const box = await header.boundingBox();
    const panel = await column.boundingBox();
    const iframe = await ada.locator("iframe.app-frame").boundingBox();
    expect(
      await header.getByRole("heading", { name: "Machines" }).count(),
    ).toBe(1);
    expect(box?.height).toBe(48);
    expect(box?.width).toBe(iframe?.width);
    expect(panel?.width).toBe(728);
    expect(panel!.x - iframe!.x).toBe((iframe!.width - 728) / 2);
    expect(await page.getByRole("complementary").count()).toBe(0);
  });

  test("Add a computer opens the install and code controls, and accepts a code", async () => {
    await bea.goto(`${platform.url}/a/machines/`);
    const page = frame(bea);
    const add = page.getByRole("button", { name: "Add a computer" });
    await add.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Add a computer", { exact: true }).waitFor();
    const command = dialog.getByLabel("Command to connect a computer");
    expect(await command.inputValue()).toMatch(/^curl -fsSL /);
    await dialog
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();
    await dialog.waitFor({ state: "hidden" });
    await add.click();
    await dialog
      .getByRole("textbox", { name: "Pairing code" })
      .fill("ABCD-1234");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await page.getByText("This code is not valid", { exact: true }).waitFor();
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
      const round = element
        .closest("[data-computers-empty]")!
        .getBoundingClientRect();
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
    expect(
      await server.getByTitle("The computer bb box runs on").textContent(),
    ).toBe("this one");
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

  test("a computer shared with everyone keeps its Share controls in its row menu", async () => {
    await ada.goto(`${platform.url}/a/machines/`);
    const page = frame(ada);
    const server = page.locator('[data-machine-row="server"]');
    await server.getByRole("button", { name: "Share server" }).click();
    const dialog = page.getByRole("dialog");
    const everyone = dialog.getByRole("switch", { name: "Everyone here" });
    await everyone.click();
    await server.getByText("Shared with everyone", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
    await server
      .getByRole("button", { name: "More actions for server" })
      .click();
    await page.getByRole("menuitem", { name: "Share", exact: true }).click();
    expect(await everyone.isChecked()).toBe(true);
    await everyone.click();
    await server.getByText("Only you", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Done" }).click();
  });

  test("opening the pairing link does not connect it; sharing and read-only reach the member's open frame", async () => {
    const laptop = await pairDaemon(
      platform.url + "/open/machines",
      "--name",
      "sharing-laptop",
    );
    try {
      await ada.goto(laptop.verifyUrl);
      const owner = frame(ada);
      await owner
        .getByRole("heading", { name: "Connect this computer?" })
        .waitFor();
      const row = (page: FrameLocator) =>
        page.locator('[data-machine-row="sharing-laptop"]');
      const member = frame(bea);
      await bea.goto(platform.url + "/a/machines/");
      await member.getByText("No computers yet", { exact: false }).waitFor();
      expect(laptop.output()).not.toMatch(/Paired as/);

      await owner.getByRole("button", { name: "Confirm", exact: true }).click();
      await owner.getByRole("button", { name: "Go to Computers" }).click();
      await row(owner).locator('[data-machine-status="on"]').waitFor();
      await waitUntil(() => /Paired as/.test(laptop.output()));
      expect(await row(member).count()).toBe(0);

      const share = async () => {
        await row(owner)
          .getByRole("button", { name: "Share sharing-laptop" })
          .click();
        const dialog = owner.getByRole("dialog");
        await dialog
          .getByRole("switch", { name: "Bea Hopper", exact: true })
          .click();
        await dialog.getByRole("button", { name: "Done" }).click();
      };
      await share();
      await row(member).getByText("Ada Lovelace's computer").waitFor();
      expect(await row(member).getByRole("button").count()).toBe(0);
      const change = async (label: string) => {
        await row(owner)
          .getByRole("button", { name: "More actions for sharing-laptop" })
          .click();
        await owner.getByRole("menuitem", { name: label }).click();
      };
      await change("Make read-only");
      const readOnly = row(member).getByText("Read-only", { exact: true });
      await readOnly.waitFor();
      await change("Let apps change files");
      await readOnly.waitFor({ state: "detached" });
      await share();
      await row(member).waitFor({ state: "detached" });
    } finally {
      laptop.child.kill("SIGTERM");
    }
  });

  test("a paired computer can be renamed and removed from its row menu", async () => {
    const laptop = await pairDaemon(
      `${platform.url}/open/machines`,
      "--name",
      "work-laptop",
    );
    await ada.goto(laptop.verifyUrl);
    const page = frame(ada);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await page.getByRole("button", { name: "Go to Computers" }).click();
    await page
      .getByRole("button", { name: "More actions for work-laptop" })
      .click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const rename = page.getByRole("dialog");
    await rename.getByRole("textbox", { name: "Name" }).fill("studio-laptop");
    await rename.getByRole("button", { name: "Rename", exact: true }).click();
    await page
      .getByRole("button", { name: "More actions for studio-laptop" })
      .click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const remove = page.getByRole("alertdialog", {
      name: "Remove studio-laptop?",
    });
    await remove.getByRole("button", { name: "Remove", exact: true }).click();
    await page
      .locator('[data-machine-row="studio-laptop"]')
      .waitFor({ state: "detached" });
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
