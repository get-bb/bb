/** Setup, Home, the rail, and two members using Machines in the installed package. */
import type { Page } from "playwright-core";
import { afterAll, describe, test } from "vitest";
import { engines, launch } from "../../platform/test/browsers.ts";
import {
  cleanUp,
  packageDir,
  startPlatform,
  tempDir,
} from "../../platform/test/platform.ts";

if (packageDir === undefined)
  throw new Error("Run these with pnpm check:package.");

const scenario = "Ada invites Bea, shares a computer live, and removes Bea";
afterAll(cleanUp);

const rail = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name, exact: true });
const machines = (page: Page) => page.frameLocator("iframe.app-frame");
const server = (page: Page) =>
  machines(page).locator('[data-machine-row="server"]');
const signUp = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByRole("heading", { name: "Recent" }).waitFor();
};

for (const engine of engines) {
  describe.concurrent(engine, () => {
    test(scenario, async ({ expect }) => {
      const platform = await startPlatform({ env: { HOME: tempDir("home") } });
      const browser = await launch(engine);
      try {
        const errors: string[] = [];
        const someone = async () => {
          const page = await browser.newPage({
            viewport: { width: 1280, height: 800 },
          });
          page.on("pageerror", (error) => errors.push(error.message));
          return page;
        };
        const ada = await someone();
        const bea = await someone();
        await ada.goto(platform.url + "/setup/" + platform.setupToken);
        await signUp(ada, "Ada", "ada@example.com");
        expect(new URL(ada.url()).pathname).toBe("/");
        await rail(ada, "Machines").click();
        await server(ada).waitFor();
        expect(new URL(ada.url()).pathname).toBe("/a/machines/");

        // Search opened from a frame uses the shell's current member and
        // includes items supplied by the app, not just the app's name.
        await machines(ada)
          .getByRole("textbox", { name: "Pairing code" })
          .press("Control+k");
        await ada.getByRole("combobox").fill("server");
        await ada
          .getByRole("option", { name: /server/i })
          .first()
          .waitFor();
        await ada.keyboard.press("Escape");

        await rail(ada, "Settings").click();
        await ada
          .getByRole("button", { name: "Create an invitation link" })
          .click();
        await bea.goto(await ada.getByLabel("Invitation link").inputValue());
        await bea
          .getByRole("heading", { name: "Join Ada's workspace" })
          .waitFor();
        await signUp(bea, "Bea", "bea@example.com");
        await rail(bea, "Machines").click();
        await machines(bea)
          .getByText("No computers yet", { exact: false })
          .waitFor();

        await rail(ada, "Machines").click();
        await server(ada).getByRole("button", { name: "Share server" }).click();
        const share = machines(ada).getByRole("dialog");
        const withBea = share.getByRole("switch", { name: "Bea", exact: true });
        await withBea.click();
        // Bea's open frame learns about the server without a reload; it remains Ada's.
        await server(bea).waitFor();
        expect(await server(bea).getByRole("button").count()).toBe(0);
        await withBea.click();
        await server(bea).waitFor({ state: "detached" });
        await share.getByRole("button", { name: "Done" }).click();

        await rail(ada, "Settings").click();
        await ada.getByRole("button", { name: "More actions for Bea" }).click();
        await ada.getByRole("menuitem", { name: "Remove" }).click();
        await ada
          .getByRole("alertdialog", { name: "Remove Bea?" })
          .getByRole("button", { name: "Remove" })
          .click();
        await bea.getByRole("heading", { name: "Sign in" }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
        await platform.stop();
      }
    });
  });
}
