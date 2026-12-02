/**
 * The shell and its apps in real browsers, against a real platform, in Chromium, Firefox and
 * WebKit (WebKit on Linux is Playwright's WebKit, Safari's engine, not Safari).
 */
import { createServer } from "node:http";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  helloApp,
  portBase,
  type Running,
  startPlatform,
} from "./platform.ts";

afterAll(cleanUp);

const fillAndSubmit = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
};

const rail = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Apps" }).getByRole("link", { name, exact: true });

/** Another site, for frames to try to reach: it counts the requests it gets. */
const elsewherePort = portBase + 58;

for (const engine of engines) {
  describe(engine, () => {
    let platform: Running;
    let browser: Browser;
    let ada: Page;
    let bea: Page;

    beforeAll(async () => {
      platform = await startPlatform({
        apps: appsDir(
          helloApp,
          ...["leaver", "pictures", "hopper", "spy"].map((name) => fixture("apps", name)),
        ),
      });
      await platform.waitFor(/\[hello\] ready/);
      browser = await launch(engine);
    });
    afterAll(async () => {
      await browser?.close();
    });

    test("sign up, open hello, greet as owner, be refused as member, reload on a route", async () => {
      ada = await (await browser.newContext()).newPage();
      await ada.goto(`${platform.url}/`);
      await ada.getByRole("heading", { name: "Set up this workspace" }).waitFor();
      await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada.getByRole("heading", { name: "Create the owner account" }).waitFor();
      await fillAndSubmit(ada, "Ada", "ada@example.com");
      await ada.getByText("Ada (owner)").waitFor();

      await rail(ada, "Hello").click();
      expect(new URL(ada.url()).pathname).toBe("/a/hello/");
      const frame = ada.frameLocator("iframe.app-frame");
      await frame.getByText("You are Ada (owner).").waitFor();
      expect(await frame.locator("#greeting").textContent()).toBe("Hello");

      await frame.getByLabel("New greeting").fill("Good morning");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await expect.poll(() => frame.locator("#greeting").textContent()).toBe("Good morning");
      await frame.getByLabel("New greeting").fill("Shut up");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await frame.getByText("TooRude: That greeting is too rude.").waitFor();

      await frame.getByRole("link", { name: "Sandbox" }).click();
      await frame.getByText("Origin: null").waitFor();
      await frame.getByText(/localStorage: blocked \(SecurityError\)/).waitFor();
      await expect.poll(() => new URL(ada.url()).pathname).toBe("/a/hello/sandbox");
      await expect.poll(() => ada.title()).toBe("Hello: sandbox");
      await ada.reload();
      await ada.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();
      await rail(ada, "Hello").click();
      await ada.frameLocator("iframe.app-frame").locator("#greeting").waitFor();
      await ada.goBack();
      await expect.poll(() => new URL(ada.url()).pathname).toBe("/a/hello/sandbox");
      await ada.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();

      const tab = await ada.context().newPage();
      await tab.goto(`${platform.url}/apps/hello/sandbox`);
      expect(new URL(tab.url()).pathname).toBe("/a/hello/sandbox");
      await tab.frameLocator("iframe.app-frame").getByText("Origin: null").waitFor();
      await tab.close();

      await rail(ada, "Members").click();
      await ada.getByRole("button", { name: "Create an invitation link" }).click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      bea = await (await browser.newContext()).newPage();
      await bea.goto(link);
      await bea.getByRole("heading", { name: "Join Ada's workspace" }).waitFor();
      await fillAndSubmit(bea, "Bea", "bea@example.com");
      await bea.getByText("Bea (member)").waitFor();
      await rail(bea, "Hello").click();
      const beaFrame = bea.frameLocator("iframe.app-frame");
      await beaFrame.getByText("You are Bea (member).").waitFor();
      expect(await beaFrame.locator("#greeting").textContent()).toBe("Good morning");
      await beaFrame.getByLabel("New greeting").fill("Hi");
      await beaFrame.getByRole("button", { name: "Change the greeting" }).click();
      await beaFrame.getByText('Forbidden: You need "Change the greeting" for this.').waitFor();
    });

    test("live: one adds to the counter and the other sees it; ticks and the echo socket", async () => {
      await rail(ada, "Hello").click();
      const adaFrame = ada.frameLocator("iframe.app-frame");
      const beaFrame = bea.frameLocator("iframe.app-frame");
      await adaFrame.locator("#count").waitFor();
      await beaFrame.locator("#count").waitFor();
      const before = Number(await beaFrame.locator("#count").textContent());
      await adaFrame.getByRole("button", { name: "Add one" }).click();
      await adaFrame.getByRole("button", { name: "Add one" }).click();
      // Bea's count changes without a reload.
      await expect.poll(() => beaFrame.locator("#count").textContent()).toBe(String(before + 2));

      await adaFrame.getByRole("link", { name: "Live" }).click();
      await adaFrame.getByText(/Ticks: [1-9]/).waitFor();
      await adaFrame.getByLabel("Message").fill("hi there");
      await adaFrame.getByRole("button", { name: "Send" }).click();
      await adaFrame.getByText("Echo: hi there").waitFor();
      await adaFrame.getByText(/Ticks: [2-9]/).waitFor();
    });

    test("removing a member signs their page out", async () => {
      // Bea has hello open, with its event connection.
      await bea.frameLocator("iframe.app-frame").locator("#count").waitFor();
      await rail(ada, "Members").click();
      await ada.getByRole("button", { name: "Remove Bea" }).click();
      await bea.getByRole("heading", { name: "Sign in" }).waitFor({ timeout: 5000 });
    });

    test("a frame cannot be taken to another site", async () => {
      let reached = 0;
      const elsewhere = createServer((_, response) => {
        reached++;
        response.end("<p>elsewhere</p>");
      });
      await new Promise<void>((resolve) => elsewhere.listen(elsewherePort, "127.0.0.1", resolve));
      try {
        await ada.goto(`${platform.url}/a/leaver/${elsewherePort}`);
        await ada.waitForTimeout(1500);
        expect(reached).toBe(0);
      } finally {
        elsewhere.close();
      }
    });

    test("a file of the app that the frame navigates to cannot act as the shell", async () => {
      for (const path of ["/a/pictures/go", "/a/pictures/x.svg"]) {
        const page = await ada.context().newPage();
        await page.addInitScript(() => {
          (window as unknown as { seen: unknown[] }).seen = [];
          window.addEventListener("message", (event) =>
            (window as unknown as { seen: unknown[] }).seen.push(event.data),
          );
        });
        await page.goto(`${platform.url}${path}`);
        // The picture's script ran (it reports back), but sandboxed: it could not reach the
        // shell's document, and its request as the shell got nowhere.
        await expect
          .poll(() =>
            page.evaluate(
              () =>
                (window as unknown as { seen: Array<{ pictures?: unknown }> }).seen.filter(
                  (m) => "pictures" in m,
                ).length,
            ),
          )
          .toBeGreaterThan(0);
        const seen = await page.evaluate(
          () => (window as unknown as { seen: Array<{ pictures?: unknown }> }).seen,
        );
        expect(
          seen.filter((m) => "pictures" in m).map((m) => m.pictures),
          path,
        ).not.toContain(200);
        expect(
          seen.find((m) => m.pictures === "ran"),
          path,
        ).toMatchObject({ origin: "null" });
        expect(await page.evaluate(() => document.body.dataset["pwned"]), path).toBeUndefined();
        await page.close();
      }
    });

    test("a frame that navigates itself to another app's page gets no token", async () => {
      const page = await ada.context().newPage();
      const said: string[] = [];
      page.on("console", (message) => said.push(message.text()));
      const tokens: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/shell/token")) tokens.push(request.url());
      });
      await page.goto(`${platform.url}/a/hopper/hop`);
      // The shell rebuilds the frame at hopper's own address, where hopper stays.
      await page.frameLocator("iframe.app-frame").getByText("Hopper has its init.").waitFor();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/hopper/");
      await page.waitForTimeout(500);
      // The other app's page did load in the frame, and got nothing.
      expect(said).toContain("SPY LOADED");
      expect(said.filter((line) => line.startsWith("SPY GOT"))).toEqual([]);
      await page.close();
    });
  });
}
