/**
 * The shell and its apps in real browsers, against a real platform: one engine's tests, which
 * `browser-chromium.test.ts`, `browser-firefox.test.ts` and `browser-webkit.test.ts` run, one
 * engine each, so that vitest runs the three side by side, each file in its own worker on its
 * own block of ports (WebKit on Linux is Playwright's WebKit, Safari's engine, not Safari).
 * `browser.test.ts` holds the tests that are not one engine's.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { type Browser, type Page, type Request } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Engine, engines, launch } from "./browsers.ts";
import {
  appsDir,
  fixture,
  frameCall,
  helloApp,
  Person,
  type Running,
  startPlatform,
} from "./platform.ts";

const fillAndSubmit = async (page: Page, name: string, email: string) => {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
};

const rail = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name, exact: true });

/** The account's entry in the rail, which is named for the person signed in and their role. */
const signedInAs = (page: Page, who: string) =>
  page.getByRole("button", { name: who, exact: true }).waitFor();

const signIn = async (page: Page, email: string) => {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Sign in" }).click();
};

/** The rail's entries in order, by name, and which of them is marked as open. */
const entries = (page: Page) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .locator("a, button")
    .evaluateAll((all) =>
      all.map((entry) => ({
        name: entry.getAttribute("aria-label"),
        open: entry.getAttribute("aria-current") === "page",
      })),
    );
const appNames = [
  "Door",
  "Drawn",
  "Hello",
  "Hopper",
  "Leaver",
  "Loose",
  "Pictures",
  "Router",
  "Spy",
];

/**
 * Listens on a port of the system's choosing, for another site that frames try to reach: the
 * engines' files run at once, and each needs its own.
 */
export const listenAnywhere = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );

