/**
 * Pictures of builds on the Apps page, for a person to look at: not a test. It starts the
 * platform from source, installs an app the box builds and then a version whose build fails, and
 * writes PNG files into the folder given, in Chromium, light and dark and at a phone's width: an
 * upload while it builds, the upload whose build failed, and the versions with what a build
 * printed.
 *
 *   BB_BOX_TEST_PORT=21000 node test/builds-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell.
 */
import { mkdirSync } from "node:fs";
import type { BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import { builtArchive, failingBuild } from "./built.ts";
import { cleanUp, Person, startPlatform } from "./platform.ts";

const out = process.argv[2] ?? "/tmp/builds-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

const platform = await startPlatform();
const browser = await launch("chromium");
try {
  const ada = new Person(platform.url);
  await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  await ada.call("POST", "/shell/apps", builtArchive());

  const open = async (options: BrowserContextOptions) => {
    const context = await browser.newContext(options);
    await context.addCookies(
      [...ada.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${platform.url}/settings/apps`);
    await page.locator('[data-app-row="shouter"]').waitFor();
    await page
      .getByRole("heading", { name: "Apps", exact: true })
      .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
    return page;
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/${name}.png` });
  /** Does one of a row's actions: its button on a wide screen, its menu's item on a phone. */
  const act = async (page: Page, app: string, words: string, label: string) => {
    const menu = page.getByRole("button", { name: `More actions for ${app}` });
    if ((await menu.count()) === 0)
      return page.getByRole("button", { name: label }).click();
    await menu.click();
    await page.getByRole("menuitem", { name: words }).click();
  };

  let failed = 2;
  for (const [name, options] of [
    ["builds-light", wide],
    ["builds-dark", { ...wide, colorScheme: "dark" as const }],
    ["builds-phone", phone],
    ["builds-phone-dark", { ...phone, colorScheme: "dark" as const }],
  ] as const) {
    const page = await open(options);
    // An upload while it builds: what is built, and the last lines its build printed.
    await page.getByLabel("App archive").setInputFiles({
      name: `shouter-${failed}.tgz`,
      mimeType: "application/gzip",
      buffer: Buffer.from(
        builtArchive({
          version: String(failed),
          ...failingBuild,
          build: [
            "npm install",
            "node build.mjs",
            'node -e "setTimeout(() => {}, 2500)"',
            "node fail.mjs",
          ],
        }),
      ),
    });
    await page
      .locator("[data-upload-building]")
      .getByText("made the page and the catalog")
      .waitFor({ timeout: 60_000 });
    await page.waitForTimeout(200);
    await shot(page, `${name}-uploading`);
    // The upload whose build failed: the sentence, and the end of what it printed.
    await page
      .getByRole("alert")
      .filter({ hasText: "was not built" })
      .waitFor({ timeout: 60_000 });
    await page.waitForTimeout(400);
    await page
      .getByRole("alert")
      .filter({ hasText: "was not built" })
      .scrollIntoViewIfNeeded();
    await shot(page, `${name}-upload-failed`);
    failed++;
    // The versions: the failed one refused, the live one's build output opened.
    await act(page, "Shouter", "Versions", "Versions of Shouter");
    const versions = page.locator('[data-app-versions="shouter"]');
    await versions.waitFor();
    const first = versions.locator('[data-version-row="1"]');
    await first.getByRole("button", { name: "What its build printed" }).click();
    await first.locator("pre").waitFor();
    await page.waitForTimeout(300);
    await first.locator("pre").scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await shot(page, `${name}-versions`);
    await page.context().close();
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await cleanUp();
}
