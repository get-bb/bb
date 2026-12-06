/**
 * Page loads that do not flicker (the restyle's follow-up): what a person sees between the first
 * paint and a settled page, through a real platform with Agents and Machines, in Chromium.
 *
 * - The first paint, before any script has run, is in bb box's colors: the shell's page, a
 *   frame's page (Machines'), and Agents' picture of itself loading, which has the layout the
 *   app will have (its sidebar and main view) and draws a thread for a thread's address.
 * - Home, Machines and Settings do not move as their content comes (no layout shift).
 * - The owner's case: an Agents thread opened by its address and reloaded goes from its
 *   picture of itself loading to the thread in one step, never through an empty sidebar or a
 *   thread without its messages, and never with the new thread's composer ("Ask anything").
 * - Light or dark is the person's Appearance, the shell's: with Dark chosen and the system
 *   light, the first frame painted of the shell, of Machines and of an Agents thread reloaded is
 *   dark (docs/protocol/4-frames.md, "Light and dark").
 * - Switching threads in Agents' sidebar, and Back and Forward between them, go from one thread
 *   to the other in one step, over a server a round trip away: every frame painted shows the
 *   thread before or the thread after, never an empty view, the new thread's composer ("Ask
 *   anything") or "Syncing messages...". A new thread, then a thread: the new thread, then the
 *   thread, never an empty view between them.
 *
 * Chromium only: layout shifts are measured with its Layout Instability API, which the other
 * engines do not have, and the rest is the same code in every engine.
 */
// What runs in the page: the DOM's types.
/// <reference lib="dom" />
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { launch } from "../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  type Person,
  type Running,
  withTwo,
} from "../../../platform/test/platform.ts";
import { machinesApp, stopDaemons } from "../../machines/test/helpers.ts";
import { agentsApp } from "./backend.ts";
import { Client, echoEnv, requestId, settled } from "./helpers.ts";

type Browser = Awaited<ReturnType<typeof launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
type Frame = ReturnType<Page["mainFrame"]>;
type Scheme = "light" | "dark";

let platform: Running;
let ada: Person;
let browser: Browser;
let client: Client;
/** A thread of Ada's with a reply, opened by its address. */
let thread: string;