export const browserSuite = (engine: Engine) =>
  describe.runIf(engines.includes(engine))(engine, () => {
    let platform: Running;
    let browser: Browser;
    let ada: Page;
    let bea: Page;

    beforeAll(async () => {
      platform = await startPlatform({
        apps: appsDir(
          helloApp,
          ...[
            "leaver",
            "pictures",
            "hopper",
            "spy",
            "door",
            "loose",
            "router",
            "drawn",
          ].map((name) => fixture("apps", name)),
        ),
      });
      await platform.waitFor(/\[hello\] ready/);
      browser = await launch(engine);
    });
    // The engine's platform is stopped once its tests are done, so that its block of ports is
    // free for the files after it (vitest.config.ts).
    afterAll(async () => {
      await browser?.close();
      await platform?.stop();
    });

    test("sign up, open hello, greet as owner, be refused as member, reload on a route", async () => {
      ada = await (await browser.newContext()).newPage();
      await ada.goto(`${platform.url}/`);
      await ada
        .getByRole("heading", { name: "Set up this workspace" })
        .waitFor();
      await ada.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada
        .getByRole("heading", { name: "Set up this workspace" })
        .waitFor();
      await fillAndSubmit(ada, "Ada", "ada@example.com");
      await signedInAs(ada, "Ada (owner)");

      await rail(ada, "Hello").click();
      expect(new URL(ada.url()).pathname).toBe("/a/hello/");
      const frame = ada.frameLocator("iframe.app-frame");
      await frame.getByText("You are Ada (owner).").waitFor();
      await frame.getByLabel("New greeting").press("Control+k");
      await ada.getByRole("combobox").fill("Hello");
      await ada.getByRole("option").first().waitFor();
      await ada.keyboard.press("Escape");
      expect(await frame.locator("#greeting").textContent()).toBe("Hello");

      await frame.getByLabel("New greeting").fill("Good morning");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await expect
        .poll(() => frame.locator("#greeting").textContent())
        .toBe("Good morning");
      await frame.getByLabel("New greeting").fill("Shut up");
      await frame.getByRole("button", { name: "Change the greeting" }).click();
      await frame.getByText("TooRude: That greeting is too rude.").waitFor();

      await frame.getByRole("link", { name: "Sandbox" }).click();
      await frame.getByText("Origin: null").waitFor();
      await frame
        .getByText(/localStorage: blocked \(SecurityError\)/)
        .waitFor();
      await expect
        .poll(() => new URL(ada.url()).pathname)
        .toBe("/a/hello/sandbox");
      await expect.poll(() => ada.title()).toBe("Hello: sandbox");
      await ada.reload();
      await ada
        .frameLocator("iframe.app-frame")
        .getByText("Origin: null")
        .waitFor();
      await rail(ada, "Hello").click();
      await ada.frameLocator("iframe.app-frame").locator("#greeting").waitFor();
      await ada.goBack();
      await expect
        .poll(() => new URL(ada.url()).pathname)
        .toBe("/a/hello/sandbox");
      await ada
        .frameLocator("iframe.app-frame")
        .getByText("Origin: null")
        .waitFor();

      const tab = await ada.context().newPage();
      await tab.goto(`${platform.url}/apps/hello/sandbox`);
      expect(new URL(tab.url()).pathname).toBe("/a/hello/sandbox");
      await tab
        .frameLocator("iframe.app-frame")
        .getByText("Origin: null")
        .waitFor();
      await tab.close();

      await rail(ada, "Settings").click();
      await ada
        .getByRole("button", { name: "Create an invitation link" })
        .click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      bea = await (await browser.newContext()).newPage();
      await bea.goto(link);
      await bea
        .getByRole("heading", { name: "Join Ada's workspace" })
        .waitFor();
      await fillAndSubmit(bea, "Bea", "bea@example.com");
      await signedInAs(bea, "Bea (member)");
      await rail(bea, "Hello").click();
      const beaFrame = bea.frameLocator("iframe.app-frame");
      await beaFrame.getByText("You are Bea (member).").waitFor();
      expect(await beaFrame.locator("#greeting").textContent()).toBe(
        "Good morning",
      );
      await beaFrame.getByLabel("New greeting").fill("Hi");
      await beaFrame
        .getByRole("button", { name: "Change the greeting" })
        .click();
      await beaFrame
        .getByText('Forbidden: You need "Change the greeting" for this.')
        .waitFor();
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
      await expect
        .poll(() => beaFrame.locator("#count").textContent())
        .toBe(String(before + 2));

      await adaFrame.getByRole("link", { name: "Live" }).click();
      await adaFrame.getByText(/Ticks: [1-9]/).waitFor();
      await adaFrame.getByLabel("Message").fill("hi there");
      await adaFrame.getByRole("button", { name: "Send" }).click();
      await adaFrame.getByText("Echo: hi there").waitFor();
      await adaFrame.getByText(/Ticks: [2-9]/).waitFor();
    });

    test("the last event of a burst reaches the page within a second, however long it is", async () => {
      // The backend's own token, to publish as hello does, with an event long enough that a
      // reader holding back the end of a write would show it only with the next keep-alive.
      const person = new Person(platform.url);
      await person.signIn("ada@example.com");
      const stats = await frameCall(
        platform.url,
        await person.frameToken("hello"),
        `/api/w/${(await person.call("GET", "/shell/me")).body.workspace.id}/app.bb.hello/internal.stats`,
      );
      const appToken = readFileSync(`/proc/${stats.body.pid}/environ`, "utf8")
        .split("\0")
        .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
        .slice("BB_APP_TOKEN=".length);
      await rail(bea, "Hello").click();
      const beaFrame = bea.frameLocator("iframe.app-frame");
      await beaFrame.locator("#count").waitFor();
      // Past the keep-alive just sent, if any, so that it cannot be what pushes the event out.
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (const value of [700_001, 700_002]) {
        const published = Date.now();
        const answer = await fetch(`${platform.url}/bb/publish`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${appToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            topic: "counter",
            event: { type: "count", value, padding: "x".repeat(2000) },
          }),
        });
        expect(answer.status).toBe(200);
        await expect
          .poll(() => beaFrame.locator("#count").textContent(), {
            timeout: 1000,
            interval: 20,
          })
          .toBe(String(value));
        expect(Date.now() - published).toBeLessThan(1000);
      }
    });

    test("after the platform restarts (stopped, then killed), open frames carry on without a reload", async () => {
      // A platform of its own, whose frame tokens live five seconds, so every call after the
      // restart is made with a token the frame had to get again.
      const env = { BB_BOX_FRAME_TOKEN_SECONDS: "5" };
      const apps = appsDir(helloApp);
      let own = await startPlatform({ apps, env, hold: true });
      const { dataDir, port } = own;
      await own.waitFor(/\[hello\] ready/);
      const owner = await (await browser.newContext()).newPage();
      await owner.goto(`${own.url}/setup/${own.setupToken}`);
      await fillAndSubmit(owner, "Ada", "ada@example.com");
      await signedInAs(owner, "Ada (owner)");
      await rail(owner, "Settings").click();
      await owner
        .getByRole("button", { name: "Create an invitation link" })
        .click();
      const link = await owner.getByLabel("Invitation link").inputValue();
      const member = await (await browser.newContext()).newPage();
      await member.goto(link);
      await fillAndSubmit(member, "Bea", "bea@example.com");
      await signedInAs(member, "Bea (member)");
      await rail(owner, "Hello").click();
      await rail(member, "Hello").click();
      const ownerFrame = owner.frameLocator("iframe.app-frame");
      const memberFrame = member.frameLocator("iframe.app-frame");
      await ownerFrame.locator("#count").waitFor();
      await memberFrame.locator("#count").waitFor();
      const count = async () =>
        Number(await memberFrame.locator("#count").textContent());

      // Stopped whatever happens: the block is held until the test is over.
      try {
        for (const signal of ["SIGTERM", "SIGKILL"] as const) {
          await own.stop(signal);
          // While it is down, the port is held by a listener that drops every connection, so
          // that no other test's backend, looking for a free port, takes it meanwhile.
          const down = createNetServer((socket) => socket.destroy());
          await new Promise<void>((resolve) =>
            down.listen(port, "127.0.0.1", resolve),
          );
          await new Promise((resolve) => setTimeout(resolve, 3000));
          await new Promise((resolve) => down.close(resolve));
          own = await startPlatform({ apps, env, dataDir, port });
          await own.waitFor(/\[hello\] ready/);
          // An increment by one shows on the other's page, twice: the second can only come as
          // an event on the new connection.
          for (let i = 0; i < 2; i++) {
            const before = await count();
            await ownerFrame.getByRole("button", { name: "Add one" }).click();
            await expect
              .poll(count, {
                timeout: 30_000,
                message: `${signal}, increment ${i + 1}`,
              })
              .toBe(before + 1);
          }
          // Hello's refusal line is there, and says nothing (it is not drawn while it says nothing).
          expect(await ownerFrame.locator("[role=alert]").textContent()).toBe(
            "",
          );
        }
      } finally {
        await own.stop();
      }
      await owner.context().close();
      await member.context().close();
    });

    test("an app opened while the platform is down appears once it is back, without a reload", async () => {
      const apps = appsDir(helloApp);
      let own = await startPlatform({ apps, hold: true });
      const { dataDir, port } = own;
      await own.waitFor(/\[hello\] ready/);
      const page = await (await browser.newContext()).newPage();
      try {
        await page.goto(`${own.url}/setup/${own.setupToken}`);
        await fillAndSubmit(page, "Ada", "ada@example.com");
        await signedInAs(page, "Ada (owner)");
        // A new workspace opens on its first app, Hello: go to Settings, so that Hello is
        // opened only once the platform is down.
        await rail(page, "Settings").click();
        await page
          .getByRole("heading", { name: "Settings", level: 1 })
          .waitFor();
        await page.evaluate(() => Object.assign(window, { notReloaded: true }));

        await own.stop();
        // Held by a listener that drops every connection, as in the restart test above.
        const down = createNetServer((socket) => socket.destroy());
        await new Promise<void>((resolve) =>
          down.listen(port, "127.0.0.1", resolve),
        );
        await rail(page, "Hello").click();
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await new Promise((resolve) => down.close(resolve));
        own = await startPlatform({ apps, dataDir, port });
        await own.waitFor(/\[hello\] ready/);

        const frame = page.frameLocator("iframe.app-frame");
        await frame
          .getByText("You are Ada (owner).")
          .waitFor({ timeout: 30_000 });
        expect(new URL(page.url()).pathname).toBe("/a/hello/");
        expect(await page.evaluate(() => "notReloaded" in window)).toBe(true);
      } finally {
        await own.stop();
        await page.context().close();
      }
    });

    test("back and forward follow the frame's own navigation, with no reload", async () => {
      const tab = await ada.context().newPage();
      await tab.goto(`${platform.url}/a/hello/`);
      const frame = tab.frameLocator("iframe.app-frame");
      await frame.locator("#greeting").waitFor();
      await frame.getByRole("link", { name: "Live" }).click();
      await expect
        .poll(() => new URL(tab.url()).pathname)
        .toBe("/a/hello/live");
      await frame.getByText(/Ticks:/).waitFor();
      // The first Back: to where the shell itself last went.
      await tab.goBack();
      await expect.poll(() => new URL(tab.url()).pathname).toBe("/a/hello/");
      await frame.locator("#greeting").waitFor();
      await tab.goForward();
      await expect
        .poll(() => new URL(tab.url()).pathname)
        .toBe("/a/hello/live");
      await frame.getByText(/Ticks:/).waitFor();
      await frame.getByRole("link", { name: "Sandbox" }).click();
      await expect
        .poll(() => new URL(tab.url()).pathname)
        .toBe("/a/hello/sandbox");
      await frame.getByText("Origin: null").waitFor();
      await tab.goBack();
      await expect
        .poll(() => new URL(tab.url()).pathname)
        .toBe("/a/hello/live");
      await frame.getByText(/Ticks:/).waitFor();
      await tab.goBack();
      await expect.poll(() => new URL(tab.url()).pathname).toBe("/a/hello/");
      await frame.locator("#greeting").waitFor();
      await tab.goForward();
      await expect
        .poll(() => new URL(tab.url()).pathname)
        .toBe("/a/hello/live");
      await frame.getByText(/Ticks:/).waitFor();
      await tab.close();
    });

    test("the rail: an entry per app, then Settings and the account; the open one is marked; no counts", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/a/hello/`);
      await page
        .frameLocator("iframe.app-frame")
        .locator("#greeting")
        .waitFor();
      expect(await entries(page)).toEqual([
        { name: "Home", open: false },
        ...appNames.map((name) => ({ name, open: name === "Hello" })),
        { name: "Settings", open: false },
        { name: "Ada (owner)", open: false },
      ]);
      // At the far left, narrow, with the app's sheet beside it.
      const nav = (await page
        .getByRole("navigation", { name: "Apps" })
        .boundingBox())!;
      const sheet = (await page.locator(".sheet").boundingBox())!;
      expect(nav.x).toBe(0);
      expect(nav.width).toBeLessThan(60);
      expect(sheet.x).toBeGreaterThanOrEqual(nav.x + nav.width);
      // Each entry's name is its tooltip.
      await rail(page, "Pictures").hover();
      await page.getByRole("tooltip", { name: "Pictures" }).waitFor();
      // Settings: bb box's own, with Members in it.
      await rail(page, "Settings").click();
      await page.getByRole("heading", { name: "Settings", level: 1 }).waitFor();
      await page.getByRole("heading", { name: "People", level: 2 }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/settings/members");
      expect((await entries(page)).filter((entry) => entry.open)).toEqual([
        { name: "Settings", open: true },
      ]);
      // The workspace opens on Home, its query and fragment kept.
      await page.goto(`${platform.url}/?x=1#y`);
      await rail(page, "Home").waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
      expect(new URL(page.url()).search).toBe("?x=1");
      expect(new URL(page.url()).hash).toBe("#y");
      expect((await entries(page)).filter((entry) => entry.open)).toEqual([
        { name: "Home", open: true },
      ]);
      // No counts and no badges: an entry is its icon and nothing else.
      const nav_ = page.getByRole("navigation", { name: "Apps" });
      expect(await nav_.innerText()).not.toMatch(/\d/);
      expect(
        await nav_.locator("[data-rail-count], [class*=badge]").count(),
      ).toBe(0);
      await page.close();
    });

    test("an app's icon is its own file drawn as an image; with none, the first letter of its name", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/`);
      const icon = rail(page, "Drawn").locator("img");
      expect(await icon.getAttribute("src")).toBe("/icons/drawn");
      // However long a busy machine takes to draw it: a missing icon never is.
      await expect
        .poll(
          () =>
            icon.evaluate(
              (image: HTMLImageElement) => image.complete && image.naturalWidth,
            ),
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);
      // The app's file is never put into the shell's document.
      expect(await page.locator("nav svg path[d^='M4 20']").count()).toBe(0);
      expect(await rail(page, "Hello").locator("img").count()).toBe(0);
      expect((await rail(page, "Hello").innerText()).trim()).toBe("H");
      await page.close();
    });

    test("the account menu says who is signed in, and Sign out signs out", async () => {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${platform.url}/`);
      await signIn(page, "ada@example.com");
      await page
        .getByRole("button", { name: "Ada (owner)", exact: true })
        .click();
      const head = page.locator(".account-head");
      await head.getByText("ada@example.com", { exact: true }).waitFor();
      await head
        .getByText("Owner of Ada's workspace", { exact: true })
        .waitFor();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      // Signed out for good: a reload is the sign-in page.
      await page.reload();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      await page.context().close();
    });

    test("the rail by keyboard: Tab reaches each entry with its focus shown, Enter opens it", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/settings`);
      await page.getByRole("heading", { name: "People" }).waitFor();
      await rail(page, appNames.at(-1)!).waitFor();
      const focused = () =>
        page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
      const tabTo = async (name: string) => {
        for (let i = 0; i < 30 && (await focused()) !== name; i++)
          await page.keyboard.press("Tab");
        expect(await focused()).toBe(name);
      };
      // The focus is drawn: a ring, as an outline or a shadow.
      const ringed = () =>
        page.evaluate(() => {
          const entry = document.activeElement!;
          const style = getComputedStyle(entry);
          return (
            entry.matches(":focus-visible") &&
            ((style.outlineStyle !== "none" && style.outlineWidth !== "0px") ||
              style.boxShadow !== "none")
          );
        });
      // Where the first Tab of a new page lands differs between engines; going round reaches it.
      await tabTo("Drawn");
      expect(await ringed()).toBe(true);
      await tabTo("Hello");
      expect(await ringed()).toBe(true);
      await page.keyboard.press("Enter");
      await expect
        .poll(() => new URL(page.url()).pathname, { timeout: 60_000 })
        .toBe("/a/hello/");
      expect(await rail(page, "Hello").getAttribute("aria-current")).toBe(
        "page",
      );
      await tabTo("Settings");
      await page.keyboard.press("Enter");
      await expect
        .poll(() => new URL(page.url()).pathname, { timeout: 60_000 })
        .toBe("/settings/members");
      await tabTo("Ada (owner)");
      expect(await ringed()).toBe(true);
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Sign out" }).waitFor();
      await page.keyboard.press("Escape");
      await page
        .getByRole("menuitem", { name: "Sign out" })
        .waitFor({ state: "hidden" });
      await page.close();
    });

    test("at phone width there is no rail: its entries are a row at the foot, and it follows a dark system", async () => {
      const page = await (
        await browser.newContext({
          viewport: { width: 390, height: 800 },
          colorScheme: "dark",
        })
      ).newPage();
      await page.goto(`${platform.url}/`);
      // Signed out: the sign-in page is dark too.
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      const background = await page.evaluate(
        () => getComputedStyle(document.documentElement).backgroundColor,
      );
      // BB's dark canvas, bb box's theme's (@bb-box/ui).
      expect(background).toBe("oklch(0.195 0 0)");
      await signIn(page, "ada@example.com");
      const bar = page.getByRole("navigation", { name: "Apps" });
      await bar.waitFor();
      // (The apps are listed once the shell has asked for them.)
      await rail(page, appNames.at(-1)!).waitFor();
      // The same entries, in a row across the foot of the screen, under the page.
      expect((await entries(page)).map((entry) => entry.name)).toEqual([
        "Home",
        ...appNames,
        "Settings",
        "Ada (owner)",
      ]);
      const box = (await bar.boundingBox())!;
      const sheet = (await page.locator(".sheet").boundingBox())!;
      expect(box.width).toBeGreaterThan(380);
      expect(box.y + box.height).toBeGreaterThan(799);
      expect(box.height).toBeLessThan(80);
      expect(sheet.y + sheet.height).toBeLessThanOrEqual(box.y + 1);
      expect(sheet.width).toBeGreaterThan(380);
      await rail(page, "Hello").click();
      await page
        .frameLocator("iframe.app-frame")
        .locator("#greeting")
        .waitFor();
      expect(await rail(page, "Hello").getAttribute("aria-current")).toBe(
        "page",
      );
      await page.context().close();
    });

    test("removing a member signs their page out", async () => {
      // Bea has hello open, with its event connection; the frame is told before it goes.
      const said: string[] = [];
      bea.on("console", (message) => said.push(message.text()));
      await bea.frameLocator("iframe.app-frame").locator("#count").waitFor();
      await rail(ada, "Settings").click();
      await ada.getByRole("button", { name: "More actions for Bea" }).click();
      await ada.getByRole("menuitem", { name: "Remove" }).click();
      // Asked first; Cancel leaves her in, Remove takes her out.
      const asked = ada.getByRole("alertdialog", { name: "Remove Bea?" });
      await asked.getByRole("button", { name: "Cancel" }).click();
      await asked.waitFor({ state: "hidden" });
      expect(said).not.toContain("hello: connection signed-out");
      await ada.getByRole("button", { name: "More actions for Bea" }).click();
      await ada.getByRole("menuitem", { name: "Remove" }).click();
      await asked.getByRole("button", { name: "Remove" }).click();
      await bea
        .getByRole("heading", { name: "Sign in" })
        .waitFor({ timeout: 5000 });
      expect(said).toContain("hello: connection signed-out");
      // Told why, once: a reload is an ordinary sign-in page. (A button has an empty status of
      // its own, for saying it is busy: the notice is the status with words in it.)
      const notice = () => bea.getByRole("status").filter({ hasText: /\S/ });
      expect(await notice().textContent()).toBe(
        "You were removed from Ada's workspace.",
      );
      await bea.reload();
      await bea.getByRole("heading", { name: "Sign in" }).waitFor();
      expect(await notice().count()).toBe(0);
    });

    test("a sandboxed page reads an open route that says crossOrigin and posts to it with progress; not one that does not", async () => {
      // An app's page is in a sandboxed frame, so its origin is opaque: as this one's.
      const page = await browser.newPage();
      await page.setContent(
        '<iframe sandbox="allow-scripts" srcdoc="<p>opaque</p>"></iframe>',
      );
      const frame = page.frames().find((one) => one !== page.mainFrame())!;
      const seen = await frame.evaluate(async (open) => {
        const read = (url: string, init?: RequestInit) =>
          fetch(url, init).then(
            async (answer) => ({
              status: answer.status,
              text: await answer.text(),
              disposition: answer.headers.get("content-disposition"),
              length: answer.headers.get("content-length"),
            }),
            () => "failed" as const,
          );
        /** A POST with a type a form cannot send and an upload listener: both need a preflight. */
        const post = (url: string) =>
          new Promise<
            { status: number; body: string; progress: number } | "failed"
          >((resolve) => {
            const xhr = new XMLHttpRequest();
            let progress = 0;
            xhr.upload.onprogress = () => progress++;
            xhr.onload = () =>
              resolve({ status: xhr.status, body: xhr.responseText, progress });
            xhr.onerror = () => resolve("failed");
            xhr.open("POST", url);
            xhr.setRequestHeader("Content-Type", "application/octet-stream");
            xhr.send(new Uint8Array(8 * 1024 * 1024));
          });
        return {
          origin: self.origin,
          file: await read(`${open}/uploads/file`),
          upload: await post(`${open}/uploads`),
          // Never with credentials.
          withCredentials: await read(`${open}/uploads/file`, {
            credentials: "include",
          }),
          // A route that does not say so is as it was.
          elsewhere: await read(`${open}/computers/early`),
          elsewherePost: await post(`${open}/computers/early`),
        };
      }, `${platform.url}/open/door`);
      await page.close();
      expect(seen.origin).toBe("null");
      expect(seen.file).toEqual({
        status: 200,
        text: "the file's bytes",
        disposition: 'attachment; filename="notes.txt"',
        length: "16",
      });
      expect(seen.upload).toMatchObject({
        status: 200,
        body: JSON.stringify({ bytes: 8 * 1024 * 1024 }),
      });
      expect((seen.upload as { progress: number }).progress).toBeGreaterThan(0);
      expect(seen.withCredentials).toBe("failed");
      expect(seen.elsewhere).toBe("failed");
      expect(seen.elsewherePost).toBe("failed");
    });

    test("a frame cannot be taken to another site", async () => {
      let reached = 0;
      let elsewherePort = 0;
      const elsewhere = createServer((_, response) => {
        reached++;
        response.end("<p>elsewhere</p>");
      });
      elsewherePort = await listenAnywhere(elsewhere);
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
                (
                  window as unknown as { seen: Array<{ pictures?: unknown }> }
                ).seen.filter((m) => "pictures" in m).length,
            ),
          )
          .toBeGreaterThan(0);
        const seen = await page.evaluate(
          () =>
            (window as unknown as { seen: Array<{ pictures?: unknown }> }).seen,
        );
        expect(
          seen.filter((m) => "pictures" in m).map((m) => m.pictures),
          path,
        ).not.toContain(200);
        expect(
          seen.find((m) => m.pictures === "ran"),
          path,
        ).toMatchObject({ origin: "null" });
        expect(
          await page.evaluate(() => document.body.dataset["pwned"]),
          path,
        ).toBeUndefined();
        await page.close();
      }
    });

    test("open routes: a signed picture and page in the app's frame, an SVG's script opened alone, a return from another site", async () => {
      const person = new Person(platform.url);
      await person.signIn("ada@example.com");
      const ws = (await person.call("GET", "/shell/me")).body.workspace.id;
      const door = (operation: string, input: unknown = {}) =>
        person
          .frameToken("door")
          .then((token) =>
            frameCall(
              platform.url,
              token,
              `/api/w/${ws}/test.bb.door/${operation}`,
              input,
            ),
          );
      const links = (await door("links")).body as Record<string, string>;
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/a/door/`);
      await page.frameLocator("iframe.app-frame").locator("p").waitFor();
      const app = page
        .frames()
        .find((frame) => frame.url().includes("/apps/door/"))!;
      // In the app's frame: the picture by its signed link in an <img>, an unsigned one, and a
      // page in a frame of its own.
      await app.evaluate((links) => {
        const add = (tag: string, id: string, src: string) => {
          const element = document.createElement(tag);
          element.id = id;
          element.setAttribute("src", src);
          document.body.append(element);
        };
        add("img", "picture", links["picture"]!);
        add("img", "unsigned", links["unsigned"]!);
        add("iframe", "nested", links["page"]!);
      }, links);
      const loaded = (id: string) =>
        app.evaluate((id) => {
          const image = document.getElementById(id) as HTMLImageElement;
          return image.complete ? image.naturalWidth : -1;
        }, id);
      await expect.poll(() => loaded("picture")).toBe(20);
      await expect.poll(() => loaded("unsigned")).toBe(0);
      // The page runs, but with an opaque origin: no cookie, not the shell.
      await expect
        .poll(() =>
          page.frames().find((frame) => frame.url().startsWith(links["page"]!)),
        )
        .toBeDefined();
      const nested = page
        .frames()
        .find((frame) => frame.url().startsWith(links["page"]!))!;
      await expect
        .poll(() => nested.evaluate(() => document.body.dataset["origin"]))
        .toBe("null");
      // An SVG with a script, opened on its own at the platform's address: it runs sandboxed,
      // and its request as the shell gets nothing.
      const alone = await ada.context().newPage();
      await alone.goto(links["script"]!);
      await expect
        .poll(() =>
          alone.evaluate(() =>
            document.documentElement.getAttribute("data-me"),
          ),
        )
        .not.toBeNull();
      expect(
        await alone.evaluate(() =>
          document.documentElement.getAttribute("data-origin"),
        ),
      ).toBe("null");
      expect(
        await alone.evaluate(() =>
          document.documentElement.getAttribute("data-me"),
        ),
      ).not.toBe("200");
      await alone.close();
      // Sign in at "another site" (the platform under another name, so another origin), which
      // sends the browser back to the open route, which sends it on into the app.
      const provider = `${platform.url.replace("127.0.0.1", "localhost")}/open/door`;
      const { url } = (await door("oauth.start", { provider })).body as {
        url: string;
      };
      expect(new URL(url).host).not.toBe(new URL(platform.url).host);
      await page.goto(url);
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toBe("/a/door/connected");
      await page.frameLocator("iframe.app-frame").locator("p").waitFor();
      expect((await door("oauth.status")).body).toEqual({
        connected: true,
        cookieSeen: false,
      });
      await page.close();
    });

    test("the frame may: an alert, a copy, full screen, a new tab that is an ordinary tab", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/a/loose/`);
      const frame = page.frameLocator("iframe.app-frame");
      const body = frame.locator("body");
      const noted = (name: string) => body.getAttribute(`data-${name}`);
      // A modal: the browser shows it (and Playwright answers it).
      const dialogs: string[] = [];
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.message());
        void dialog.accept();
      });
      await frame.locator("#alert").click();
      await expect.poll(() => dialogs).toEqual(["hello from a frame"]);
      // The clipboard, on a click. (Headless Chromium asks for the person's leave as a prompt
      // would; it is given for the platform's address here. Without the frame's permission it
      // is refused all the same.)
      if (engine === "chromium") {
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"], {
            origin: platform.url,
          });
      }
      await frame.locator("#copy").click();
      await expect.poll(() => noted("copy")).toBe("ok");
      // Reading it is not given, even with the person's leave for the platform's address:
      // that leave would hold for every app's frame, at any time.
      if (engine === "chromium") {
        const app = page
          .frames()
          .find((candidate) => candidate.url().includes("/apps/loose/"))!;
        expect(
          await app.evaluate(() =>
            navigator.clipboard.readText().then(
              () => "read",
              (error: Error) => `refused ${error.name}`,
            ),
          ),
        ).toMatch(/^refused /);
      }
      // Full screen, on a click.
      await frame.locator("#fullscreen").click();
      await expect.poll(() => noted("fullscreen")).toBe("ok");
      // (Pointer lock is granted too, but headless browsers do not give it to any page.)
      // A link in a new tab is an ordinary tab: the shell, signed in, not a sandboxed page.
      const [tab] = await Promise.all([
        page.context().waitForEvent("page"),
        frame.locator("#tab").click(),
      ]);
      await signedInAs(tab, "Ada (owner)");
      expect(await tab.evaluate(() => self.origin)).toBe(platform.url);
      expect(new URL(tab.url()).pathname).toBe("/a/loose/from-a-link");
      expect(await tab.evaluate(() => window.opener)).toBeNull();
      await tab.close();
      // Opened by script, it is opened without an opener: the frame gets no handle on it.
      const [opened] = await Promise.all([
        page.context().waitForEvent("page"),
        frame.locator("#open").click(),
      ]);
      await expect.poll(() => noted("opened")).toBe("null");
      await signedInAs(opened, "Ada (owner)");
      await opened.close();
      await page.close();
    });

    test("the frame still may not: read the shell, act as the person, or move the shell", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/a/loose/`);
      const frame = page.frameLocator("iframe.app-frame");
      const body = frame.locator("body");
      await frame.locator("#reach").click();
      await expect
        .poll(() => body.getAttribute("data-shell-me"))
        .not.toBeNull();
      expect(await body.getAttribute("data-parent-document")).toMatch(
        /^refused /,
      );
      // Its request to the shell's own route carries no cookie (or cannot be read).
      expect(await body.getAttribute("data-shell-me")).not.toBe("200");
      // Nor can a link that targets the whole tab take it.
      // (WebKit opens it in a new tab instead, now an ordinary one: the shell's tab stays.)
      const elsewhereTabs: Page[] = [];
      const onPage = (opened: Page) => void elsewhereTabs.push(opened);
      page.context().on("page", onPage);
      await frame.locator("#top").click();
      await page.waitForTimeout(1000);
      page.context().off("page", onPage);
      for (const opened of elsewhereTabs) await opened.close();
      expect(new URL(page.url()).pathname).toBe("/a/loose/");
      // A page on another site the frame opens has no opener, so it cannot move the shell either.
      let reached = 0;
      let elsewherePort = 0;
      const elsewhere = createServer((request, response) => {
        if (request.url === "/favicon.ico")
          return void response.writeHead(404).end();
        reached++;
        response.setHeader("content-type", "text/html");
        response.end(
          `<title>elsewhere</title><script>
            document.title = window.opener === null ? "no opener" : "opener";
            try { opener.top.location = "http://127.0.0.1:${elsewherePort}/took"; } catch {}
          </script>`,
        );
      });
      elsewherePort = await listenAnywhere(elsewhere);
      try {
        const app = page
          .frames()
          .find((candidate) => candidate.url().includes("/apps/loose/"))!;
        const [away] = await Promise.all([
          page.context().waitForEvent("page"),
          app.evaluate(
            (url) => void window.open(url, "_blank"),
            `http://127.0.0.1:${elsewherePort}/`,
          ),
        ]);
        await expect.poll(() => away.title()).toBe("no opener");
        await page.waitForTimeout(500);
        expect(new URL(page.url()).pathname).toBe("/a/loose/");
        expect(reached).toBe(1);
        await away.close();
      } finally {
        elsewhere.close();
      }
      await page.close();
    });

    test("an app's address keeps its query and fragment: on load, as the app moves, and on Back", async () => {
      const page = await ada.context().newPage();
      const start = "/thread/th_1?tab=files#m_9";
      await page.goto(`${platform.url}/a/router${start}`);
      const frame = page.frameLocator("iframe.app-frame");
      await expect.poll(() => frame.locator("#path").textContent()).toBe(start);
      // As the address bar has it, a bare `?` or `#` included.
      const address = () => page.url().slice(platform.url.length);
      expect(address()).toBe(`/a/router${start}`);
      const go = async (to: string) => {
        await frame.getByLabel("Address").fill(to);
        await frame.getByRole("button", { name: "Go" }).click();
      };
      await go("/p?q=2#h");
      await expect.poll(address).toBe("/a/router/p?q=2#h");
      // Only the fragment changes: still a step of its own.
      await go("/p?q=2#other");
      await expect.poll(address).toBe("/a/router/p?q=2#other");
      await page.goBack();
      await expect.poll(address).toBe("/a/router/p?q=2#h");
      await expect
        .poll(() => frame.locator("#heard").textContent())
        .toBe("/p?q=2#h");
      await page.goBack();
      await expect.poll(address).toBe(`/a/router${start}`);
      await expect
        .poll(() => frame.locator("#heard").textContent())
        .toBe(start);
      await page.goForward();
      await expect
        .poll(() => frame.locator("#heard").textContent())
        .toBe("/p?q=2#h");
      // Checked as the path always was: not one, or one that would leave the app, changes
      // nothing outside it.
      for (const [to, expected] of [
        ["nope?x=1", "/a/router/p?q=2#h"],
        ["//elsewhere.example/x?y", "/a/router/p?q=2#h"],
        ["/../../shell/me?x#y", "/a/router/shell/me?x#y"],
        // Nor one that would not load again as it is: every request's rule (guard.ts).
        ["/x;y", "/a/router/shell/me?x#y"],
        ["/p//q", "/a/router/shell/me?x#y"],
        ["/%61", "/a/router/shell/me?x#y"],
      ] as const) {
        await go(to);
        await page.waitForTimeout(200);
        expect(address(), to).toBe(expected);
      }
      // A reload keeps all of it.
      await page.reload();
      await expect
        .poll(() => frame.locator("#path").textContent())
        .toBe("/shell/me?x#y");
      // A bare `?` and `#` are kept too, through a reload.
      await go("/e?#");
      await expect.poll(address).toBe("/a/router/e?#");
      await page.reload();
      await expect
        .poll(() => frame.locator("#path").textContent())
        .toBe("/e?#");
      await page.close();
    });

    test("a frame opens another app at an address of its own; one the workspace does not run is refused", async () => {
      const page = await ada.context().newPage();
      await page.goto(`${platform.url}/a/router/`);
      const frame = page.frameLocator("iframe.app-frame");
      await expect.poll(() => frame.locator("#path").textContent()).toBe("/");
      const address = () => page.url().slice(platform.url.length);
      const open = async (app: string, to: string) => {
        await frame.getByLabel("App").fill(app);
        await frame.getByLabel("Address").fill(to);
        await frame.getByRole("button", { name: "Open" }).click();
      };
      await open("nope", "/x");
      await expect
        .poll(() => frame.locator("#opened").textContent())
        .toBe("NotFound");
      await open("hello", "//elsewhere.example/x");
      await expect
        .poll(() => frame.locator("#opened").textContent())
        .toBe("InvalidInput");
      expect(address()).toBe("/a/router/");
      await open("hello", "/live?x=1#y");
      await expect.poll(address).toBe("/a/hello/live?x=1#y");
      await frame.getByText(/Ticks:/).waitFor();
      // A step in the shell's history, as a click on the rail is: Back is the app that opened it.
      await page.goBack();
      await expect.poll(address).toBe("/a/router/");
      await expect.poll(() => frame.locator("#path").textContent()).toBe("/");
      await page.close();
    });

    test("a page that reads window.frameElement (Astryx's dialogs and menus do) is told null, with no error said", async () => {
      const page = await ada.context().newPage();
      const errors: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      // WebKit's "Blocked a frame ... lacks the allow-same-origin flag" comes this way.
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${platform.url}/a/hello/`);
      await page
        .frameLocator("iframe.app-frame")
        .locator("#greeting")
        .waitFor();
      const hello = page
        .frames()
        .find((frame) => frame.url().includes("/apps/hello/"))!;
      // In a sandboxed frame it is null; WebKit says a security error at every read by the
      // page's own script otherwise, which app-kit's connect() spares every app.
      const read = await hello.evaluate(
        () =>
          new Promise((resolve) => {
            const script = document.createElement("script");
            script.textContent =
              "document.body.dataset.frameElement = String([window.frameElement, window.frameElement]);";
            document.head.append(script);
            resolve(document.body.dataset["frameElement"]);
          }),
      );
      expect(read).toBe(",");
      await page.waitForTimeout(200);
      expect(errors).toEqual([]);
      await page.close();
    });

    test("a frame is told the shell's light or dark, in init and as it changes; hello's page follows", async () => {
      const page = await ada.context().newPage();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.goto(`${platform.url}/a/router/`);
      const router = page.frameLocator("iframe.app-frame");
      await expect
        .poll(() => router.locator("#theme").textContent())
        .toBe("dark");
      await page.emulateMedia({ colorScheme: "light" });
      await expect
        .poll(() => router.locator("#theme").textContent())
        .toBe("light");
      // Through app-kit to @bb-box/ui's provider: the page is drawn as the shell says.
      await page.goto(`${platform.url}/a/hello/`);
      const hello = page.frameLocator("iframe.app-frame");
      await hello.locator("#greeting").waitFor();
      const html = hello.locator("html");
      const looks = () =>
        html.evaluate((element) => [
          element.getAttribute("data-theme"),
          getComputedStyle(element).backgroundColor,
        ]);
      const [scheme, light] = await looks();
      expect(scheme).toBe("light");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(async () => (await looks())[0]).toBe("dark");
      expect((await looks())[1]).not.toBe(light);
      await page.close();
    });

    test("hello's first page, read again while its backend starts, gives way to where the person went", async () => {
      const page = await ada.context().newPage();
      const said: string[] = [];
      page.on("console", (message) => said.push(message.text()));
      // Hello's backend is gone, and is started again by the platform a moment later.
      const readies = () =>
        platform.output().match(/\[hello\] ready/g)?.length ?? 0;
      const before = readies();
      process.kill(helloBackend(platform), "SIGKILL");
      await page.goto(`${platform.url}/a/hello/`);
      const frame = page.frameLocator("iframe.app-frame");
      await frame.getByRole("link", { name: "Sandbox" }).click();
      await frame.getByRole("heading", { name: "Sandbox" }).waitFor();
      // Once the first page's reading is over (shown before the person left, or dropped), it is
      // not painted over the Sandbox.
      await expect
        .poll(
          () => said.some((line) => /^hello: (shown|dropped) \/$/.test(line)),
          {
            timeout: 60_000,
          },
        )
        .toBe(true);
      expect(await frame.locator("h1").textContent()).toBe("Sandbox");
      await page.close();
      // Hello's backend is back and ready (started again by the platform) for the tests after
      // this one.
      await expect.poll(readies, { timeout: 30_000 }).toBeGreaterThan(before);
    });

    test("a page of Hello's still loading when the person leaves it changes nothing, its title included", async () => {
      for (const path of ["/", "/live"]) {
        const page = await ada.context().newPage();
        const said: string[] = [];
        page.on("console", (message) => said.push(message.text()));
        const backend = helloBackend(platform);
        let held: Request | undefined;
        // Hello's backend answers nothing for now: the page waits on it.
        process.kill(backend, "SIGSTOP");
        try {
          const asked = page.waitForRequest((request) =>
            /\/(greeting|echo\/ticks)$/.test(new URL(request.url()).pathname),
          );
          await page.goto(`${platform.url}/a/hello${path}`);
          held = await asked;
          await page
            .frameLocator("iframe.app-frame")
            .getByRole("link", { name: "Sandbox" })
            .click();
          await expect
            .poll(() => page.title(), { timeout: 60_000 })
            .toBe("Hello: sandbox");
        } finally {
          process.kill(backend, "SIGCONT");
        }
        // What the page left behind was waiting for is answered now.
        await held!.response();
        // The page left behind says it was dropped (or, as it did before, takes the title
        // back).
        await expect
          .poll(
            async () =>
              said.includes(`hello: dropped ${path}`) ||
              (await page.title()) !== "Hello: sandbox",
            { timeout: 60_000 },
          )
          .toBe(true);
        expect(await page.title(), path).toBe("Hello: sandbox");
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
      await page
        .frameLocator("iframe.app-frame")
        .getByText("Hopper has its init.")
        .waitFor();
      await expect.poll(() => new URL(page.url()).pathname).toBe("/a/hopper/");
      await page.waitForTimeout(500);
      // The other app's page did load in the frame, and got nothing.
      expect(said).toContain("SPY LOADED");
      expect(said.filter((line) => line.startsWith("SPY GOT"))).toEqual([]);
      await page.close();
    });
  });

/** The pid of Hello's backend: the node process under the platform whose folder is Hello's. */
function helloBackend(platform: Running) {
  const parentOf = (pid: string) => {
    try {
      return readFileSync(`/proc/${pid}/stat`, "utf8")
        .split(") ")[1]!
        .split(" ")[1];
    } catch {
      return undefined;
    }
  };
  const under = (pid: string): boolean => {
    for (
      let at: string | undefined = pid;
      at !== undefined && at !== "1";
      at = parentOf(at)
    ) {
      if (at === String(platform.child.pid)) return true;
    }
    return false;
  };
  const found = readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid) || !under(pid)) return false;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return (
        realpathSync(`/proc/${pid}/cwd`) === realpathSync(helloApp) &&
        args[0]!.endsWith("node") &&
        args[1] === "src/backend.ts"
      );
    } catch {
      return false;
    }
  });
  if (found.length !== 1)
    throw new Error(`Hello's backend is not one process: ${found}`);
  return Number(found[0]);
}
