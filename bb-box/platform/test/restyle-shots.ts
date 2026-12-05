/**
 * Pictures of bb box's screens for the restyle (docs/restyle.md), for a person to look at beside
 * the mockups in spikes/bb-look-opus: not a test. It starts the platform from source with Agents
 * (on the echo model) and Machines, and writes <folder>/<screen>-<light|dark>.png in Chromium at
 * 1440 by 900: setup, sign-in, Agents' new thread and a thread, Machines, Settings, and a dialog.
 *
 *   BB_BOX_TEST_PORT=20400 node test/restyle-shots.ts [folder]
 *
 * Run `pnpm build` first: the platform serves the built shell, and the apps their built pages.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import { appsDir, cleanUp, startPlatform, tempDir } from "./platform.ts";

const out = process.argv[2] ?? "/tmp/restyle-shots";
mkdirSync(out, { recursive: true });
const app = (name: string) =>
  fileURLToPath(new URL(`../../apps/${name}`, import.meta.url));
const wide = { viewport: { width: 1440, height: 900 } };
const schemes = ["light", "dark"] as const;

const platform = await startPlatform({
  apps: appsDir(app("agents"), app("machines")),
  env: { OPENROUTER_API_KEY: "", HOME: tempDir("home") },
});
let browser: Browser | undefined;
try {
  await platform.waitFor(/\[agents\] ready/, 60_000);
  await platform.waitFor(/\[machines\] ready/, 60_000);
  browser = await launch("chromium");
  const context = async (options: BrowserContextOptions, from?: Page) =>
    (
      await browser!.newContext({
        ...options,
        ...(from ? { storageState: await from.context().storageState() } : {}),
      })
    ).newPage();
  const shot = async (page: Page, name: string, scheme: string) => {
    // Away from the rows, so that nothing is drawn hovered.
    await page.mouse.move(1439, 899);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-${scheme}.png` });
  };
  const frame = (page: Page) => page.frameLocator("iframe.app-frame");
  const rail = (page: Page, name: string) =>
    page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("link", { name, exact: true });

  // Setup, before the owner's account is made, in both schemes; then Ada makes it.
  for (const scheme of schemes) {
    const page = await context({ ...wide, colorScheme: scheme });
    await page.goto(`${platform.url}/setup/${platform.setupToken}`);
    await page
      .getByRole("heading", { name: "Create the owner account" })
      .waitFor();
    await shot(page, "setup", scheme);
    await page.context().close();
  }
  const ada = await context(wide);
  await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
  await ada.getByLabel("Name").fill("Ada Lovelace");
  await ada.getByLabel("Email").fill("ada@example.com");
  await ada.getByLabel("Password").fill("correct horse");
  await ada.getByRole("button", { name: "Create account" }).click();
  await rail(ada, "Settings").waitFor();

  // A thread in Agents, on the echo model.
  await rail(ada, "Agents").click();
  await frame(ada)
    .getByText("What should we work on?")
    .waitFor({ timeout: 30_000 });
  const agentsHome = ada.url();
  await frame(ada)
    .getByRole("textbox")
    .first()
    .fill("Sketch the hinges for the workshop door");
  await ada.keyboard.press("Enter");
  await frame(ada)
    .getByText(/You said:/)
    .first()
    .waitFor({ timeout: 30_000 });
  const thread = ada.url();

  for (const scheme of schemes) {
    const page = await context({ ...wide, colorScheme: scheme }, ada);
    await page.goto(agentsHome);
    await frame(page)
      .getByText("What should we work on?")
      .waitFor({ timeout: 30_000 });
    await shot(page, "agents-new", scheme);
    await page.goto(thread);
    await frame(page)
      .getByText(/You said:/)
      .first()
      .waitFor({ timeout: 30_000 });
    await shot(page, "agents-thread", scheme);

    await page.goto(`${platform.url}/a/machines/`);
    await frame(page).locator("[data-machine-row]").first().waitFor();
    await shot(page, "machines", scheme);

    await page.goto(`${platform.url}/settings`);
    await page
      .getByRole("button", { name: "Create an invitation link" })
      .waitFor();
    await shot(page, "settings", scheme);
    await page
      .getByRole("button", { name: "Create an invitation link" })
      .click();
    await page.getByLabel("Invitation link").waitFor();
    await shot(page, "settings-invite", scheme);
    await page.context().close();

    const signedOut = await context({ ...wide, colorScheme: scheme });
    await signedOut.goto(`${platform.url}/`);
    await signedOut.getByRole("heading", { name: "Sign in" }).waitFor();
    await shot(signedOut, "sign-in", scheme);
    await signedOut.context().close();
  }
} finally {
  await browser?.close();
  await cleanUp();
}