beforeAll(async () => {
  let workspace: string;
  ({ platform, ada, workspace } = await withTwo({
    apps: appsDir(agentsApp, machinesApp),
    env: echoEnv,
  }));
  await platform.waitFor(/\[agents\] ready/, 60_000);
  await platform.waitFor(/\[machines\] ready/, 60_000);
  client = new Client(platform, ada, workspace);
  for (const text of ["Check the release build", "Restyle the shell"]) {
    const made = (await client.ok("threads.create", {
      text,
      requestId: requestId(),
    })) as { id: string };
    const view = await client.follow(made.id);
    try {
      await view.until(settled, 60_000);
    } finally {
      view.events.close();
    }
    thread = made.id;
  }
  browser = await launch("chromium");
});
afterAll(async () => {
  await browser?.close();
  await stopDaemons();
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

/**
 * In Agents' frame, what each painted frame shows, from the frame's first byte: whether the
 * picture of the page loading is up (and which view it draws), the threads in the sidebar, the
 * thread's messages, and whether the new thread's composer is there.
 */
const recordAgents = () => {
  if (!location.pathname.startsWith("/apps/agents/")) return;
  const seen: unknown[] = [];
  (window as unknown as { seen: unknown[] }).seen = seen;
  const look = () => {
    // From the first frame after the page's HTML is read (before any of its scripts has run).
    if (document.readyState !== "loading")
      seen.push({
        picture: document.getElementById("boot-shell") !== null,
        view: document.documentElement.dataset.bootView,
        threads: document.querySelectorAll("[data-thread-item]").length,
        messages: document.querySelectorAll("[data-message-id]").length,
        newThread:
          document.querySelector('[aria-placeholder="Ask anything"]') !== null,
      });
    requestAnimationFrame(look);
  };
  look();
};

/**
 * In each document, from its first byte: its background as the first frame painted has it (a
 * frame's callbacks run before it is painted), and Agents' picture of itself loading's, if it is
 * there by then.
 */
const recordFirstPaint = () => {
  const look = () => {
    const root = document.documentElement;
    if (root === null) return requestAnimationFrame(look);
    (window as unknown as { firstPaint: unknown }).firstPaint = {
      root: getComputedStyle(root).backgroundColor,
      picture:
        document.getElementById("boot-main") === null
          ? null
          : getComputedStyle(document.getElementById("boot-main")!)
              .backgroundColor,
    };
  };
  requestAnimationFrame(look);
};
/** A color as the screen has it (rgb), whatever notation it was written in. */
const screenColor = (frame: Frame, color: string | null) =>
  color === null
    ? null
    : frame.evaluate((color) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        const paint = canvas.getContext("2d")!;
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        return paint.getImageData(0, 0, 1, 1).data.slice(0, 3).join(",");
      }, color);
/** What the first frame painted of a document had, as the screen has it. */
const firstPaintOf = async (frame: Frame) => {
  const seen = (
    await frame.waitForFunction(
      () => (window as unknown as { firstPaint?: unknown }).firstPaint,
    )
  ).jsonValue() as Promise<{ root: string; picture: string | null }>;
  const { root, picture } = await seen;
  return {
    root: await screenColor(frame, root),
    picture: await screenColor(frame, picture),
  };
};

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
      await settledPage.goto(`${platform.url}/a/agents/${thread}`);
      const agents = await frameOf(settledPage, "agents");
      await agents.locator("[data-message-id]").first().waitFor();
      const sidebar = await background(agents, '[data-slot="sidebar-wrapper"]');
      const main = await background(agents, '[data-slot="sidebar-inset"]');
      await settledPage.context().close();

      // The first paint: no script of the shell's or of an app's runs.
      const first = await open(scheme);
      await first.route(/\.(js|mjs)(\?|$)/, (route) => route.abort());
      await first.goto(`${platform.url}/`);
      expect(await background(first.mainFrame(), "html")).toBe(shell);
      // Each frame's page, framed as the shell frames it, with no script either.
      await first.evaluate((thread) => {
        document.body.innerHTML = "";
        for (const src of ["/apps/machines/", `/apps/agents/${thread}`]) {
          const frame = document.createElement("iframe");
          frame.src = src;
          frame.setAttribute("sandbox", "allow-scripts");
          frame.style.cssText = "display: block; width: 1392px; height: 900px";
          document.body.append(frame);
        }
      }, thread);
      const machinesFirst = await frameOf(first, "machines");
      const agentsFirst = await frameOf(first, "agents");
      await agentsFirst.locator("#boot-shell").waitFor();
      await machinesFirst.waitForLoadState();
      expect(await background(machinesFirst, "html")).toBe(machinesPage);
      // Agents' picture of itself loading has the app's layout and colors, and draws a thread.
      expect(
        await agentsFirst.evaluate(
          () => document.documentElement.dataset.bootView,
        ),
      ).toBe("thread");
      expect(await background(agentsFirst, "#boot-main")).toBe(main);
      expect(await background(agentsFirst, "#boot-sidebar")).toBe(sidebar);
      await first.context().close();
    });
  }

  test("Home, Machines and Settings do not move as their content comes", async () => {
    const page = await open("light", recordShifts);
    await page.goto(`${platform.url}/`);
    const recent = page.getByRole("region", { name: "Recent" });
    await recent.getByText("Restyle the shell").waitFor();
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

  test("an Agents thread opened by its address, and reloaded, shows the thread in one step", async () => {
    const page = await open("light", recordAgents);
    for (const load of [
      () => page.goto(`${platform.url}/a/agents/${thread}`),
      () => page.reload(),
    ]) {
      await load();
      const agents = await frameOf(page, "agents");
      await agents.locator("[data-message-id]").first().waitFor();
      await page.waitForTimeout(500);
      const seen = (await agents.evaluate(
        () => (window as unknown as { seen: unknown[] }).seen,
      )) as {
        picture: boolean;
        view: string;
        threads: number;
        messages: number;
        newThread: boolean;
      }[];
      // From its first paint, the picture of a thread loading.
      expect(seen[0]).toMatchObject({ picture: true, view: "thread" });
      // Once it is gone: the threads and the thread's messages, and never a new thread's
      // composer.
      const shown = seen.filter((each) => !each.picture);
      expect(shown.length).toBeGreaterThan(0);
      for (const each of shown) {
        expect(each.threads).toBeGreaterThan(0);
        expect(each.messages).toBeGreaterThan(0);
        expect(each.newThread).toBe(false);
      }
    }
    await page.context().close();
  });

  test("with Dark chosen and the system light, the first paint of the shell, Machines and an Agents thread reloaded is dark", async () => {
    // Dark as it is settled: the system dark, nothing chosen.
    const settledPage = await open("dark");
    await settledPage.goto(`${platform.url}/a/machines/`);
    const machines = await frameOf(settledPage, "machines");
    await machines.getByText("Computers", { exact: true }).waitFor();
    const shell = await background(settledPage.mainFrame(), "html");
    const machinesPage = await background(machines, "html");
    await settledPage.goto(`${platform.url}/a/agents/${thread}`);
    const agents = await frameOf(settledPage, "agents");
    await agents.locator("[data-message-id]").first().waitFor();
    const main = await background(agents, '[data-slot="sidebar-inset"]');
    await settledPage.context().close();
    expect(shell).not.toBe("255,255,255");

    const chosen = await ada.call("POST", "/shell/appearance", {
      appearance: "dark",
    });
    expect(chosen.status).toBe(200);
    try {
      const page = await open("light", recordFirstPaint);
      await page.goto(`${platform.url}/a/machines/`);
      expect((await firstPaintOf(page.mainFrame())).root).toBe(shell);
      const machinesFrame = await frameOf(page, "machines");
      expect(new URL(machinesFrame.url()).searchParams.get("bb-theme")).toBe(
        "dark",
      );
      expect((await firstPaintOf(machinesFrame)).root).toBe(machinesPage);

      for (const load of [
        () => page.goto(`${platform.url}/a/agents/${thread}`),
        () => page.reload(),
      ]) {
        await load();
        expect((await firstPaintOf(page.mainFrame())).root).toBe(shell);
        const agentsFrame = await frameOf(page, "agents");
        // From its first paint, Agents' picture of itself loading, dark.
        expect((await firstPaintOf(agentsFrame)).picture).toBe(main);
        await agentsFrame.locator("[data-message-id]").first().waitFor();
        expect(
          await background(agentsFrame, '[data-slot="sidebar-inset"]'),
        ).toBe(main);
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

/** What each thread switched between says, and so what tells it on screen. */
const switching = {
  from: "Switch from the release notes",
  to: "Switch to the upload limits",
} as const;
type Shown = {
  /** Which of the threads' messages are on screen: drawn, in view, not see-through. */
  from: boolean;
  to: boolean;
  /** A new thread's composer, empty view or not. */
  newThread: boolean;
  /** "Syncing messages..." or "Loading messages..." over the composer. */
  syncing: boolean;
  /** Agents' picture of itself loading. */
  picture: boolean;
};

/**
 * In Agents' frame, what each painted frame shows (a frame's callbacks run before it is
 * painted): which of the two threads' messages are on screen, whether a new thread's composer
 * is, and whether the composer says its messages are syncing. Kept in `window.switches` from
 * when the test empties it.
 */
const recordSwitches = ({ from, to }: { from: string; to: string }) => {
  if (!location.pathname.startsWith("/apps/agents/")) return;
  const seen: unknown[] = [];
  (window as unknown as { switches: unknown[] }).switches = seen;
  // Drawn where a person sees it: in the window, and neither hidden nor see-through.
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    if (box.height === 0 || box.bottom <= 0 || box.top >= innerHeight)
      return false;
    let opacity = 1;
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
      opacity *= Number(style.opacity);
    }
    return opacity > 0.5;
  };
  const shows = (text: string) =>
    [...document.querySelectorAll("[data-message-id]")].some(
      (message) => message.textContent?.includes(text) && visible(message),
    );
  const look = () => {
    if (document.readyState !== "loading") {
      const said = document.body.innerText;
      seen.push({
        from: shows(from),
        to: shows(to),
        newThread:
          document.querySelector('[aria-placeholder="Ask anything"]') !== null,
        syncing: /(Syncing|Loading) messages/.test(said),
        picture: document.getElementById("boot-shell") !== null,
      } satisfies Shown);
    }
    requestAnimationFrame(look);
  };
  look();
};

/**
 * The frames from `act` until the thread whose messages say `settled` has been on screen a
 * while (long enough for anything that comes after it, as "Syncing messages..." did).
 */
const framesOf = async (
  agents: Frame,
  act: () => Promise<unknown>,
  settled: string,
): Promise<Shown[]> => {
  await agents.evaluate(() => {
    (window as unknown as { switches: unknown[] }).switches.length = 0;
  });
  await act();
  await agents
    .locator("[data-message-id]", { hasText: settled })
    .first()
    .waitFor();
  await agents.waitForTimeout(1_500);
  return (await agents.evaluate(
    () => (window as unknown as { switches: unknown[] }).switches,
  )) as Shown[];
};

/**
 * Every frame shows the thread before or the thread after (`before`, `after`: which of the
 * two each is), whole, and never anything between them: once the next is on screen, the one
 * before is not drawn again.
 */
const oneStep = (frames: Shown[], before: "from" | "to") => {
  const after = before === "from" ? "to" : "from";
  expect(frames.length).toBeGreaterThan(10);
  let arrived = false;
  frames.forEach((frame, index) => {
    const where = `frame ${index} of ${frames.length}: ${JSON.stringify(frame)}`;
    expect(frame.picture, where).toBe(false);
    expect(frame.newThread, where).toBe(false);
    expect(frame.syncing, where).toBe(false);
    // One thread, the one before or the one after.
    expect(frame[before] !== frame[after], where).toBe(true);
    if (frame[after]) arrived = true;
    else expect(arrived, where).toBe(false);
  });
  expect(frames.at(-1)?.[after]).toBe(true);
};

describe("switching threads", () => {
  /** The two threads switched between, by what each says. */
  const ids = { from: "", to: "" };
  beforeAll(async () => {
    for (const which of ["to", "from"] as const) {
      const made = (await client.ok("threads.create", {
        text: switching[which],
        requestId: requestId(),
      })) as { id: string };
      const view = await client.follow(made.id);
      try {
        await view.until(settled, 60_000);
      } finally {
        view.events.close();
      }
      ids[which] = made.id;
    }
  });

  /**
   * Ada on the thread switched from, with Agents' reads of a thread's state (a read ahead, and
   * the one each opened thread begins with) taking `READ_MS` longer, as over a server a round
   * trip or two away: what lasted a frame on a fast machine lasts long enough to be caught.
   */
  const READ_MS = 600;
  const onFrom = async () => {
    const page = await open("light");
    await page.context().addInitScript(recordSwitches, switching);
    await page.goto(`${platform.url}/a/agents/${ids.from}`);
    const agents = await frameOf(page, "agents");
    await agents
      .locator("[data-message-id]", { hasText: switching.from })
      .first()
      .waitFor();
    // The page's picture of itself loading is lifted (it is over the thread for a frame or two
    // after the thread is in).
    await agents.locator("#boot-shell").waitFor({ state: "detached" });
    await page.context().route(/\/threads\.state(\?|$)/, async (route) => {
      await new Promise((done) => setTimeout(done, READ_MS));
      await route.continue().catch(() => undefined);
    });
    return { page, agents };
  };
  const row = (agents: Frame, text: string) =>
    agents
      .locator("[data-thread-item]", { hasText: text })
      .locator('[data-testid^="sidebar-row"]')
      .first();

  test("a thread clicked in the sidebar replaces the one on screen in one step, read or not, and so do Back and Forward", async () => {
    const { page, agents } = await onFrom();
    // Not read yet: the thread on screen stays until it is.
    oneStep(
      await framesOf(
        agents,
        () => row(agents, switching.to).click(),
        switching.to,
      ),
      "from",
    );
    // Read a moment ago: at once, and its socket's catching up says nothing.
    oneStep(
      await framesOf(
        agents,
        () => row(agents, switching.from).click(),
        switching.from,
      ),
      "to",
    );
    oneStep(await framesOf(agents, () => page.goBack(), switching.to), "from");
    oneStep(
      await framesOf(agents, () => page.goForward(), switching.from),
      "to",
    );
    await page.context().close();
  });

  test("a new thread, then a thread: the new thread, then the thread, never an empty view between", async () => {
    const { page, agents } = await onFrom();
    await agents.getByRole("button", { name: "New thread" }).first().click();
    await agents.locator('[aria-placeholder="Ask anything"]').waitFor();
    await agents.waitForTimeout(500);
    const frames = await framesOf(
      agents,
      () => row(agents, switching.to).click(),
      switching.to,
    );
    expect(frames.length).toBeGreaterThan(10);
    let arrived = false;
    frames.forEach((frame, index) => {
      const where = `frame ${index} of ${frames.length}: ${JSON.stringify(frame)}`;
      expect(frame.picture, where).toBe(false);
      expect(frame.syncing, where).toBe(false);
      expect(frame.from, where).toBe(false);
      // The new thread (its composer, no messages), or the thread with its messages.
      if (frame.to) arrived = true;
      else expect(frame.newThread && !arrived, where).toBe(true);
    });
    expect(frames.at(-1)?.to).toBe(true);
    await page.context().close();
  });
});
