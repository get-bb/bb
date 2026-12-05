/**
 * Real Machines screens at the mockups' 1440×900, in Chromium. Start the built platform
 * and apps, seed a disposable workspace, and drive the frames as a signed-in member.
 *
 * After pnpm build, from bb-box:
 *   node --experimental-transform-types apps/machines/test/screenshots.ts [folder]
 */
import { mkdirSync } from "node:fs";
import type { Browser, Page } from "playwright-core";
import { launch } from "../../../platform/test/browsers.ts";
import type { Person } from "../../../platform/test/platform.ts";
import { seedMachines } from "./seed-restyle.ts";

const out = process.argv[2] ?? "/tmp/machines-shots";
mkdirSync(out, { recursive: true });
const colorSchemes = ["light", "dark"] as const;
const seed = await seedMachines();
let browser: Browser | undefined;
try {
  const activeBrowser = (browser = await launch("chromium"));
  const { platform, ada, bea, pairing } = seed;
  const list = `${platform.url}/a/machines/`;
  const open = async (member: Person, colorScheme: "light" | "dark") => {
    const context = await activeBrowser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme,
      reducedMotion: "reduce",
    });
    await context.addCookies(
      [...member.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    return context.newPage();
  };
  const frame = (page: Page) => page.frameLocator("iframe.app-frame");
  const shot = async (page: Page, name: string, color: string) => {
    await page.mouse.move(1439, 899);
    await frame(page)
      .locator("body")
      .evaluate(() => document.fonts.ready.then(() => {}));
    await page.screenshot({
      path: `${out}/${name}-${color}.png`,
      animations: "disabled",
    });
  };

  for (const color of colorSchemes) {
    const page = await open(ada, color);
    await page.goto(list);
    const app = frame(page);
    const desktop = app.locator('[data-machine-row="grace-desktop"]');
    await desktop.getByText("Offline", { exact: true }).waitFor();
    await app.getByLabel("Command to connect a computer").waitFor();
    await shot(page, "computers", color);

    await app.getByRole("button", { name: "Add a computer" }).click();
    const dialog = app.getByRole("dialog");
    await dialog.getByLabel("Command to connect a computer").waitFor();
    await shot(page, "add", color);
    await dialog
      .getByRole("button", { name: "Close", exact: true })
      .last()
      .click();

    await app.getByRole("button", { name: "Share ada-macbook" }).click();
    const sharing = app.locator('[data-share-dialog="ada-macbook"]');
    await sharing.getByRole("switch", { name: "Grace Hopper" }).waitFor();
    await shot(page, "share", color);
    await sharing.getByRole("button", { name: "Done" }).click();

    const actions = app.getByRole("button", {
      name: "More actions for ada-macbook",
    });
    await actions.click();
    await app.getByRole("menuitem", { name: "Rename" }).waitFor();
    await shot(page, "actions", color);
    await app.getByRole("menuitem", { name: "Rename" }).click();
    await dialog.getByRole("textbox", { name: "Name" }).waitFor();
    await shot(page, "rename", color);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await actions.click();
    await app.getByRole("menuitem", { name: "Remove" }).click();
    await app.getByRole("alertdialog").waitFor();
    await shot(page, "remove", color);
    await app
      .getByRole("alertdialog")
      .getByRole("button", { name: "Cancel" })
      .click();

    await page.goto(pairing.verifyUrl);
    await app.getByRole("button", { name: "Confirm" }).waitFor();
    await shot(page, "pair", color);

    const invalid = new URL(pairing.verifyUrl);
    invalid.searchParams.set("code", "ABCD-EFGH");
    await page.goto(invalid.href);
    await app.locator('[data-pair-state="refused"]').waitFor();
    await shot(page, "pair-invalid", color);
    await page.context().close();
  }

  // The code is single-use. Confirm once, then take both pictures on that page.
  const paired = await open(ada, "light");
  await paired.goto(pairing.verifyUrl);
  await frame(paired).getByRole("button", { name: "Confirm" }).click();
  await frame(paired).locator('[data-pair-state="connected"]').waitFor();
  for (const color of colorSchemes) {
    await paired.emulateMedia({ colorScheme: color });
    await frame(paired).locator(`[data-astryx-scheme="${color}"]`).waitFor();
    await shot(paired, "pair-connected", color);
  }
  await paired.context().close();

  // Bea has no computers of her own or shared with her once the server is private again.
  await seed.shareServer(false);
  for (const color of colorSchemes) {
    const empty = await open(bea, color);
    await empty.goto(list);
    await frame(empty)
      .getByText(/^No computers yet/)
      .waitFor();
    await frame(empty).getByLabel("Command to connect a computer").waitFor();
    await shot(empty, "empty", color);
    await empty.context().close();
  }
} finally {
  await browser?.close();
  await seed.close();
}
