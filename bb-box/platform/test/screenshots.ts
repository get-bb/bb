/**
 * Pictures of the shell, for a person to look at beside Do Code's: not a test. It starts the
 * platform from source with Do Code (on the echo model), hello, and the `drawn` fixture (an app
 * with an icon of its own), and writes /tmp/bbn-shell-<n>-<what>.png in Chromium.
 *
 *   BB_BOX_TEST_PORT=20400 node test/screenshots.ts [folder]
 *
 * Run `pnpm build` first: the platform serves the built shell, and Do Code its built page.
 */
import { fileURLToPath } from "node:url";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  helloApp,
  startPlatform,
  tempDir,
} from "./platform.ts";

const out = process.argv[2] ?? "/tmp";
const app = (name: string) =>
  fileURLToPath(new URL(`../../apps/${name}`, import.meta.url));
const wide = { viewport: { width: 1440, height: 900 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

const platform = await startPlatform({
  apps: appsDir(app("do-code"), helloApp, fixture("apps", "drawn")),
  env: { OPENROUTER_API_KEY: "", HOME: tempDir("home") },
});
let browser: Browser | undefined;
try {
  await platform.waitFor(/\[hello\] ready/);
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  browser = await launch("chromium");
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/bbn-shell-${name}.png` });
  const context = async (options: BrowserContextOptions, from?: Page) =>
    (
      await browser!.newContext({
        ...options,
        ...(from ? { storageState: await from.context().storageState() } : {}),
      })
    ).newPage();
  const rail = (page: Page, name: string) =>
    page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("link", { name, exact: true });
  const signUp = async (page: Page, name: string, email: string) => {
    await page.getByLabel("Name").fill(name);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct horse");
    await page.getByRole("button", { name: "Create account" }).click();
    await rail(page, "Settings").waitFor();
  };
  const frame = (page: Page) => page.frameLocator("iframe.app-frame");

  const ada = await context(wide);
  await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
  await ada
    .getByRole("heading", { name: "Create the owner account" })
    .waitFor();
  await ada.waitForTimeout(300);
  await shot(ada, "1-setup");
  await signUp(ada, "Ada Lovelace", "ada@example.com");

  // A thread in Do Code, so that the app shows something.
  await rail(ada, "Do Code").click();
  await frame(ada)
    .getByText("What should we work on?")
    .waitFor({ timeout: 30_000 });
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
  await ada.mouse.move(700, 450);
  await ada.waitForTimeout(500);
  await shot(ada, "3-workspace-light");

  const dark = await context({ ...wide, colorScheme: "dark" }, ada);
  await dark.goto(thread);
  await frame(dark)
    .getByText(/You said:/)
    .first()
    .waitFor();
  await dark.waitForTimeout(500);
  await shot(dark, "4-workspace-dark");
  await dark.context().close();

  // Someone else in the workspace, by an invitation link.
  await rail(ada, "Settings").click();
  await ada.getByRole("button", { name: "Create an invitation link" }).click();
  const link = await ada.getByLabel("Invitation link").inputValue();
  const bea = await context(wide);
  await bea.goto(link);
  await bea.getByRole("heading", { name: /^Join / }).waitFor();
  await signUp(bea, "Bea Hopper", "bea@example.com");
  await bea.context().close();

  const members = await context(wide, ada);
  await members.goto(`${platform.url}/settings`);
  await members.getByRole("button", { name: "Remove Bea Hopper" }).waitFor();
  await members.waitForTimeout(300);
  await shot(members, "5-members");
  await members
    .getByRole("button", { name: "Create an invitation link" })
    .click();
  await members.getByLabel("Invitation link").waitFor();
  await members.waitForTimeout(300);
  await shot(members, "6-invite");
  await members.context().close();

  const signedOut = await context(wide);
  await signedOut.goto(`${platform.url}/`);
  await signedOut.getByRole("heading", { name: "Sign in" }).waitFor();
  await signedOut.waitForTimeout(300);
  await shot(signedOut, "2-signin");
  await signedOut.context().close();

  for (const scheme of ["light", "dark"] as const) {
    const page = await context({ ...phone, colorScheme: scheme }, ada);
    await page.goto(thread);
    await frame(page)
      .getByText(/You said:/)
      .filter({ visible: true })
      .first()
      .waitFor();
    await page.waitForTimeout(500);
    await shot(page, scheme === "light" ? "7-phone-light" : "8-phone-dark");
    await page.context().close();
  }

  await rail(ada, "Do Code").click();
  await ada.getByRole("button", { name: "Ada Lovelace (owner)" }).click();
  await ada.getByRole("menuitem", { name: "Sign out" }).waitFor();
  await ada.waitForTimeout(400);
  await shot(ada, "9-account-menu");
} finally {
  await browser?.close();
  await cleanUp();
}
