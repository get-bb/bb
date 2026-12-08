/**
 * The shell in real browsers, the tests that are not one engine's: each engine's are in
 * browser-suite.ts, run by browser-chromium.test.ts, browser-firefox.test.ts and
 * browser-webkit.test.ts.
 */
import { createServer } from "node:http";
import { chromium, firefox } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines } from "./engines.ts";
import { listenAnywhere } from "./browser-suite.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  Person,
  type Running,
  withTwo,
} from "./platform.ts";

afterAll(cleanUp);

describe("a workspace with no app to open", () => {
  test("its first page is Home", async () => {
    // The servant has a backend and no frontend: nothing for the rail.
    const { platform, ada } = await withTwo({
      apps: appsDir(fixture("apps", "servant")),
    });
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      await context.addCookies(
        [...ada.cookies].map(([name, value]) => ({
          name,
          value,
          url: platform.url,
        })),
      );
      const page = await context.newPage();
      await page.goto(`${platform.url}/`);
      await page
        .getByRole("heading", { name: "Ada's workspace", level: 1 })
        .waitFor();
      expect(new URL(page.url()).pathname).toBe("/");
    } finally {
      await browser.close();
      await platform.stop();
    }
  });
});

/**
 * A shell that is not a secure context (plain http on a name that is not loopback): browsers
 * ignore its `Cross-Origin-Opener-Policy` there, so a tab the frame opens must stay sandboxed.
 * Chromium and Firefox are told the name is this machine; WebKit has no such switch here (and
 * did not let such a tab reach back in the review).
 */
describe("a shell that is not a secure context", () => {
  const name = "bbbox-insecure.test";
  let platform: Running;
  let ada: Person;

  beforeAll(async () => {
    ({ platform, ada } = await withTwo({
      apps: appsDir(fixture("apps", "loose")),
      env: { BB_BOX_HOSTS: name },
    }));
  });
  afterAll(async () => {
    await platform?.stop();
  });

  for (const engine of ["chromium", "firefox"] as const) {
    test.runIf(engines.includes(engine))(
      `${engine}: a tab the frame opens cannot move the shell`,
      async () => {
        const browser =
          engine === "chromium"
            ? await chromium.launch({
                args: [`--host-resolver-rules=MAP ${name} 127.0.0.1`],
              })
            : await firefox.launch({
                firefoxUserPrefs: {
                  "network.dns.localDomains": name,
                  "network.dns.disableIPv6": true,
                },
              });
        let reached = 0;
        let elsewherePort = 0;
        const elsewhere = createServer((request, response) => {
          if (request.url === "/favicon.ico")
            return void response.writeHead(404).end();
          reached++;
          response.setHeader("content-type", "text/html");
          response.end(
            `<title>elsewhere</title><script>
            try { opener.top.location = "http://127.0.0.1:${elsewherePort}/took"; } catch {}
          </script>`,
          );
        });
        elsewherePort = await listenAnywhere(elsewhere);
        try {
          const context = await browser.newContext();
          await context.addCookies(
            [...ada.cookies].map(([cookie, value]) => ({
              name: cookie,
              value,
              domain: name,
              path: "/",
            })),
          );
          const page = await context.newPage();
          const shell = `http://${name}:${platform.port}`;
          await page.goto(`${shell}/a/loose/`);
          await page
            .frameLocator("iframe.app-frame")
            .locator("#copy")
            .waitFor();
          expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
          expect(
            await page.locator("iframe.app-frame").getAttribute("sandbox"),
          ).not.toContain("allow-popups-to-escape-sandbox");
          const app = page
            .frames()
            .find((candidate) => candidate.url().includes("/apps/loose/"))!;
          const [away] = await Promise.all([
            context.waitForEvent("page"),
            app.evaluate(
              (url) => void window.open(url, "_blank"),
              `http://127.0.0.1:${elsewherePort}/`,
            ),
          ]);
          await expect.poll(() => reached).toBe(1);
          await page.waitForTimeout(1000);
          expect(page.url()).toBe(`${shell}/a/loose/`);
          await away.close();
        } finally {
          elsewhere.close();
          await browser.close();
        }
      },
    );
  }
});
