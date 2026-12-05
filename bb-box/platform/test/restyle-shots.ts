/** After pnpm build: from platform, node --experimental-transform-types test/restyle-shots.ts [folder].
 * Two schemes, the same real platform and data, no mocked page state. */
import { mkdirSync } from "node:fs";
import { type Page } from "playwright-core";
import { cleanUp, type Person } from "./platform.ts";
import { stopDaemons } from "../../apps/machines/test/helpers.ts";
import { launch } from "./browsers.ts";
import { startDemo, seedDemo } from "./restyle-seed.ts";
const out = process.argv[2] ?? "../docs/restyle/shell";
mkdirSync(out, { recursive: true });
const platform = await startDemo();
const browser = await launch("chromium");
const schemes = ["light", "dark"] as const;
const open = async (colorScheme: (typeof schemes)[number], who?: Person) => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme,
    reducedMotion: "reduce",
  });
  if (who)
    await ctx.addCookies(
      [...who.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
  return ctx.newPage();
};
const shot = async (page: Page, name: string, scheme: string) => {
  await page.mouse.move(1439, 899);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${name}-${scheme}.png` });
};
try {
  for (const scheme of schemes) {
    const p = await open(scheme);
    await p.goto(platform.url + "/setup/" + platform.setupToken);
    await p.getByLabel("Name").fill("Ada Lovelace");
    await p.getByLabel("Email").fill("ada@example.com");
    await p.getByLabel("Email").blur();
    await shot(p, "setup", scheme);
    await p.context().close();
  }
  const { ada, approval, join, thread, seededAt } = await seedDemo(platform);
  for (const scheme of schemes) {
    const p = await open(scheme, ada);
    await p.clock.setFixedTime(new Date(seededAt));
    await p.goto(platform.url);
    await p.getByText("2 of 3 online", { exact: true }).waitFor();
    await p.getByText("Restyle the shell like BB", { exact: true }).waitFor();
    await p.getByText("2 working, 1 needs you", { exact: true }).waitFor();
    const recent = p.getByRole("region", { name: "Recent" });
    for (const indicator of ["runtime", "waiting-for-input"])
      await recent
        .locator(`[data-thread-status="${indicator}"]`)
        .first()
        .waitFor();
    for (const age of ["2 min ago", "6 min ago", "2 h ago", "1 d ago"])
      await recent.getByText(age, { exact: false }).first().waitFor();
    await shot(p, "home", scheme);
    await p.keyboard.press("Control+k");
    await p.getByRole("combobox").fill("mac");
    await p.getByRole("option", { name: /ada-mac-mini/ }).waitFor();
    await p
      .getByRole("option", { name: /Run the macOS checks/ })
      .locator('[data-thread-status="runtime"]')
      .waitFor();
    await shot(p, "home-search", scheme);
    for (const [id, ready] of [
      ["members", "Grace Hopper"],
      ["apps", "Uses every API"],
      ["tokens", "Release checks"],
      ["mcp-clients", "Workspace notebook"],
      ["sign-in", "Your email and a password."],
    ] as const) {
      await p.goto(platform.url + "/settings/" + id);
      await p.getByText(ready, { exact: true }).first().waitFor();
      if (id === "members") {
        await p
          .getByRole("button", { name: "Create an invitation link" })
          .click();
        await p.getByLabel("Invitation link").waitFor();
      }
      await shot(p, "settings-" + id, scheme);
    }
    await p.goto(new URL(approval, platform.url).href);
    await p.getByRole("button", { name: "Approve" }).waitFor();
    await shot(p, "approve", scheme);
    await p.goto(platform.url + "/a/machines/");
    await p
      .frameLocator("iframe")
      .locator("[data-machine-row]")
      .first()
      .waitFor();
    await shot(p, "rail-machines", scheme);
    await p.goto(platform.url + "/a/agents/" + thread);
    await p
      .frameLocator("iframe.app-frame")
      .getByText("Restyle the shell like BB", { exact: true })
      .first()
      .waitFor();
    await shot(p, "rail-agents-thread", scheme);
    await p.context().close();
    const signedOut = await open(scheme);
    for (const [path, name] of [
      ["/", "sign-in"],
      [join, "join"],
    ] as const) {
      await signedOut.goto(platform.url + path);
      await signedOut.getByLabel("Email").waitFor();
      await shot(signedOut, name, scheme);
    }
    await signedOut.context().close();
  }
} finally {
  await browser.close();
  await stopDaemons();
  await cleanUp();
}
