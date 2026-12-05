/**
 * The two-person scenario, on Agents in the installed package (`pnpm check:package`, which
 * sets `BB_BOX_PACKAGE_DIR`), in Chromium, Firefox and WebKit at once: the package started with
 * its own apps; Ada makes the owner's account and invites Bea; each lands on Agents, the first app; a thread
 * Ada starts on the echo model reaches Bea's page without a reload, and so does what Ada writes
 * next; only a thread's creator writes in it, so Bea starts one of her own, which has no machine
 * and is answered all the same, and it reaches Ada's page; Ada removes Bea, and Bea's page is
 * signed out. No page says an uncaught error.
 */
import type { Browser, Locator, Page } from "playwright-core";
import { afterAll, describe, type ExpectStatic, test } from "vitest";
import { engines, launch } from "../../platform/test/browsers.ts";
import {
  cleanUp,
  packageDir,
  startPlatform,
  tempDir,
} from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");

/** The scenario's name, which check.ts looks for once in each engine. */
const scenario =
  "Ada invites Bea; a thread in Agents reaches each of them live";

afterAll(cleanUp);

type Someone = { page: Page; errors: string[] };

const rail = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name, exact: true });
const app = (one: Someone) => one.page.frameLocator("iframe.app-frame");
const composer = (one: Someone) => app(one).getByRole("textbox").first();

/**
 * Sends what the composer holds, pressing Enter again until it has left the composer: in WebKit
 * a press made just after the page was opened can be lost (agents/apps/web/test/frame/join.test.ts
 * says the same). A press that sent empties the composer, so nothing is sent twice.
 */
const send = async (expect: ExpectStatic, one: Someone, text: string) => {
  await composer(one).fill(text);
  for (let tries = 0; tries < 5; tries++) {
    await one.page.keyboard.press("Enter");
    const sent = await expect
      .poll(async () => (await composer(one).innerText()).trim(), {
        timeout: 5_000,
      })
      .toBe("")
      .then(
        () => true,
        () => false,
      );
    if (sent) return;
    await composer(one).focus();
  }
  throw new Error(`"${text}" stayed in the composer.`);
};

const signUp = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
};

const shows = (where: Locator, timeout = 30_000) =>
  where.first().waitFor({ timeout });

// The engines side by side: each its own platform, on a block of ports of its own, and its own
// browser.
for (const engine of engines) {
  describe.concurrent(engine, () => {
    // The engines run at once: each test uses its own `expect`.
    test(scenario, async ({ expect }) => {
      // The package's own apps, on the echo model whatever this machine's environment holds.
      const platform = await startPlatform({
        env: {
          OPENROUTER_API_KEY: "",
          ANTHROPIC_API_KEY: "",
          HOME: tempDir("home"),
        },
      });
      let browser: Browser | undefined;
      try {
        await platform.waitFor(/\[agents\] ready/, 60_000);
        browser = await launch(engine);
        const someone = async (): Promise<Someone> => {
          const context = await browser!.newContext({
            viewport: { width: 1280, height: 800 },
          });
          const one: Someone = { page: await context.newPage(), errors: [] };
          one.page.on("pageerror", (error) => one.errors.push(error.message));
          return one;
        };
        const ada = await someone();
        const bea = await someone();

        await ada.page.goto(`${platform.url}/setup/${platform.setupToken}`);
        await signUp(ada.page, "Ada", "ada@example.com");
        await shows(ada.page.getByRole("heading", { name: "Recent" }));
        await rail(ada.page, "Agents").click();
        await shows(app(ada).getByText("What should we work on?"));
        // Where in the app is the app's own business (Agents moves on to a draft's address).
        expect(new URL(ada.page.url()).pathname.startsWith("/a/agents/")).toBe(
          true,
        );
        await rail(ada.page, "Settings").click();
        await ada.page
          .getByRole("button", { name: "Create an invitation link" })
          .click();
        const link = await ada.page.getByLabel("Invitation link").inputValue();
        await bea.page.goto(link);
        await bea.page
          .getByRole("heading", { name: "Join Ada's workspace" })
          .waitFor();
        await signUp(bea.page, "Bea", "bea@example.com");
        await bea.page
          .getByRole("button", { name: "Bea (member)", exact: true })
          .waitFor();

        await rail(bea.page, "Agents").click();
        await shows(app(bea).getByText("No threads yet"));
        expect(new URL(bea.page.url()).pathname.startsWith("/a/agents/")).toBe(
          true,
        );
        await rail(ada.page, "Agents").click();
        await shows(app(ada).getByText("What should we work on?"));
        await shows(app(ada).getByText("Echo", { exact: true }));

        // Ada starts a thread; it reaches Bea's Inbox without a reload, answered.
        await send(expect, ada, "hello");
        await shows(app(ada).getByText("You said: hello"));
        const row = app(bea).locator("[data-thread-item]");
        await shows(row);
        await row.first().click();
        await shows(app(bea).getByText("You said: hello"));

        // What Ada writes next reaches Bea's page too.
        await send(expect, ada, "hello again");
        await shows(app(bea).getByText("You said: hello again"));

        // Only a thread's creator writes in it: Bea starts a thread of her own. She has no
        // computer, so it has no machine, and the echo model answers all the same. It reaches
        // Ada's Inbox without a reload.
        await app(bea).getByTestId("sidebar-new-thread").click();
        await shows(app(bea).getByText("What should we work on?"));
        await send(expect, bea, "Hello from Bea");
        await shows(app(bea).getByText("You said: Hello from Bea"));
        const beas = app(ada).locator("[data-thread-item]", {
          hasText: "Hello from Bea",
        });
        await shows(beas);
        await beas.click();
        await shows(app(ada).getByText("You said: Hello from Bea"));

        // Ada removes Bea (asked first): Bea's page is signed out.
        await rail(ada.page, "Settings").click();
        await ada.page
          .getByRole("button", { name: "More actions for Bea" })
          .click();
        await ada.page.getByRole("menuitem", { name: "Remove" }).click();
        await ada.page
          .getByRole("alertdialog", { name: "Remove Bea?" })
          .getByRole("button", { name: "Remove" })
          .click();
        await bea.page
          .getByRole("heading", { name: "Sign in" })
          .waitFor({ timeout: 30_000 });

        expect(ada.errors).toEqual([]);
        expect(bea.errors).toEqual([]);
      } finally {
        await browser?.close();
        await platform.stop();
      }
    });
  });
}
