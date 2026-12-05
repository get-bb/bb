/**
 * The reference screenshots of BB's own web app, into shots/bb-*.png: `node reference.ts <url>`,
 * where <url> serves BB's app with its demo data (README.md, "The reference screenshots"). It
 * marks BB's first-run guide as done and, for sign-in, starts signed out, by rewriting what the
 * demo serves; nothing of BB is changed.
 */
import { chromium, type BrowserContext } from "playwright-core";

const base = (process.argv[2] ?? "http://127.0.0.1:41998").replace(/\/$/, "");

/** BB's page for each mockup, and how it is reached. */
const pages: Array<{
  mock: string;
  path: string;
  how?: "setup" | "signed-out" | "search";
}> = [
  { mock: "home-search", path: "/", how: "search" },
  {
    mock: "agents-thread",
    path: "/projects/proj_demo00000001/threads/thr_demo00000001",
  },
  { mock: "agents-new", path: "/" },
  { mock: "agents-settings", path: "/settings/providers" },
  { mock: "machines", path: "/settings/machines" },
  { mock: "settings-members", path: "/settings" },
  { mock: "settings-apps", path: "/settings/plugins" },
  { mock: "sign-in", path: "/", how: "signed-out" },
  { mock: "setup", path: "/", how: "setup" },
];

/** The first-run guide is done, so the workspace shows. */
const skipFirstRun = (context: BrowserContext) =>
  context.route(/\/system\/config/, async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    config.generalSettings = {
      ...config.generalSettings,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    };
    await route.fulfill({ response, json: config });
  });

/** The page says nobody is signed in, so BB shows its sign-in card. */
const signedOut = (context: BrowserContext) =>
  context.route(`${base}/`, async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      "</head>",
      '<script type="application/json" id="bb-access">{"authenticated":false}</script></head>',
    );
    await route.fulfill({ response, body: html });
  });

const browser = await chromium.launch();
try {
  for (const mode of ["light", "dark"] as const) {
    for (const page of pages) {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        colorScheme: mode,
      });
      if (page.how !== "setup") await skipFirstRun(context);
      if (page.how === "signed-out") await signedOut(context);
      const tab = await context.newPage();
      await tab.goto(base + page.path, { waitUntil: "networkidle" });
      await tab.waitForTimeout(3000);
      if (page.how === "search") {
        // BB's palette, Ctrl K, with words typed that find a thread.
        await tab.keyboard.press("Control+k");
        await tab.waitForTimeout(800);
        await tab.keyboard.type("fix");
        await tab.waitForTimeout(1200);
      }
      const file = `shots/bb-${page.mock}-${mode}.png`;
      await tab.screenshot({ path: new URL(file, import.meta.url).pathname });
      console.log(file);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
