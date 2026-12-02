/**
 * The shell and hello in real browsers, against a real platform: sign up, open hello from the
 * rail, see the greeting and your name, change it as the owner, be refused as a member, and
 * reload on hello's own route. In Chromium, Firefox and WebKit.
 */
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, launch } from "./browsers.ts";
import { appsDir, cleanUp, helloApp, type Running, startPlatform } from "./platform.ts";

afterAll(cleanUp);

const fillAndSubmit = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
};

for (const engine of engines) {
  describe(engine, () => {
    let platform: Running;
    let browser: Browser;

    beforeAll(async () => {
      platform = await startPlatform({ apps: appsDir(helloApp) });
      await platform.waitFor(/\[hello\] ready/);
      browser = await launch(engine);
    });
    afterAll(async () => {
      await browser?.close();
    });

    test("sign up, open hello, greet as owner, be refused as member, reload on a route", async () => {
      const ada = await (await browser.newContext()).newPage();
      await ada.goto(`${platform.url}/`);
      await ada.getByRole("heading", { name: "Set up this workspace" }).waitFor();
      await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada.getByRole("heading", { name: "Create the owner account" }).waitFor();
      await fillAndSubmit(ada, "Ada", "ada@example.com");
      await ada.getByText("Ada (owner)").waitFor();

      // Open hello from the rail.
      await ada
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Hello" })
        .click();
      expect(new URL(ada.url()).pathname).toBe("/a/hello/");
      const frame = ada.frameLocator("iframe.app-frame");
      await frame.getByText("You are Ada (owner).").waitFor();
      expect(await frame.locator("#greeting").textContent()).toBe("Hello");

      // Change the greeting; a rude one is refused by hello itself.
      await frame.getByLabel("New greeting").fill("Good morning");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await expect.poll(() => frame.locator("#greeting").textContent()).toBe("Good morning");
      await frame.getByLabel("New greeting").fill("Shut up");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await frame.getByText("TooRude: That greeting is too rude.").waitFor();

      // hello's own route: the shell's address follows it, and a reload lands on it again.
      await frame.getByRole("link", { name: "Sandbox" }).click();
      await frame.getByText("Origin: null").waitFor();
      await frame.getByText(/localStorage: blocked \(SecurityError\)/).waitFor();
      await expect.poll(() => new URL(ada.url()).pathname).toBe("/a/hello/sandbox");
      await expect.poll(() => ada.title()).toBe("Hello: sandbox");
      await ada.reload();
      await ada.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();
      // Back goes to the greeting, inside the same frame.
      await ada
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Hello" })
        .click();
      await ada.frameLocator("iframe.app-frame").locator("#greeting").waitFor();
      await ada.goBack();
      await expect.poll(() => new URL(ada.url()).pathname).toBe("/a/hello/sandbox");
      await ada.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();

      // An app's page opened outside a frame goes to the shell.
      const tab = await ada.context().newPage();
      await tab.goto(`${platform.url}/apps/hello/sandbox`);
      expect(new URL(tab.url()).pathname).toBe("/a/hello/sandbox");
      await tab.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();
      await tab.close();

      // A member joins with a link and is refused when changing the greeting.
      await ada
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Members" })
        .click();
      await ada.getByRole("button", { name: "Create an invitation link" }).click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      const bea = await (await browser.newContext()).newPage();
      await bea.goto(link);
      await bea.getByRole("heading", { name: "Join Ada's workspace" }).waitFor();
      await fillAndSubmit(bea, "Bea", "bea@example.com");
      await bea.getByText("Bea (member)").waitFor();
      await bea
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Hello" })
        .click();
      const beaFrame = bea.frameLocator("iframe.app-frame");
      await beaFrame.getByText("You are Bea (member).").waitFor();
      expect(await beaFrame.locator("#greeting").textContent()).toBe("Good morning");
      await beaFrame.getByLabel("New greeting").fill("Hi");
      await beaFrame.getByRole("button", { name: "Change the greeting" }).click();
      await beaFrame.getByText('Forbidden: You need "Change the greeting" for this.').waitFor();
    });
  });
}
