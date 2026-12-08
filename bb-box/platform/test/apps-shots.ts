/**
 * Pictures of Apps in Settings, for a person to look at: not a test. It starts the platform from
 * source with the `drawn` fixture (an app with an icon of its own) and hello, installs a few apps
 * as the owner would, and writes PNG files into the folder given, in Chromium: the page in light
 * and dark and at a phone's width, the versions of an app with a refused one, and the question
 * before removing an app that others depend on.
 *
 *   BB_BOX_TEST_PORT=21100 node test/apps-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell.
 */
import { mkdirSync } from "node:fs";
import type { BrowserContextOptions, Page } from "playwright-core";
import { appArchive } from "./archives.ts";
import { launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  helloApp,
  startPlatform,
  Person,
} from "./platform.ts";

const out = process.argv[2] ?? "/tmp/apps-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

const platform = await startPlatform({
  apps: appsDir(fixture("apps", "drawn"), helloApp),
  shortDeadlines: true,
});
const browser = await launch("chromium");
try {
  const ada = new Person(platform.url);
  await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  const install = async (archive: Uint8Array) =>
    (await ada.call("POST", "/shell/apps", archive)).body;
  const notes = (version: string, backend?: "silent") =>
    appArchive({
      id: "notes",
      name: "Notes",
      version,
      api: { name: "test.bb.notes", operations: ["hello"] },
      ...(backend === undefined ? {} : { backend }),
    });
  await install(notes("1"));
  await install(notes("2"));
  await install(notes("3", "silent"));
  await install(
    appArchive({
      id: "board",
      name: "Board",
      api: { name: "test.bb.board" },
      uses: ["test.bb.notes"],
    }),
  );
  await install(
    appArchive({ id: "wall", name: "Wall", uses: ["test.bb.board"] }),
  );
  await install(appArchive({ id: "sketch", name: "Sketch" }));
  await ada.call("DELETE", "/shell/apps/sketch", { with: [] });
  await install(
    appArchive({
      id: "ledger",
      name: "Ledger",
      api: { name: "test.bb.ledger" },
    }),
  );
  await ada.call("DELETE", "/shell/apps/ledger", { with: [] });
  await ada.call("DELETE", "/shell/apps/hello", { with: [] });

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
    await page.locator('[data-app-row="notes"]').waitFor();
    await page.waitForTimeout(400);
    return page;
  };
  const apps = async (page: Page) => {
    await page
      .getByRole("heading", { name: "Apps", exact: true })
      .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(200);
  };
  /** Does one of a row's actions: its button on a wide screen, its menu's item on a phone. */
  const act = async (page: Page, app: string, words: string, label: string) => {
    const menu = page.getByRole("button", { name: `More actions for ${app}` });
    if ((await menu.count()) === 0)
      return page.getByRole("button", { name: label }).click();
    await menu.click();
    await page.getByRole("menuitem", { name: words }).click();
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/${name}.png` });

  for (const [name, options] of [
    ["apps-light", wide],
    ["apps-dark", { ...wide, colorScheme: "dark" as const }],
    ["apps-phone", phone],
    ["apps-phone-dark", { ...phone, colorScheme: "dark" as const }],
  ] as const) {
    const page = await open(options);
    await apps(page);
    await shot(page, name);
    if (name === "apps-phone") {
      await page.mouse.wheel(0, 2000);
      await page.waitForTimeout(300);
      await shot(page, "apps-phone-end");
    }
    if (name === "apps-light" || name === "apps-phone") {
      // An upload refused: the sentence, and what was printed opened.
      await page.getByLabel("App archive").setInputFiles({
        name: "notes-4.tgz",
        mimeType: "application/gzip",
        buffer: Buffer.from(notes("4", "silent")),
      });
      await page.getByText("Installing notes-4.tgz.").waitFor();
      await page.waitForTimeout(300);
      await shot(page, `${name}-uploading`);
      await page
        .getByRole("alert")
        .filter({ hasText: "did not go live" })
        .waitFor({ timeout: 30_000 });
      await page.getByRole("button", { name: "What it printed" }).click();
      await page.waitForTimeout(300);
      await page
        .getByRole("button", { name: "What it printed" })
        .scrollIntoViewIfNeeded();
      await shot(page, `${name}-upload-refused`);

      await act(page, "Notes", "Versions", "Versions of Notes");
      await page.locator('[data-app-versions="notes"]').waitFor();
      await page
        .locator("[data-version-row]")
        .filter({ hasText: "Refused" })
        .first()
        .getByRole("button", { name: "What it printed" })
        .click();
      await page.waitForTimeout(400);
      await shot(page, `${name}-versions-refused`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);

      await act(page, "Notes", "Remove", "Remove Notes");
      await page.getByRole("alertdialog").waitFor();
      await page.waitForTimeout(400);
      await shot(page, `${name}-remove-dependents`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);

      await act(page, "Ledger", "Delete data", "Delete the data of Ledger");
      await page.getByRole("alertdialog").waitFor();
      await page.waitForTimeout(400);
      await shot(page, `${name}-delete-data`);
      await page.keyboard.press("Escape");
    }
    await page.context().close();
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await cleanUp();
}
