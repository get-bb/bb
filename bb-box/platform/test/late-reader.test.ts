/**
 * The last event of a burst reaches a WebKit page within a second though WebKit reads the
 * stream late, as on a busy machine. Playwright's WebKit hands the page nothing of a read until
 * another read brings more bytes, so the platform follows a burst with comment lines
 * (docs/protocol/3-live.md); here WebKit's network processes are stopped for 60 ms around a
 * publish, so the event and the first of those lines arrive in one read.
 */
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, expect, test } from "vitest";
import { engines, launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  frameCall,
  helloApp,
  Person,
  startPlatform,
} from "./platform.ts";

afterAll(cleanUp);

/** The processes this test started whose name begins so (WebKit's, under its browser). */
const ours = (prefix: string) => {
  const parent = new Map<number, number>();
  const named: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue;
    }
    const name = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
    parent.set(
      Number(entry),
      Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]),
    );
    if (name.startsWith(prefix)) named.push(Number(entry));
  }
  return named.filter((pid) => {
    for (let at = pid; at > 1; at = parent.get(at) ?? 0)
      if (at === process.pid) return true;
    return false;
  });
};

test.runIf(engines.includes("webkit"))(
  "the last event of a burst reaches a WebKit page within a second, though it reads late",
  async () => {
    const platform = await startPlatform({ apps: appsDir(helloApp) });
    await platform.waitFor(/\[hello\] ready/);
    const browser = await launch("webkit");
    try {
      const page = await (await browser.newContext()).newPage();
      await page.goto(`${platform.url}/setup/${platform.setupToken}`);
      await page.getByLabel("Name").fill("Ada");
      await page.getByLabel("Email").fill("ada@example.com");
      await page.getByLabel("Password").fill("correct horse");
      await page.getByRole("button", { name: "Create account" }).click();
      await page
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Hello", exact: true })
        .click();
      const count = page.frameLocator("iframe.app-frame").locator("#count");
      await count.waitFor();

      // Hello's own token, to publish as its backend does.
      const ada = new Person(platform.url);
      await ada.signIn("ada@example.com");
      const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id;
      const stats = await frameCall(
        platform.url,
        await ada.frameToken("hello"),
        `/api/w/${workspace}/app.bb.hello/internal.stats`,
      );
      const appToken = readFileSync(`/proc/${stats.body.pid}/environ`, "utf8")
        .split("\0")
        .find((entry) => entry.startsWith("BB_APP_TOKEN="))!
        .slice("BB_APP_TOKEN=".length);
      const network = ours("WPENetwork");
      expect(network.length).toBeGreaterThan(0);

      // Twice: a keep-alive (every 10 s) could push one through within its second, not both.
      for (const value of [800_001, 800_002]) {
        // Past whatever followed what was written before, so it cannot push this one out.
        await new Promise((resolve) => setTimeout(resolve, 600));
        const published = Date.now();
        for (const pid of network) process.kill(pid, "SIGSTOP");
        try {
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
          // Long enough for the event and the line 10 ms after it to wait for WebKit together.
          await new Promise((resolve) =>
            setTimeout(resolve, published + 60 - Date.now()),
          );
        } finally {
          for (const pid of network) process.kill(pid, "SIGCONT");
        }
        await expect
          .poll(() => count.textContent(), {
            timeout: 1000 - (Date.now() - published),
            interval: 20,
          })
          .toBe(String(value));
        expect(Date.now() - published).toBeLessThan(1000);
      }
    } finally {
      await browser.close();
    }
  },
);
