/**
 * Screenshots of every mockup, light and dark, into shots/: `pnpm shots` (README.md). It serves
 * the page with Vite and drives Chromium with playwright-core (browsers from
 * `npx playwright-core install chromium`).
 */
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const screens = [
  "agents/thread",
  "agents/new",
  "machines",
  "settings/members",
  "settings/apps",
  "sign-in",
  "setup",
];
const only = process.argv.slice(2);

const root = new URL(".", import.meta.url).pathname;
const server = await createServer({ root, logLevel: "warn" });
await server.listen();
const address = server.resolvedUrls?.local[0] ?? "http://127.0.0.1:20870/";
await mkdir(new URL("shots/", import.meta.url), { recursive: true });

const browser = await chromium.launch();
try {
  for (const mode of ["light", "dark"] as const) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: mode,
    });
    const page = await context.newPage();
    for (const screen of screens) {
      if (only.length > 0 && !only.includes(screen)) continue;
      await page.goto(`${address}?mode=${mode}#/${screen}`);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
      const file = `shots/mock-${screen.replace("/", "-")}-${mode}.png`;
      await page.screenshot({ path: new URL(file, import.meta.url).pathname });
      console.log(file);
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}
