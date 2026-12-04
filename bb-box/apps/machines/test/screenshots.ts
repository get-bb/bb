/**
 * Pictures of Machines' page, for a person to look at: not a test. It starts the platform from
 * source with Machines, signs Ada up (the owner, with the server's computer and a laptop she
 * pairs) and Bea (a member with none), and writes <folder>/machines-<n>-<what>-<wide|phone>-
 * <light|dark>.png in Chromium: Ada's list, Bea's empty list, the pairing page, the Share dialog.
 *
 *   BB_BOX_TEST_PORT=20560 node test/screenshots.ts [folder]
 *
 * Run `pnpm build` first: the platform serves the built shell, and Machines its built page.
 */
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  startPlatform,
  tempDir,
} from "../../../platform/test/platform.ts";
import { machinesApp, pairDaemon, stopDaemons } from "./helpers.ts";

const out = process.argv[2] ?? "/tmp";
const sizes = {
  // Tall, so that the whole page shows: the page scrolls inside its frame, which a full-page
  // picture of the shell does not follow.
  wide: { viewport: { width: 1440, height: 1500 } },
  // A desktop browser made 390 px wide, as the run-review saw it, and a phone.
  narrow: { viewport: { width: 390, height: 1900 } },
  phone: {
    viewport: { width: 390, height: 1900 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
} as const;

const platform = await startPlatform({
  apps: appsDir(machinesApp),
  env: { HOME: tempDir("home") },
});
let browser: Browser | undefined;
try {
  await platform.waitFor(/\[machines\] ready/, 60_000);
  browser = await launch("chromium");
  const context = async (options: BrowserContextOptions, from?: Page) =>
    (
      await browser!.newContext({
        ...options,
        ...(from ? { storageState: await from.context().storageState() } : {}),
      })
    ).newPage();
  const frame = (page: Page) => page.frameLocator("iframe.app-frame");
  const signUp = async (page: Page, name: string, email: string) => {
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct horse");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("navigation", { name: "Apps" }).waitFor();
  };

  const ada = await context(sizes.wide);
  await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
  await signUp(ada, "Ada Lovelace", "ada@example.com");
  await ada.goto(`${platform.url}/settings`);
  await ada.getByRole("button", { name: "Create an invitation link" }).click();
  const link = await ada.getByLabel("Invitation link").inputValue();
  const bea = await context(sizes.wide);
  await bea.goto(link);
  await signUp(bea, "Bea Hopper", "bea@example.com");

  // Ada pairs a laptop on the pairing page.
  const laptop = await pairDaemon(
    `${platform.url}/open/machines`,
    "--name",
    "ada-laptop",
  );
  await ada.goto(laptop.verifyUrl);
  await frame(ada).getByRole("button", { name: "Confirm" }).click();
  await frame(ada).getByText("ada-laptop").first().waitFor();
  // And another is waiting, for a picture of the pairing page.
  const waiting = await pairDaemon(
    `${platform.url}/open/machines`,
    "--name",
    "studio-mac",
  );

  for (const [size, options] of Object.entries(sizes)) {
    for (const scheme of ["light", "dark"] as const) {
      const suffix = `${size}-${scheme}`;
      const shot = (page: Page, name: string) =>
        page.screenshot({ path: `${out}/machines-${name}-${suffix}.png` });
      const page = await context({ ...options, colorScheme: scheme }, ada);
      await page.goto(`${platform.url}/a/machines/`);
      await frame(page).locator('[data-machine-row="ada-laptop"]').waitFor();
      await page.waitForTimeout(600);
      await shot(page, "1-ada");
      await frame(page)
        .getByRole("button", { name: "Share ada-laptop" })
        .click();
      await frame(page).locator('[data-share-dialog="ada-laptop"]').waitFor();
      await page.waitForTimeout(400);
      await shot(page, "3-share");
      await page.goto(waiting.verifyUrl);
      await frame(page).getByRole("button", { name: "Confirm" }).waitFor();
      await page.waitForTimeout(400);
      await shot(page, "4-pair");
      await page.context().close();

      const empty = await context({ ...options, colorScheme: scheme }, bea);
      await empty.goto(`${platform.url}/a/machines/`);
      await frame(empty).getByText("No computers yet").waitFor();
      await empty.waitForTimeout(600);
      await shot(empty, "2-bea");
      await empty.context().close();
    }
  }
} finally {
  await browser?.close();
  await stopDaemons();
  await cleanUp();
}
