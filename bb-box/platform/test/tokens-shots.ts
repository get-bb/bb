/**
 * Pictures of Tokens in Settings, for a person to look at: not a test. It starts the platform
 * from source, makes a few tokens as the owner and a member would, uses one, and writes PNG files
 * into the folder given, in Chromium, in light and dark and at a phone's width: the list, a new
 * token shown once with the ways to use it, and the question before ending one; and a member's
 * own list.
 *
 *   BB_BOX_TEST_PORT=21100 node test/tokens-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell.
 */
import { mkdirSync } from "node:fs";
import type { BrowserContextOptions, Page } from "playwright-core";
import { launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  helloApp,
  startPlatform,
  Person,
} from "./platform.ts";

const out = process.argv[2] ?? "/tmp/tokens-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

const platform = await startPlatform({ apps: appsDir(helloApp) });
const browser = await launch("chromium");
try {
  const ada = new Person(platform.url);
  await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  const { body: invitation } = await ada.call("POST", "/shell/invitations");
  const bea = new Person(platform.url);
  await bea.signUp("Bea Bird", "bea@example.com", {
    invitation: invitation.token,
  });
  const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id;
  const make = async (person: Person, name: string, days: number) =>
    (await person.call("POST", "/shell/tokens", { name, days })).body;
  const laptop = await make(ada, "Laptop", 90);
  await make(ada, "Deploys from CI", 365);
  await make(bea, "Notes script", 30);
  await fetch(`${platform.url}/api/w/${workspace}/apis`, {
    headers: { authorization: `Bearer ${laptop.token}` },
  });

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
    await page.goto(`${platform.url}/settings/tokens`);
    await page.locator("[data-token-row]").first().waitFor();
    await page.waitForTimeout(400);
    await page
      .getByRole("heading", { name: "Tokens", exact: true, level: 2 })
      .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(200);
    return page;
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/${name}.png` });

  for (const [name, options] of [
    ["tokens-light", wide],
    ["tokens-dark", { ...wide, colorScheme: "dark" as const }],
    ["tokens-phone", phone],
    ["tokens-phone-dark", { ...phone, colorScheme: "dark" as const }],
  ] as const) {
    const page = await open(options);
    await shot(page, name);

    await page.getByRole("button", { name: "New token" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Work laptop");
    await page.waitForTimeout(300);
    await shot(page, `${name}-new`);
    await page.getByRole("button", { name: "Make token" }).click();
    await page.getByText("Copy it now: it will not be shown again.").waitFor();
    await page.waitForTimeout(400);
    await shot(page, `${name}-shown-once`);
    await page.getByRole("button", { name: "Done" }).click();
    await page.waitForTimeout(300);

    const menu = page.getByRole("button", { name: "More actions for Laptop" });
    if ((await menu.count()) > 0) {
      await menu.click();
      await page.getByRole("menuitem", { name: "End" }).click();
    } else {
      await page.getByRole("button", { name: "End Laptop" }).click();
    }
    await page.getByRole("alertdialog").waitFor();
    await page.waitForTimeout(400);
    await shot(page, `${name}-end`);
    await page.keyboard.press("Escape");
    await page.context().close();
    // The next pictures start from the same list.
    for (const token of (await ada.call("GET", "/shell/tokens")).body.tokens)
      if (token.name === "Work laptop")
        await ada.call("DELETE", `/shell/tokens/${token.id}`);
  }
  // A member's own list: hers alone.
  const context = await browser.newContext(wide);
  await context.addCookies(
    [...bea.cookies].map(([name, value]) => ({
      name,
      value,
      url: platform.url,
    })),
  );
  const member = await context.newPage();
  await member.goto(`${platform.url}/settings/tokens`);
  await member.locator("[data-token-row]").first().waitFor();
  await member.waitForTimeout(400);
  await shot(member, "tokens-member");
  await context.close();
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await cleanUp();
}
