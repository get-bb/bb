/** First paint, saved Appearance and layout shifts on Home, Settings and Machines.
 * Chromium only: it has the Layout Instability API. */
// What runs in the page: the DOM's types.
/// <reference lib="dom" />
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  tempDir,
  type Person,
  withTwo,
} from "../../../platform/test/platform.ts";
import { machinesApp } from "./helpers.ts";
type Browser = Awaited<ReturnType<typeof launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
type Frame = ReturnType<Page["mainFrame"]>;
type Scheme = "light" | "dark";

let platform: Awaited<ReturnType<typeof withTwo>>["platform"];
let ada: Person;
let browser: Browser;

beforeAll(async () => {
  ({ platform, ada } = await withTwo({
    apps: appsDir(machinesApp),
    env: { HOME: tempDir("home") },
  }));
  await platform.waitFor(/\[machines\] ready/, 60_000);
  browser = await launch("chromium");
});
afterAll(async () => {
  await browser?.close();
  await cleanUp();
});

/** A page as Ada, light or dark as the system is; each script runs in every frame too. */
const open = async (colorScheme: Scheme, ...scripts: (() => void)[]) => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme,
  });
  await context.addCookies(
    [...ada.cookies].map(([name, value]) => ({
      name,
      value,
      url: platform.url,
    })),
  );
  for (const script of scripts) await context.addInitScript(script);
  return context.newPage();
};

/** The frame of an app's page in the shell, once it is there. */
const frameOf = async (page: Page, app: string): Promise<Frame> => {
  for (let tries = 0; tries < 200; tries++) {
    const frame = page
      .frames()
      .find(
        (each) =>
          URL.canParse(each.url()) &&
          new URL(each.url()).pathname.startsWith(`/apps/${app}/`),
      );
    if (frame !== undefined) return frame;
    await page.waitForTimeout(50);
  }
  throw new Error(`No frame of ${app}.`);
};

/** An element's background as the screen has it (rgb), whatever notation it was written in. */
const background = (frame: Frame, selector: string) =>
  frame.evaluate((selector) => {
    const element = document.querySelector(selector);
    if (element === null) return `no ${selector}`;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext("2d")!;
    paint.fillStyle = getComputedStyle(element).backgroundColor;
    paint.fillRect(0, 0, 1, 1);
    return paint.getImageData(0, 0, 1, 1).data.slice(0, 3).join(",");
  }, selector);

/** Records the page's layout shifts, in each document, from its first byte. */
const recordShifts = () => {
  const kept: number[] = [];
  (window as unknown as { shifts: number[] }).shifts = kept;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as {
      value: number;
      hadRecentInput: boolean;
    }[])
      if (!entry.hadRecentInput) kept.push(entry.value);
  }).observe({ type: "layout-shift", buffered: true });
};
const shifted = (frame: Frame) =>
  frame.evaluate(() =>
    (window as unknown as { shifts: number[] }).shifts.reduce(
      (sum, value) => sum + value,
      0,
    ),
  );

/** The document's background at its first animation frame. */
const recordFirstPaint = () => {
  const look = () => {
    if (!document.documentElement) return requestAnimationFrame(look);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext("2d")!;
    paint.fillStyle = getComputedStyle(
      document.documentElement,
    ).backgroundColor;
    paint.fillRect(0, 0, 1, 1);
    const first = paint.getImageData(0, 0, 1, 1).data.slice(0, 3).join(",");
    (window as unknown as { firstPaint: string }).firstPaint = first;
  };
  requestAnimationFrame(look);
};
const firstPaintOf = async (frame: Frame) =>
  (
    await frame.waitForFunction(
      () => (window as unknown as { firstPaint?: string }).firstPaint,
    )
  ).jsonValue();

describe("page loads", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`the first paint, before any script, is in bb box's colors (${scheme})`, async () => {
      // Settled, with every script: the colors to match.
      const settledPage = await open(scheme);
      await settledPage.goto(`${platform.url}/a/machines/`);
      const machines = await frameOf(settledPage, "machines");
      await machines.getByText("Computers", { exact: true }).waitFor();
      const shell = await background(settledPage.mainFrame(), "html");
      const machinesPage = await background(machines, "html");
      await settledPage.context().close();

      // The first paint: no script of the shell's or of an app's runs.
      const first = await open(scheme);
      await first.route(/\.(js|mjs)(\?|$)/, (route) => route.abort());
      await first.goto(`${platform.url}/`);
      expect(await background(first.mainFrame(), "html")).toBe(shell);
      // Each frame's page, framed as the shell frames it, with no script either.
      await first.evaluate(() => {
        document.body.innerHTML = "";
        const frame = document.createElement("iframe");
        frame.src = "/apps/machines/";
        frame.setAttribute("sandbox", "allow-scripts");
        frame.style.cssText = "display: block; width: 1392px; height: 900px";
        document.body.append(frame);
      });
      const machinesFirst = await frameOf(first, "machines");
      await machinesFirst.waitForLoadState();
      expect(await background(machinesFirst, "html")).toBe(machinesPage);
      await first.context().close();
    });
  }

  test("Home, Machines and Settings do not move as their content comes", async () => {
    const page = await open("light", recordShifts);
    await page.goto(`${platform.url}/`);
    const recent = page.getByRole("region", { name: "Recent" });
    await recent.getByText("server", { exact: true }).waitFor();
    await page.waitForTimeout(500);
    expect(await shifted(page.mainFrame())).toBeLessThan(0.001);

    await page.goto(`${platform.url}/a/machines/`);
    const machines = await frameOf(page, "machines");
    await machines.locator("[data-machine-row]").first().waitFor();
    await machines.getByLabel("Command to connect a computer").waitFor();
    await page.waitForTimeout(500);
    expect(await shifted(machines)).toBeLessThan(0.001);

    await page.goto(`${platform.url}/settings/members`);
    await page.getByText("bea@example.com").waitFor();
    await page.waitForTimeout(500);
    expect(await shifted(page.mainFrame())).toBeLessThan(0.001);
    await page.context().close();
  });

  test("with Dark chosen and the system light, the first paint of the shell and Machines is dark, including after a reload", async () => {
    // Dark as it is settled: the system dark, nothing chosen.
    const settledPage = await open("dark");
    await settledPage.goto(`${platform.url}/a/machines/`);
    const machines = await frameOf(settledPage, "machines");
    await machines.getByText("Computers", { exact: true }).waitFor();
    const shell = await background(settledPage.mainFrame(), "html");
    const machinesPage = await background(machines, "html");
    await settledPage.context().close();
    expect(shell).not.toBe("255,255,255");

    const chosen = await ada.call("POST", "/shell/appearance", {
      appearance: "dark",
    });
    expect(chosen.status).toBe(200);
    try {
      const page = await open("light", recordFirstPaint);
      for (const load of [
        () => page.goto(platform.url + "/a/machines/"),
        () => page.reload(),
      ]) {
        await load();
        expect(await firstPaintOf(page.mainFrame())).toBe(shell);
        const machinesFrame = await frameOf(page, "machines");
        expect(new URL(machinesFrame.url()).searchParams.get("bb-theme")).toBe(
          "dark",
        );
        expect(await firstPaintOf(machinesFrame)).toBe(machinesPage);
      }
      // Settings shows the choice.
      await page.goto(`${platform.url}/settings/appearance`);
      await expect
        .poll(() =>
          page
            .getByRole("radio", { name: "Dark" })
            .getAttribute("aria-checked"),
        )
        .toBe("true");
      await page.context().close();
    } finally {
      await ada.call("POST", "/shell/appearance", { appearance: "system" });
    }
  });
});
