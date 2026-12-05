// Agents' web app on its real backend, in bb box's frame, in Chromium, Firefox and WebKit: a
// real platform started by the platform's own test harness, with the real Agents app
// (`bb-box/apps/agents`, its build as the frontend), the echo model and a scratch HOME. Ada
// signs up and invites Bea; a shared thread is worked in by both, end to end, live; the backend
// goes away in the middle of a reply and comes back; a private thread Bea is added to and taken
// out of leaves nothing on her page, nor its picture after a reload. A message's picture is seen
// by both and its file saved by Bea, by their links; an agent's visual is drawn in the timeline,
// and a panel it pinned beside the thread is closed by one member for both. A reply the test
// must catch running is held by the echo model (`/stall`, while the test's stall file is
// there), not caught by its length. Throughout: no console error, no uncaught error, no request
// to another host (but what `ALLOWED_ELSEWHERE` names) or to an old address, no browser storage
// given to any document of the app's frame.
// `pnpm --filter @bb-box/agents-web test:frame` (it builds the app first); screenshots with
// BB_BOX_WEB_SHOTS=1 (Chromium) to /tmp/bbn-join-*.png.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Browser,
  BrowserContext,
  ConsoleMessage,
  Frame,
  Locator,
  Page,
  Request,
  Response,
} from "playwright-core";
import { afterAll, afterEach, describe, expect, test } from "vite-plus/test";

import {
  backendPid,
  agentsApp,
} from "../../../../../apps/agents/test/backend.ts";
import {
  machinesApp,
  pairDaemon,
} from "../../../../../apps/machines/test/helpers.ts";
import {
  type Engine,
  enginePort,
  engines,
  launch,
} from "../../../../../platform/test/browsers.ts";
import {
  appsDir,
  cleanUp,
  frameCall,
  Person,
  startPlatform,
  tempDir,
  type Running,
} from "../../../../../platform/test/platform.ts";
import {
  STAND_IN_ANSWER,
  STAND_IN_CODE,
  STAND_IN_KEY,
  startStandIn,
  type StandIn,
} from "./standIn.ts";
import { fakeMcp } from "../../../../plugins/test/fake-mcp.ts";
import { watchNotServed, watchRequests, watchStorage } from "./watch.ts";

/**
 * The first port of this checkout's three engines, six apart (`enginePort`): 20270, 20276 and
 * 20282; with lanes, four blocks from 20270, the last one's apps up to 20293 (20294 to 20299 are
 * inbox.test.ts's). The platform's apps take the ports above its own.
 */
const basePort = Number(process.env["AGENTS_JOIN_PORT"] ?? 20270);
const shots = process.env["BB_BOX_WEB_SHOTS"] === "1";
const TOOL = '/tool bash {"command":"echo hi"}';
/** What the echo model writes after every answer. */
const TRAILER = "(No OPENROUTER_API_KEY is configured";

/** One person's browser: their page, and what it said and asked for. */
type Someone = {
  context: BrowserContext;
  page: Page;
  errors: string[];
  requests: ReturnType<typeof watchRequests>;
  storage: Awaited<ReturnType<typeof watchStorage>>;
  notServed: Awaited<ReturnType<typeof watchNotServed>>;
};

const rail = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Apps" })
    .getByRole("link", { name, exact: true });
const app = (one: Someone) => one.page.frameLocator("iframe.app-frame");
/** The frame of the app the shell shows: Agents', or Machines' (the shell shows one at a time). */
const appFrame = (one: Someone): Frame => {
  const found = one.page
    .frames()
    .find((frame) =>
      /^\/apps\/(agents|machines)\//.test(new URL(frame.url()).pathname),
    );
  if (found === undefined) throw new Error("The app's frame is not there.");
  return found;
};
/**
 * The contrast of the element showing `text` against the first background behind it with a
 * color (WCAG's ratio, 1 to 21).
 */
const contrastOf = (one: Someone, text: string) =>
  appFrame(one).evaluate((text) => {
    const shown = [...document.querySelectorAll<HTMLElement>("body *")].find(
      (element) =>
        element.childElementCount === 0 && element.textContent?.trim() === text,
    );
    if (shown === undefined) return 0;
    const channels = (color: string) => {
      const canvas = document.createElement("canvas").getContext("2d")!;
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    let behind: Element | null = shown;
    let background = [255, 255, 255, 255];
    while (behind !== null) {
      const color = channels(getComputedStyle(behind).backgroundColor);
      if (color[3]! > 0) {
        background = color;
        break;
      }
      behind = behind.parentElement;
    }
    const style = getComputedStyle(shown);
    const [r, g, b, a] = channels(style.color);
    const alpha = (a! / 255) * Number(style.opacity);
    const mixed = [r!, g!, b!].map(
      (c, i) => c * alpha + background[i]! * (1 - alpha),
    );
    const luminance = (rgb: number[]) => {
      const [lr, lg, lb] = rgb.map((c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
    };
    const [hi, lo] = [luminance(mixed), luminance(background)].sort(
      (x, y) => y - x,
    );
    return (hi! + 0.05) / (lo! + 0.05);
  }, text);
/**
 * What Agents draws in blue, here: each visible element whose text, fill, border or outline is
 * a blue (a hue from cyan to violet, not grey), with the colour as the browser resolved it.
 */
const bluesDrawn = (one: Someone) =>
  appFrame(one).evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ink = canvas.getContext("2d", { willReadFrequently: true })!;
    // Painted and read back: whatever its syntax (oklch, color-mix), a colour as sRGB.
    const rgbOf = (value: string) => {
      ink.clearRect(0, 0, 1, 1);
      ink.fillStyle = "rgba(0, 0, 0, 0)";
      ink.fillStyle = value;
      ink.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const blue = (value: string) => {
      if (value === "" || value === "none" || value === "transparent")
        return false;
      const [r, g, b, alpha] = rgbOf(value) as [number, number, number, number];
      if (alpha < 0.04) return false;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      // Grey, or near enough: an ink's faint warmth or coolness is not a colour.
      if (max - min < 28) return false;
      let hue: number;
      if (max === r) hue = ((g - b) / (max - min)) * 60;
      else if (max === g) hue = (2 + (b - r) / (max - min)) * 60;
      else hue = (4 + (r - g) / (max - min)) * 60;
      hue = (hue + 360) % 360;
      return hue >= 185 && hue <= 265;
    };
    const found = new Set<string>();
    for (const element of document.querySelectorAll<Element>("body *")) {
      // A sprite's symbols and an SVG's definitions are drawn only where something uses them
      // (WebKit gives their paths a box all the same).
      if (element.closest("symbol, defs, clipPath, mask, pattern, marker"))
        continue;
      const box = element.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.opacity === "0") continue;
      const hasText = [...element.childNodes].some(
        (node) =>
          node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "",
      );
      const parts: [string, string][] = [
        ["background", style.backgroundColor],
        ["fill", element instanceof SVGElement ? style.fill : ""],
        [
          "stroke",
          element instanceof SVGElement && style.stroke !== "none"
            ? style.stroke
            : "",
        ],
        [
          "text",
          hasText || element instanceof SVGTextElement ? style.color : "",
        ],
        [
          "border",
          style.borderTopStyle !== "none" &&
          parseFloat(style.borderTopWidth) > 0
            ? style.borderTopColor
            : "",
        ],
        [
          "outline",
          style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0
            ? style.outlineColor
            : "",
        ],
      ];
      for (const [part, value] of parts) {
        if (!blue(value)) continue;
        const name = (
          element.getAttribute("aria-label") ??
          element.textContent ??
          ""
        )
          .trim()
          .slice(0, 30);
        const classes = String(element.getAttribute("class") ?? "").slice(
          0,
          80,
        );
        found.add(
          `${element.tagName.toLowerCase()} "${name}" ${part} ${value} [${classes}]`,
        );
      }
    }
    return [...found];
  });
/** Every blue drawn, by where it was seen; the last test says it is empty. */
const bluesSeen: string[] = [];
const noBlue = async (one: Someone, where: string) => {
  for (const blue of await bluesDrawn(one)) bluesSeen.push(`${where}: ${blue}`);
};
/** A thread's id, from its address. */
const idOf = (address: string) => new URL(address).pathname.split("/").at(-1)!;
/** How many times the page shows this text, in what a person can read. */
const shown = async (one: Someone, text: string) =>
  (await appFrame(one).evaluate(() => document.body.innerText)).split(text)
    .length - 1;
/**
 * Where the open thread's timeline shows this text: each row that has it, by its id and kind. A
 * row drawn twice is the same id twice; one message's words counted once each.
 */
const inTimeline = (one: Someone, text: string) =>
  appFrame(one).evaluate(
    (text) =>
      [...document.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")]
        .filter((row) => row.innerText.includes(text))
        .map(
          (row) =>
            `${row.getAttribute("data-timeline-row-kind")}:${row.getAttribute("data-timeline-row-id")}`,
        ),
    text,
  );
/** Waits until the open thread's timeline shows this text in exactly `times` rows. */
const inTimelineTimes = async (one: Someone, text: string, times: number) => {
  let rows: string[] = [];
  try {
    await expect
      .poll(
        async () => {
          rows = await inTimeline(one, text).catch(() => []);
          return rows.length;
        },
        { timeout: 30_000 },
      )
      .toBe(times);
  } catch (error) {
    // Which rows have it: one row twice is a row drawn twice.
    throw new Error(
      `"${text}" in ${rows.length} rows, not ${times}: ${rows.join(", ")}`,
      {
        cause: error,
      },
    );
  }
};
/**
 * The colours an element is drawn in (its text, background and border), each as sRGB through a
 * canvas, which reads whatever form the browser computes (`oklab()`, `color-mix()`'s result), and
 * those that are blue: blue clearly above both red and green.
 */
const bluesOf = (element: Locator) =>
  element.evaluate((element) => {
    const style = getComputedStyle(element);
    const canvas = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true })!;
    return [style.color, style.backgroundColor, style.borderTopColor].filter(
      (colour) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = "#000";
        canvas.fillStyle = colour;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1)
          .data as unknown as number[];
        return a! > 0 && b! - Math.max(r!, g!) > 24;
      },
    );
  });
/** Waits until the page shows this text exactly `times` times. */
const showsTimes = async (
  one: Someone,
  text: string,
  times: number,
  timeout = 30_000,
) => {
  await expect
    .poll(() => shown(one, text).catch(() => -1), { timeout })
    .toBe(times);
};
/**
 * Press a button until what it does shows. A press on a button the page is swapping (Send for
 * Stop as a reply begins) can land on nothing, however long one waits first; pressed again, it
 * lands.
 */
const pressUntil = async (button: Locator, done: Locator) => {
  for (let tries = 0; tries < 10; tries++) {
    if (await done.isVisible()) return;
    await button.click({ timeout: 10_000 }).catch(() => {});
    if (
      await done.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      )
    )
      return;
  }
  await done.waitFor();
};
const composer = (one: Someone) => app(one).getByRole("textbox").first();
/** A picture of one pixel, in PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** The address of each picture of a message the page shows, loaded (a message's pictures
 * travel without their names, so they are told apart by thread). */
const picturesShown = (one: Someone) =>
  appFrame(one).evaluate(() =>
    [
      ...document.querySelectorAll<HTMLImageElement>(
        "button[aria-label^='Preview '] img",
      ),
    ]
      .filter((image) => image.complete && image.naturalWidth > 0)
      .map((image) => image.src),
  );
/** Whether the page shows a picture of a message by its link, loaded. */
const pictureShown = async (one: Someone) =>
  (await picturesShown(one)).some((src) =>
    new URL(src).pathname.startsWith("/open/agents/pages/image/"),
  );
/** Attach files to the open composer, as the person picking them would. */
const attach = (
  one: Someone,
  files: { name: string; mimeType: string; buffer: Buffer }[],
) => app(one).locator("input[type=file]").first().setInputFiles(files);
/**
 * From now on, every upload's progress the page shows ("37%"), in the order shown, kept in the
 * frame (read with `progressSeen`): a MutationObserver sees each one drawn, however briefly.
 */
const watchProgress = (one: Someone) =>
  appFrame(one).evaluate(() => {
    const seen: string[] = [];
    (globalThis as { __progressSeen?: string[] }).__progressSeen = seen;
    const look = () => {
      for (const element of document.querySelectorAll("span")) {
        const text = element.textContent?.trim() ?? "";
        if (
          /^\d{1,3}%$/.test(text) &&
          element.childElementCount === 0 &&
          seen.at(-1) !== text
        )
          seen.push(text);
      }
    };
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
const progressSeen = (one: Someone) =>
  appFrame(one).evaluate(
    () => (globalThis as { __progressSeen?: string[] }).__progressSeen ?? [],
  );
/** An item of the menu the web app draws for itself (contextMenuFallback.ts), by its words. */
const menuItem = (one: Someone, label: string) =>
  app(one)
    .locator(".menu-surface[data-level] button")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .first();
/**
 * Send what the composer holds. While a reply is written, Enter steers it (Agents' default)
 * and Ctrl or Cmd with Enter queues the message behind it (`composer.sendAlternate`).
 */
const send = async (one: Someone, text: string, keys = "Enter") => {
  await composer(one).fill(text);
  await one.page.keyboard.press(keys);
};
/**
 * Send what the composer holds, pressing Enter again until it has left the composer. In WebKit,
 * a press made just after the thread's page was opened was lost in 2 runs of 10: the words stayed
 * in the composer, with the focus in it, and nothing was asked of the backend. Pressed again, it
 * lands. A press that sent empties the composer, so nothing is sent twice.
 */
const sendUntilSent = async (one: Someone, text: string) => {
  await composer(one).fill(text);
  for (let tries = 0; tries < 5; tries++) {
    await one.page.keyboard.press("Enter");
    const sent = await expect
      .poll(async () => (await composer(one).innerText()).trim(), {
        timeout: 5_000,
      })
      .toBe("")
      .then(
        () => true,
        () => false,
      );
    if (sent) return;
    await composer(one).focus();
  }
  // Why the page held it, for next time: what its send button says (why it would not send), and
  // what it asked for that has no answer yet.
  const button = await app(one)
    .locator("[data-composer-send]")
    .first()
    .getAttribute("aria-label", { timeout: 1_000 })
    .catch(() => "no send button");
  throw new Error(
    `"${text}" stayed in the composer. Its send button: "${button}". On their way: ${one.requests.onTheirWay()}`,
  );
};
/**
 * Holds the answer to `one`'s next `threads.send` until `release`: the message reaches the
 * backend at once, and the run it starts is shown, while the page still waits for the answer, as
 * it did for seconds on a loaded machine.
 */
const holdNextSendAnswer = async (one: Someone) => {
  const sends = "**/app.bb.agents/threads.send";
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let answered: Promise<void> | undefined;
  await one.page.route(sends, (route) => {
    if (answered !== undefined) return route.continue();
    answered = (async () => {
      const response = await route.fetch();
      await released;
      await route.fulfill({ response });
    })();
    return answered;
  });
  return {
    release: async () => {
      release();
      await answered;
      await one.page.unroute(sends);
    },
  };
};
/**
 * Press a toggle of the page's (a panel's, the terminal drawer's) to turn it `on` or off: first
 * it is known to stand the other way, then it is seen to have turned. A press made while it
 * already stood as asked would turn it back.
 */
const turn = async (one: Someone, name: string, on: boolean) => {
  const toggle = app(one).getByRole("button", { name, exact: true });
  await expect
    .poll(() => toggle.getAttribute("aria-pressed"), { timeout: 30_000 })
    .toBe(String(!on));
  await toggle.click();
  await expect
    .poll(() => toggle.getAttribute("aria-pressed"), { timeout: 30_000 })
    .toBe(String(on));
};
/** The thread's details card, opened from its pane toggle (it starts closed, as BB's). */
const details = async (one: Someone) => {
  const toggle = app(one).getByRole("button", {
    name: "Toggle thread details panel",
    exact: true,
  });
  await toggle.waitFor({ timeout: 30_000 });
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
};
/** The thread is at rest: nothing to stop. */
const idle = async (one: Someone, timeout = 30_000) => {
  await app(one).getByRole("button", { name: "Stop generation" }).waitFor({
    state: "detached",
    timeout,
  });
};
/** Wait until nothing the page asked for is on its way (watch.ts). */
const quiet = (one: Someone) => one.requests.quiet();
// Only before leaving a document: Chromium need not wait an extra quiet second once all
// outstanding requests have answers. Keep the full observation window at assertion sites.
const beforeLeaving = (one: Someone) =>
  one.requests.quiet(
    60_000,
    one.page.context().browser()?.browserType().name() === "chromium"
      ? 0
      : 1_000,
  );
/** A reply is being written: the composer offers to stop it. */
const busy = (one: Someone) =>
  app(one)
    .getByRole("button", { name: "Stop generation" })
    .waitFor({ timeout: 30_000 });
/**
 * For `ms`, at every frame the browser draws, how far any row of the open thread's timeline is
 * drawn over the row above it, at most, and which: "none" for a pixel or less.
 */
const rowsOver = (one: Someone, ms: number) =>
  appFrame(one).evaluate(async (ms) => {
    let worst = 0;
    let where = "";
    const start = performance.now();
    await new Promise<void>((resolve) => {
      const tick = () => {
        const rows = [...document.querySelectorAll("[data-timeline-row-kind]")]
          .map((row) => ({
            rect: row.getBoundingClientRect(),
            kind: row.getAttribute("data-timeline-row-kind"),
          }))
          .filter((row) => row.rect.height > 0)
          .sort((a, b) => a.rect.top - b.rect.top);
        for (let index = 1; index < rows.length; index++) {
          const over = rows[index - 1]!.rect.bottom - rows[index]!.rect.top;
          if (over > worst) {
            worst = over;
            where = `${rows[index - 1]!.kind} over ${rows[index]!.kind}`;
          }
        }
        if (performance.now() - start < ms) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return worst <= 1 ? "none" : `${Math.round(worst)} px, ${where}`;
  }, ms);

/** The model provider the backend offers beside the echo model, for signing in (standIn.ts). */
afterAll(cleanUp);

/**
 * Two people in one engine, in order: join-chromium.test.ts, join-firefox.test.ts and
 * join-webkit.test.ts run one each, side by side, each file in its own worker with its own
 * platform on its own port. An engine `BB_BOX_ENGINES` leaves out is skipped.
 */
type Lane = "chat" | "people" | "files" | "settings";
const lanes: Lane[] = ["chat", "people", "files", "settings"];
export function joinSuite(engine: Engine, lane?: Lane) {
  // The full matrix uses one worker per engine. In the blocking Chromium set, each lane
  // owns its platform, users, browser, observer and fixed port block. Do not share cookies
  // across platforms. Scenarios *within* a lane reuse the same signed-in pages.
  const port = lane
    ? basePort + lanes.indexOf(lane) * 6
    : enginePort(basePort, engine, 6);
  const cases =
    (part: Lane | "extended") =>
    (title: string, check: () => void | Promise<void>) => {
      if (lane === part || lane === undefined) test(title, check);
    };
  const chat = cases("chat"),
    people = cases("people"),
    files = cases("files"),
    settings = cases("settings"),
    extended = cases("extended");
  (engines.includes(engine) ? describe : describe.skip)(engine, () => {
    let standIn: StandIn | undefined;
    /** The stand-in MCP servers connectors are added for, closed with the platform. */
    const mcps: Awaited<ReturnType<typeof fakeMcp>>[] = [];
    let platform: Running;
    let browser: Browser;
    let ada: Someone;
    let bea: Someone;
    /** While this file is there, the echo model holds a reply to a message with a line `/stall`. */
    const stallFile = join(tempDir("stall"), "stall");
    const stall = {
      on: () => writeFileSync(stallFile, ""),
      off: () => rmSync(stallFile, { force: true }),
    };
    // A test that fails while a reply is held leaves none held for the next.
    afterEach(() => stall.off());
    let threadAddress = "";
    /** The thread a picture and a file were sent in. */
    let pictureAddress = "";
    /** The server's computer's home here: a scratch folder, Ada's threads' machine. */
    const home = tempDir("home");
    /** A screenshot to /tmp/bbn-join-<name>.png, or to the path given. */
    const shot = async (one: Someone, name: string) => {
      // Every screen shot is a screen looked at for blue, in every engine.
      await noBlue(one, name);
      if (!(shots && engine === "chromium")) return;
      // Once what moves has come to rest (a list's rows slide into place as it is drawn).
      await expect
        .poll(() =>
          appFrame(one).evaluate(
            () =>
              document
                .getAnimations()
                .filter(
                  (motion) =>
                    motion.playState === "running" &&
                    motion.effect?.getComputedTiming().endTime !== Infinity,
                ).length,
          ),
        )
        .toBe(0);
      await one.page.screenshot({
        path: name.startsWith("/") ? name : `/tmp/bbn-join-${name}.png`,
      });
    };
    /** A shot light, `<name>-light.png`, then dark, `<name>-dark.png`, as the shell draws each. */
    const shotLightAndDark = async (one: Someone, name: string) => {
      await shot(one, `${name}-light.png`);
      // The shell follows the system, and tells the frame; each page draws itself again.
      for (const scheme of ["dark", "light"] as const) {
        await one.page.emulateMedia({ colorScheme: scheme });
        await one.page.waitForTimeout(1_000);
        if (scheme === "dark") await shot(one, `${name}-dark.png`);
      }
    };
    const someone = async (): Promise<Someone> => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const storage = await watchStorage(context);
      const notServed = await watchNotServed(context);
      const page = await context.newPage();
      const one: Someone = {
        context,
        page,
        errors: [],
        requests: watchRequests(page),
        storage,
        notServed,
      };
      // Each with the test it came in.
      const during = () =>
        expect.getState().currentTestName?.split(" > ").at(-1) ?? "";
      page.on("console", (message: ConsoleMessage) => {
        if (message.type() === "error")
          one.errors.push(
            `console: ${message.text()} (${message.location().url}) in ${during()}`,
          );
      });
      page.on("pageerror", (error) =>
        one.errors.push(`uncaught: ${error.message} in ${during()}`),
      );
      return one;
    };
    /**
     * An operation of Agents', as Ada (or Bea), from outside the browser (what the test sets
     * up or reads back), at the platform's address for it. Signed in once, and a frame token
     * asked for once a minute: a test that reads back until something holds asks often.
     */
    const asAda = (op: string, input: unknown) =>
      asSomeone("ada@example.com", op, input);
    /**
     * The files in Ada's drafts as the backend keeps them (`users.kept`): what her next page of
     * a thread brings back.
     */
    const keptDraftFiles = async () => {
      const kept = (await asAda("users.kept", {})) as {
        body: { items: { key: string; value: string }[] };
      };
      return kept.body.items
        .filter((item) => item.key.startsWith("agents:composer-draft:v1:"))
        .flatMap((item) =>
          (
            (JSON.parse(item.value) as { files?: { name: string }[] }).files ??
            []
          ).map((file) => file.name),
        );
    };
    /** A call to Machines' own API as Ada, as its page makes one. */
    const asAdaToMachines = (op: string, input: unknown) =>
      asSomeone("ada@example.com", op, input, "machines");
    const callers = new Map<
      string,
      Promise<{ person: Person; workspace: string; id: string }>
    >();
    const tokens = new Map<string, { value: string; at: number }>();
    const signedIn = (email: string) => {
      if (!callers.has(email)) {
        callers.set(
          email,
          (async () => {
            const person = new Person(platform.url);
            await person.signIn(email);
            const me = await person.call("GET", "/shell/me");
            return {
              person,
              workspace: me.body.workspace.id as string,
              id: me.body.me.id as string,
            };
          })(),
        );
      }
      return callers.get(email)!;
    };
    const asSomeone = async (
      email: string,
      op: string,
      input: unknown,
      appId: "agents" | "machines" = "agents",
    ) => {
      const { person, workspace } = await signedIn(email);
      let token = tokens.get(`${email} ${appId}`);
      if (token === undefined || Date.now() - token.at > 60_000) {
        token = { value: await person.frameToken(appId), at: Date.now() };
        tokens.set(`${email} ${appId}`, token);
      }
      const api = appId === "agents" ? "app.bb.agents" : "app.bb.machines";
      return frameCall(
        platform.url,
        token.value,
        `/api/w/${workspace}/${api}/${op}`,
        input,
      );
    };

    test("Ada signs up and invites Bea; both open Agents", async () => {
      standIn ??= await startStandIn();
      platform = await startPlatform({
        // With Machines: Ada's threads work on the server's computer, at home in the scratch HOME.
        apps: appsDir(agentsApp, machinesApp),
        port,
        env: {
          // A provider to sign in to, of the test's own, beside the echo model.
          ...standIn.env,
          // The echo model, whatever this machine's environment holds, holding a `/stall`
          // reply while the stall file is there.
          OPENROUTER_API_KEY: "",
          AGENTS_ECHO_TOKENS_PER_SECOND: "300",
          AGENTS_ECHO_STALL_WHILE: stallFile,
          // The stand-in MCP servers a connector is added for are on this machine's loopback
          // address, which a deployment refuses unless told otherwise.
          AGENTS_ALLOW_PRIVATE_HOSTS: "1",
          HOME: home,
        },
      });
      await platform.waitFor(/\[agents\] ready/, 60_000);
      browser = await launch(engine);
      ada = await someone();
      bea = await someone();

      await ada.page.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada.page.getByLabel("Name").fill("Ada");
      await ada.page.getByLabel("Email").fill("ada@example.com");
      await ada.page.getByLabel("Password").fill("correct horse");
      await ada.page.getByRole("button", { name: "Create account" }).click();
      // Members is in bb box's Settings.
      await rail(ada.page, "Settings").click();
      await ada.page
        .getByRole("button", { name: "Create an invitation link" })
        .click();
      const link = await ada.page.getByLabel("Invitation link").inputValue();
      await bea.page.goto(link);
      await bea.page
        .getByRole("heading", { name: "Join Ada's workspace" })
        .waitFor();
      await bea.page.getByLabel("Name").fill("Bea");
      await bea.page.getByLabel("Email").fill("bea@example.com");
      await bea.page.getByLabel("Password").fill("correct horse");
      await bea.page.getByRole("button", { name: "Create account" }).click();
      // The account's entry in the rail is named for who is signed in.
      await bea.page
        .getByRole("button", { name: "Bea (member)", exact: true })
        .waitFor();
      // What the shell said before Agents was opened is the shell's.
      ada.errors.length = 0;
      bea.errors.length = 0;

      // Bea has Agents open, with nothing in it yet.
      await rail(bea.page, "Agents").click();
      await app(bea)
        .getByRole("navigation", { name: "Threads" })
        .waitFor({ timeout: 30_000 });
      await app(bea).getByText("No threads yet").waitFor({ timeout: 30_000 });
      await rail(ada.page, "Agents").click();
      await app(ada)
        .getByText("What should we work on?")
        .waitFor({ timeout: 30_000 });
      // The model the backend offers: the echo model. Nothing switches a mode: there is none.
      await app(ada).getByText("Echo", { exact: true }).first().waitFor();
      expect(
        await app(ada).getByRole("button", { name: "Plan mode" }).count(),
      ).toBe(0);
    });

    chat(
      "Ada starts a thread from the empty state: her message, the tool call and its output",
      async () => {
        // Sent at once: Machines waits for the server's computer while it starts.
        await send(ada, TOOL);
        // A draft's address first, the thread's own once the backend has it.
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        threadAddress = ada.page.url();
        await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
        await idle(ada);
        await inTimelineTimes(ada, "The tool returned:", 1);
        await app(ada).getByText("hi", { exact: true }).first().waitFor();
        await inTimelineTimes(ada, TOOL, 1);
        await shot(ada, "2-thread-light");
      },
    );

    chat(
      "Bea sees it arrive in her Inbox without a reload, opens it and sees the same",
      async () => {
        const row = app(bea).locator("[data-thread-item]").first();
        await row.waitFor({ timeout: 30_000 });
        await row.click();
        await app(bea).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
        await showsTimes(bea, "The tool returned:", 1);
        await app(bea).getByText("hi", { exact: true }).first().waitFor();
        expect(new URL(bea.page.url()).pathname).toBe(
          new URL(threadAddress).pathname,
        );
      },
    );

    chat(
      "Bea reads Ada's shared thread: no composer, whose it is, and Ada's next message and its reply reach her live; by address she is refused in words",
      async () => {
        // Only its creator writes in a thread: Bea has no composer, and a line in its place says
        // whose it is. Share is Ada's alone.
        const bar = app(bea).locator("[data-people-read-only='true']");
        await bar.waitFor({ timeout: 30_000 });
        expect(await bar.innerText()).toContain(
          "Ada's thread. Only Ada can write in it.",
        );
        expect(await composer(bea).count()).toBe(0);
        expect(await app(ada).locator("[data-people-share]").count()).toBe(1);
        expect(await app(bea).locator("[data-people-share]").count()).toBe(0);
        expect(await app(ada).locator("[data-people-read-only]").count()).toBe(
          0,
        );
        await send(ada, "Hello from Ada");
        await inTimelineTimes(bea, "You said: Hello from Ada", 1);
        await idle(ada);
        await inTimelineTimes(bea, "Hello from Ada", 2);
        await shot(bea, "/tmp/bbx-sp-1-reader.png");
        // What she cannot find a way to do on the page, she is refused by address, in words.
        const threadId = new URL(threadAddress).pathname.split("/").at(-1)!;
        const refused = await asSomeone("bea@example.com", "threads.send", {
          threadId,
          text: "Hello from Bea",
          requestId: `r-bea-${engine}`,
        });
        expect([refused.status, refused.body.error.message]).toEqual([
          422,
          "Only Ada, who created this thread, can write in it.",
        ]);
        await quiet(ada);
        await inTimelineTimes(bea, "Hello from Bea", 0);
      },
    );

    chat(
      "a reload on the thread's address comes back to it, whole",
      async () => {
        await quiet(ada);
        const before = ada.requests.asked.length;
        await ada.page.reload();
        await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
        // Each drawn once, in the timeline (the page's other places, its title and its row, come and
        // go with what is laid out).
        await inTimelineTimes(ada, "You said: Hello from Ada", 1);
        await inTimelineTimes(ada, "The tool returned:", 1);
        await inTimelineTimes(ada, TOOL, 1);
        expect(ada.page.url()).toBe(threadAddress);
        await idle(ada);
        // The threads are listed by the Inbox's rows (and archived), by who sees which (and
        // archived), and once to know the backend answers: 5, where it was 7.
        await quiet(ada);
        const lists = ada.requests.asked
          .slice(before)
          .filter((one) =>
            new URL(one.url).pathname.endsWith("/app.bb.agents/threads.list"),
          );
        expect(lists.length).toBeLessThanOrEqual(5);
        if (shots && engine === "chromium") {
          await ada.page.emulateMedia({ colorScheme: "dark" });
          await ada.page.waitForTimeout(500);
          await shot(ada, "3-thread-dark");
          await ada.page.emulateMedia({ colorScheme: "light" });
          await ada.page.setViewportSize({ width: 390, height: 844 });
          await ada.page.waitForTimeout(800);
          await shot(ada, "4-phone-thread");
          // Agents' drawer, over the thread; the shell's row of entries stays at the foot.
          await app(ada)
            .getByRole("button", { name: "Toggle main sidebar" })
            .first()
            .click();
          await app(ada).getByRole("navigation", { name: "Threads" }).waitFor();
          await ada.page.mouse.move(200, 400);
          await shot(ada, "9-phone-drawer");
          await shot(ada, "/tmp/bbn-footer-2-phone-drawer.png");
          // Back to the wide screen, from the thread's address.
          await quiet(ada);
          await ada.page.setViewportSize({ width: 1440, height: 900 });
          await ada.page.goto(threadAddress);
          await app(ada)
            .getByText("Ran 1 command")
            .waitFor({ timeout: 30_000 });
          await idle(ada);
        }
      },
    );

    chat(
      "words typed just before a reload are in the composer after it",
      async () => {
        if (ada.page.url() !== threadAddress) {
          await beforeLeaving(ada);
          await ada.page.goto(threadAddress);
        }
        await composer(ada).waitFor({ timeout: 30_000 });
        await quiet(ada);
        // Typed, and the page left at once, in the draft's wait for the next keystroke: the page
        // going sends the words so that they still leave, and the reload has them (K25).
        await composer(ada).pressSequentially("Typed just before a reload");
        await ada.page.reload();
        await composer(ada).waitFor({ timeout: 30_000 });
        await expect
          .poll(() => composer(ada).innerText())
          .toBe("Typed just before a reload");
        // Taken out again at once, and kept so, for what follows: the thread coming in as this is
        // done draws the composer again, and the words selected to be taken out stay selected
        // (K25 c).
        await composer(ada).fill("");
        const keptTyped = async () =>
          (
            (await asAda("users.kept", {})).body.items as { value: string }[]
          ).filter((item) => item.value.includes("Typed just before a reload"))
            .length;
        await expect.poll(keptTyped).toBe(0);
      },
    );

    chat(
      "the thread's card names the computer it ran its command on: to Ada whose it is and what it can do there, to Bea nothing it does not know",
      async () => {
        // Ada's thread tracked nothing, and ran `echo hi` on the server's computer: hers.
        await details(ada);
        const card = app(ada).locator("[data-thread-detail='machine']").first();
        await card.waitFor({ timeout: 30_000 });
        await expect
          .poll(() => card.textContent(), { timeout: 30_000 })
          .toContain("Your computer");
        expect(await card.textContent()).toContain("server");
        expect(await card.textContent()).toContain(
          "Runs commands and changes files.",
        );
        expect(
          await app(ada).locator("[data-thread-detail='no-machine']").count(),
        ).toBe(0);
        await shot(ada, "/tmp/bbx-c-card-ada.png");
        // Where her computers are looked after is one press away: Machines' page, in the shell.
        const link = card.getByRole("button", {
          name: "Computers",
          exact: true,
        });
        await link.waitFor({ timeout: 30_000 });
        await shotLightAndDark(ada, "/tmp/bbx-mp-card");
        const address = ada.page.url();
        await quiet(ada);
        await link.click();
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/machines\/?$/);
        await app(ada)
          .locator("[data-machine-row='server'] [data-machine-status='on']")
          .waitFor({ timeout: 30_000 });
        await beforeLeaving(ada);
        await ada.page.goto(address);
        await card.waitFor({ timeout: 30_000 });
        await app(ada)
          .getByText("Ran 1 command")
          .first()
          .waitFor({ timeout: 30_000 });
        // Bea reads it: nothing tracked names a computer, and she may not ask which: no row,
        // and never "No machine yet".
        await app(bea).getByText(TRAILER).first().waitFor({ timeout: 30_000 });
        await quiet(bea);
        for (const name of ["machine", "no-machine"])
          expect(
            await app(bea).locator(`[data-thread-detail='${name}']`).count(),
          ).toBe(0);
        await shot(bea, "/tmp/bbx-c-card-bea.png");
      },
    );

    chat(
      "Ada's thread works in a repository on the server's computer: her terminal runs a command, her Files and Repository panels show it, and Bea, who reads it, has none of them",
      async () => {
        // A repository in the server's computer's home: a file committed, then changed, and one new.
        const repository = join(home, "proj");
        mkdirSync(repository, { recursive: true });
        const git = (...args: string[]) =>
          execFileSync(
            "git",
            [
              "-c",
              "user.name=Ada",
              "-c",
              "user.email=ada@example.com",
              ...args,
            ],
            {
              cwd: repository,
            },
          );
        git("init", "-q", "-b", "main");
        writeFileSync(join(repository, "a.txt"), "one\ntwo\nthree\n");
        git("add", "a.txt");
        git("commit", "-q", "-m", "first");
        writeFileSync(join(repository, "a.txt"), "one\nTWO\nthree\n");
        writeFileSync(
          join(repository, "notes.md"),
          "# Notes\n\nnotes-for-the-files-panel\n",
        );
        const listed = (await asAda("machines.list", {})).body as {
          machines: { name: string }[];
        };
        const computer = listed.machines[0]!;
        await sendUntilSent(
          ada,
          `/tool resources ${JSON.stringify({ action: "track", kind: "repository", title: "proj", machine: computer.name, path: repository })}`,
        );
        await idle(ada);
        await details(ada);
        const card = app(ada).locator("[data-thread-detail='machine']").first();
        await card.waitFor({ timeout: 30_000 });
        expect(await card.textContent()).toContain(computer.name);

        // What the terminal printed, read from what its reads were answered: it draws on a canvas.
        const reads: string[] = [];
        const reading = (response: Response) => {
          if (
            !response.url().endsWith("/machines.terminalRead") ||
            !response.ok()
          )
            return;
          void response
            .json()
            .then((body: { data?: string }) => {
              if (typeof body.data === "string")
                reads.push(Buffer.from(body.data, "base64").toString("utf8"));
            })
            .catch(() => undefined);
        };
        ada.page.on("response", reading);
        try {
          await turn(ada, "Toggle terminal drawer", true);
          const terminal = app(ada)
            .getByRole("textbox", { name: "Terminal input" })
            .first();
          await terminal.waitFor({ state: "attached", timeout: 30_000 });
          // The shell's prompt first: what is typed before it is up is typed at nothing.
          await expect
            .poll(() => reads.join(""), { timeout: 30_000 })
            .toMatch(/[$#%>] ?$/m);
          // Typed again if the first was typed before the terminal took keys; what it prints
          // as typed is `$((6*7))`, so `hi-42` is only its answer.
          for (let tries = 0; !/hi-42/.test(reads.join("")); tries++) {
            if (tries === 8)
              throw new Error(`The terminal printed: ${reads.join("")}`);
            await terminal.focus();
            await ada.page.keyboard.type("echo hi-$((6*7))\n");
            await expect
              .poll(() => /hi-42/.test(reads.join("")), { timeout: 5_000 })
              .toBe(true)
              .catch(() => undefined);
          }
          await shot(ada, "/tmp/bbx-c-terminal.png");
        } finally {
          ada.page.off("response", reading);
          // Closed, not hidden: a hidden terminal is still read, and the next tests wait on that.
          await app(ada)
            .getByRole("button", { name: /^Close Terminal/ })
            .first()
            .click();
          // It asks first ("This stops the running process"), and she agrees.
          await app(ada).getByRole("button", { name: "Confirm" }).click();
        }
        // Nothing of it is still being read.
        await quiet(ada);

        // The Files panel lists the repository, and opens a file.
        await turn(ada, "Toggle right panel", true);
        const surface = (name: RegExp) =>
          app(ada).getByRole("button", { name }).first();
        await surface(/^Files/).click();
        await app(ada)
          .getByRole("treeitem", { name: /notes\.md/ })
          .first()
          .click();
        await app(ada)
          .getByText("notes-for-the-files-panel")
          .first()
          .waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbx-c-files.png");
        // The Repository panel: what changed against the base, opened from the card's Changes
        // (shown while the right panel is closed), as a person does.
        await turn(ada, "Toggle right panel", false);
        await details(ada);
        await app(ada)
          .locator("[data-thread-detail='changes']")
          .first()
          .waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbx-c2-card-repo.png");
        await app(ada)
          .locator("[data-thread-detail='changes']")
          .first()
          .click();
        await app(ada).getByText("a.txt").first().waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbx-c-diff-list.png");
        await app(ada)
          .getByRole("button", { name: /a\.txt/ })
          .first()
          .click();
        await app(ada).getByText("TWO").first().waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbx-c-diff.png");

        // Bea sees which computer it works on, and has none of it: no panel, and her page never
        // asks for the repository's state, which is Ada's alone.
        expect(
          bea.requests.asked.filter((one) => one.url.endsWith("/git.status")),
        ).toEqual([]);
        await details(bea);
        const beaCard = app(bea)
          .locator("[data-thread-detail='machine']")
          .first();
        await beaCard.waitFor({ timeout: 30_000 });
        expect(await beaCard.textContent()).toContain(computer.name);
        expect(await beaCard.textContent()).not.toContain("Your computer");
        for (const name of ["Toggle terminal drawer", "Toggle right panel"])
          expect(await app(bea).getByRole("button", { name }).count()).toBe(0);
        await shot(bea, "/tmp/bbx-c-bea-repository.png");
        // The card's Changes opened the right panel: she puts it away.
        await turn(ada, "Toggle right panel", false);
      },
    );

    chat(
      "what is drawn is served here: the thread's menu, a row's menu, the composer",
      async () => {
        // Every action of a thread's menu is served here now: what the menu offers is all of it.
        // "New thread on main": the thread works in a repository on main (the test before).
        const OFFERED = [
          "New thread on main",
          "Pin thread",
          "Settle thread",
          "Snooze",
          "Rename thread",
          "Regenerate title",
          "Mark unread",
          "Auto-settle behaviour",
          "Copy",
          "Archive thread",
          "Delete",
        ];
        // The menu the web app draws for itself (contextMenuFallback.ts): one button an item.
        const items = app(ada).locator(".menu-surface[data-level] button");
        const offered = async () => {
          await items.first().waitFor();
          return (await items.allInnerTexts()).map((label) => label.trim());
        };
        await app(ada)
          .getByRole("button", { name: /^Thread actions for / })
          .click();
        const fromHeader = await offered();
        await ada.page.keyboard.press("Escape");
        await expect.poll(() => items.count()).toBe(0);
        await app(ada)
          .locator("[data-thread-item]")
          .first()
          .click({ button: "right" });
        const fromRow = await offered();
        await ada.page.keyboard.press("Escape");
        await expect.poll(() => items.count()).toBe(0);
        for (const menu of [fromHeader, fromRow]) expect(menu).toEqual(OFFERED);
        // Files are attached here: uploads are served, and their place answers the page.
        expect(
          await app(ada)
            .getByRole("button", { name: /^Attach/ })
            .count(),
        ).toBe(1);
      },
    );

    chat(
      "Tab from the shell's rail goes into Agents at its start, and stays where it lands",
      async () => {
        const page = ada.page;
        await rail(page, "Agents").focus();
        for (let presses = 0; presses < 10; presses++) {
          if (
            await page.evaluate(
              () => document.activeElement?.tagName === "IFRAME",
            )
          )
            break;
          await page.keyboard.press("Tab");
        }
        /** What has focus in the frame, once the frames that could move it have been drawn. */
        const focused = () =>
          appFrame(ada).evaluate(async () => {
            for (let frames = 0; frames < 4; frames++)
              await new Promise((drawn) => requestAnimationFrame(drawn));
            const one = document.activeElement;
            return (
              one?.getAttribute("aria-label") ??
              (one?.textContent?.trim() || one?.tagName) ??
              ""
            );
          });
        // The sidebar's New thread comes first, as BB's; the composer once took focus from it.
        expect(await focused()).toBe("New thread");
        await page.keyboard.press("Tab");
        expect(await focused()).toBe("Back");
        await page.keyboard.press("Shift+Tab");
        expect(await focused()).toBe("New thread");
      },
    );

    chat(
      "the backend goes away in the middle of a reply: both say so, then the reply is finished once",
      async () => {
        // Held after its first words while the stall file is there: it is being written when the
        // backend stops, whatever the machine's pace.
        stall.on();
        const text = `Please repeat this, slowly.\n/stall\n${"Every word of it comes back. ".repeat(40)}The end.`;
        await send(ada, text);
        await busy(ada);
        // Bea reads it, with no Stop: the reply's first words are what she sees of it.
        await app(bea)
          .getByText("You said: Please repeat this, slowly.")
          .first()
          .waitFor({
            timeout: 30_000,
          });
        const pid = backendPid(platform);
        // Killed: the platform tells both frames it stopped, and starts it again in half a
        // second. The new one is held (stopped where it stands) before it answers the platform's
        // health check, so the platform does not route to it, and the pages are told nothing more:
        // away long enough to be seen away. The page's own grace before it says so is two seconds
        // (`ENVIRONMENT_RECONNECT_WARNING_GRACE_MS`).
        const said = platform.output().length;
        process.kill(pid, "SIGKILL");
        const killedAt = Date.now();
        let next = 0;
        try {
          // Its supervisor is gone too once the platform says so: only then is the next process
          // the new backend's.
          await expect
            .poll(
              () => platform.output().slice(said).includes("starting it again"),
              {
                timeout: 10_000,
                interval: 10,
              },
            )
            .toBe(true);
          await expect
            .poll(
              () => {
                try {
                  next = backendPid(platform);
                } catch {
                  next = 0;
                }
                return next !== 0 && next !== pid;
              },
              { timeout: 10_000, interval: 10 },
            )
            .toBe(true);
          process.kill(next, "SIGSTOP");
          console.log(
            `[join] ${engine}: held ${next} ${Date.now() - killedAt} ms after the kill; the platform said: ${platform
              .output()
              .slice(said)
              .split("\n")
              .filter((line) => line.includes("[agents]"))
              .join(" | ")}`,
          );
          for (const one of [ada, bea])
            await app(one)
              .getByText("Agents is reconnecting")
              .waitFor({ timeout: 10_000 });
          console.log(
            `[join] ${engine}: said away ${Date.now() - killedAt} ms after the kill`,
          );
          // The platform is there: the shell's own words over the frame ("Opening", "Cannot reach
          // the workspace") are not shown with the app's.
          for (const one of [ada, bea])
            expect(await one.page.locator(".frame-state").count()).toBe(0);
          await shot(ada, "/tmp/bbx-r3-1-away.png");
        } finally {
          stall.off();
          if (next !== 0 && next !== pid) process.kill(next, "SIGCONT");
        }
        // Let go: it answers its health check, the platform says it runs again, and both pages
        // clear at once (not at the end of a wait of their own).
        const backAt = Date.now();
        for (const one of [ada, bea])
          await app(one)
            .getByText("Agents is reconnecting")
            .waitFor({ state: "detached", timeout: 30_000 });
        console.log(
          `[join] ${engine}: cleared ${Date.now() - backAt} ms after it was let go`,
        );
        // The reply, finished, once on each page, and once in what the backend has.
        await showsTimes(ada, `The end.\n\n${TRAILER}`, 1, 60_000);
        await showsTimes(bea, `The end.\n\n${TRAILER}`, 1, 30_000);
        await shot(ada, "/tmp/bbx-r3-2-back.png");
        await idle(ada);
        const read = await asAda("threads.state", {
          threadId: new URL(threadAddress).pathname.split("/").at(-1),
        });
        expect(read.status).toBe(200);
        const replies = (
          read.body.messages as { role: string; parts: unknown[] }[]
        ).filter(
          (message) =>
            message.role === "assistant" &&
            JSON.stringify(message.parts).includes("The end."),
        );
        expect(replies).toHaveLength(1);
        // The reply cut short is the one finished, not a second: one in what the backend has, and
        // one on each page.
        expect(countSaid(read.body)).toBe(1);
        for (const one of [ada, bea]) {
          expect(
            await shown(one, "You said: Please repeat this, slowly."),
          ).toBe(1);
          expect(await shown(one, "Run interrupted")).toBe(0);
        }
      },
    );

    chat(
      "a thread from the new-thread button asks before a command, and is answered",
      async () => {
        const rules = await asAda("approvals.setRules", {
          scope: "workspace",
          rules: { "tool:bash": "ask" },
        });
        expect(rules.status).toBe(200);
        await app(ada).getByTestId("sidebar-new-thread").click();
        await app(ada).getByText("What should we work on?").waitFor();
        await send(ada, '/tool bash {"command":"echo asked"}');
        await app(ada)
          .getByRole("button", { name: "Allow once" })
          .waitFor({ timeout: 30_000 });
        await shot(ada, "5-approval");
        await app(ada).getByRole("button", { name: "Allow once" }).click();
        await app(ada)
          .getByRole("button", { name: "Allow once" })
          .waitFor({ state: "detached" });
        await idle(ada);
      },
    );

    chat(
      "a second message while the first is answered is queued, and taken once; stop stops",
      async () => {
        stall.on();
        // The first message's answer is held: its run is shown, with Stop, before the page has it.
        // A message pressed then is sent once the answer is in, not dropped.
        const answer = await holdNextSendAnswer(ada);
        await send(ada, "Say it back.\n/stall");
        await busy(ada);
        await send(ada, "And one more thing", "ControlOrMeta+Enter");
        await answer.release();
        // Waiting while the first is answered.
        await app(ada)
          .getByLabel("1 queued message")
          .waitFor({ timeout: 30_000 });
        // What may be done to it is served here: changed, sent now, taken out.
        for (const name of [
          "Edit queued message",
          "Steer",
          "Remove queued message",
        ])
          expect(await app(ada).getByRole("button", { name }).count()).toBe(1);
        await app(ada)
          .getByRole("button", { name: "Edit queued message" })
          .hover();
        await shot(ada, "/tmp/bbx-s2-4-queue.png");
        stall.off();
        await showsTimes(ada, "You said: And one more thing", 1, 60_000);
        await idle(ada, 60_000);
        await showsTimes(ada, "You said: Say it back.", 1);
        // Stopped while it is held.
        stall.on();
        await send(ada, "Say it again.\n/stall");
        await busy(ada);
        // The run is interrupted: the composer offers to resume it. (Its "Run interrupted" line is
        // at the foot of the timeline, which WebKit may leave scrolled above it.)
        await pressUntil(
          app(ada).getByRole("button", { name: "Stop generation" }),
          app(ada).getByRole("button", { name: "Resume thread" }),
        );
        stall.off();
        await idle(ada);
      },
    );

    chat(
      "a reply being written: Thinking goes with it, and no row is drawn over another as it grows",
      async () => {
        await send(
          ada,
          `Say it slowly. ${"Word after word comes back. ".repeat(600)}`,
        );
        await busy(ada);
        // Its first words are there: the run's "Thinking" is drawn in the reply's own row.
        await app(ada)
          .getByText("You said: Say it slowly.")
          .first()
          .waitFor({ timeout: 30_000 });
        await app(ada).locator("[data-thinking-under-reply]").waitFor();
        // It grows by a second of text at a time; four growths are watched, frame by frame.
        expect(await rowsOver(ada, 4_000)).toBe("none");
        await pressUntil(
          app(ada).getByRole("button", { name: "Stop generation" }),
          app(ada).getByRole("button", { name: "Resume thread" }),
        );
        await idle(ada);
      },
    );

    people(
      "Bea's own thread is hers alone to write in: Ada, the owner here, reads it as it runs and has no Stop",
      async () => {
        await app(bea).getByTestId("sidebar-new-thread").click();
        await app(bea).getByText("What should we work on?").waitFor();
        // She has no computer to work on: where a new thread works says so, and offers Machines.
        const where = app(bea).locator("[data-where-hint]").first();
        await expect
          .poll(() => where.innerText(), { timeout: 30_000 })
          .toContain("No computer");
        await where.click();
        const connect = app(bea).locator("[data-where-connect]");
        await connect.waitFor({ timeout: 30_000 });
        expect(await connect.innerText()).toContain("Connect a computer");
        expect(await app(bea).locator("[data-where-none]").count()).toBe(0);
        await bea.page.keyboard.press("Escape");
        await connect.waitFor({ state: "hidden", timeout: 30_000 });
        stall.on();
        await send(
          bea,
          `Bea asks.\n/stall\n${"Word after word comes back. ".repeat(40)}`,
        );
        await expect
          .poll(() => new URL(bea.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        await busy(bea);
        await beforeLeaving(ada);
        await ada.page.goto(bea.page.url());
        const bar = app(ada).locator("[data-people-read-only='true']");
        await bar.waitFor({ timeout: 30_000 });
        expect(await bar.innerText()).toContain(
          "Bea's thread. Only Bea can write in it.",
        );
        await app(ada)
          .getByText("You said: Bea asks.")
          .first()
          .waitFor({ timeout: 30_000 });
        expect(
          await app(ada)
            .getByRole("button", { name: "Stop generation" })
            .count(),
        ).toBe(0);
        expect(await composer(ada).count()).toBe(0);
        // Bea stops it herself.
        await pressUntil(
          app(bea).getByRole("button", { name: "Stop generation" }),
          app(bea).getByRole("button", { name: "Resume thread" }),
        );
        stall.off();
        await idle(bea);
        // She has no computer yet: her card says so, and offers where to connect one (Machines).
        await details(bea);
        const none = app(bea)
          .locator("[data-thread-detail='no-machine']")
          .first();
        await none.waitFor({ timeout: 30_000 });
        expect(
          await none
            .getByRole("button", { name: "Connect a computer" })
            .count(),
        ).toBe(1);
      },
    );

    people(
      "Ada's private thread is hers alone: never on Bea's page, and its address tells Bea it is not here",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await app(ada)
          .getByRole("button", { name: "Who sees this thread" })
          .click();
        await app(ada).getByRole("menuitemradio", { name: "Private" }).click();
        await ada.page.keyboard.press("Escape");
        await send(ada, "A private plan. The secret words are amber lantern.");
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        const secret = ada.page.url();
        await idle(ada);
        // Its creator's choice, two-way, in the words a person reads: no list of people, nobody
        // to invite.
        await app(ada).getByRole("button", { name: "Share" }).click();
        const panel = app(ada).locator("[data-people-share-panel]");
        await panel.waitFor();
        expect(await panel.innerText()).toContain(
          "Private\nOnly you can see this thread.",
        );
        expect(await panel.innerText()).toContain(
          "Shared\nEveryone here can read this thread. Only you can write in it.",
        );
        expect(
          await app(ada)
            .locator("[data-people-add], [data-people-collaborator]")
            .count(),
        ).toBe(0);
        await shot(ada, "/tmp/bbx-sp-2-share.png");
        await ada.page.keyboard.press("Escape");
        // Never on Bea's page; its address says it is not here.
        await beforeLeaving(bea);
        await bea.page.goto(secret);
        await app(bea)
          .locator("[data-people-no-access]")
          .waitFor({ timeout: 30_000 });
        await shot(bea, "10-no-access");
        for (const word of ["amber", "lantern", "A private plan"])
          await showsTimes(bea, word, 0);
        // Nor after she goes to her Inbox and back to its address.
        await beforeLeaving(bea);
        await bea.page.goto(`${platform.url}/a/agents/`);
        await app(bea)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        for (const word of ["amber", "lantern", "A private plan"])
          expect(await shown(bea, word)).toBe(0);
        await quiet(bea);
        // Private was Ada's choice for that thread alone: her next thread starts shared, also
        // after a reload.
        for (const fresh of [false, true]) {
          await quiet(ada);
          if (fresh) await ada.page.reload();
          else await ada.page.goto(`${platform.url}/a/agents/`);
          const who = app(ada).getByRole("button", {
            name: "Who sees this thread",
          });
          await who.waitFor({ timeout: 30_000 });
          expect(await who.getAttribute("data-people-private")).toBeNull();
        }
      },
    );

    people(
      "Ada renames her thread, pins it, makes it private and shared again, archives, restores and deletes it; Bea's page follows each",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await send(ada, "A thread to keep tidy.");
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        const threadId = new URL(ada.page.url()).pathname.split("/").at(-1)!;
        await idle(ada);
        const row = (one: Someone) =>
          app(one).locator(`[data-thread-item$="${threadId}"]`);
        await beforeLeaving(bea);
        await bea.page.goto(`${platform.url}/a/agents/`);
        await app(bea)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await row(bea).waitFor({ timeout: 30_000 });

        // Renamed from the thread's own menu. An empty title is refused, in the backend's words.
        const emptyTitle = await asAda("threads.update", {
          threadId,
          title: " ",
        });
        expect([emptyTitle.status, emptyTitle.body.error.name]).toEqual([
          422,
          "Invalid",
        ]);
        const rename = async (title: string) => {
          await app(ada)
            .getByRole("button", { name: /^Thread actions for / })
            .click();
          await menuItem(ada, "Rename thread").waitFor();
          if (title === "") await shot(ada, "/tmp/bbx-s2-2-thread-menu.png");
          await menuItem(ada, "Rename thread").click();
          await app(ada).getByLabel("Thread title").fill(title);
          await app(ada).getByLabel("Thread title").press("Enter");
        };
        await rename("");
        await app(ada)
          .getByText(emptyTitle.body.error.message, { exact: true })
          .first()
          .waitFor();
        await rename("Harbour plans");
        await app(ada)
          .getByRole("button", { name: "Thread actions for Harbour plans" })
          .waitFor();
        await row(bea)
          .filter({ hasText: "Harbour plans" })
          .waitFor({ timeout: 30_000 });

        // Pinned from its row's menu: a pin is Ada's own, not Bea's.
        await row(ada).click({ button: "right" });
        await menuItem(ada, "Pin thread").waitFor();
        await shot(ada, "/tmp/bbx-s2-1-row-menu.png");
        await menuItem(ada, "Pin thread").click();
        await row(ada)
          .getByRole("button", { name: "Unpin thread" })
          .waitFor({ timeout: 30_000 });
        expect(
          await row(bea).getByRole("img", { name: "Pinned" }).count(),
        ).toBe(0);
        expect(
          await row(bea).getByRole("button", { name: "Unpin thread" }).count(),
        ).toBe(0);

        // Made private from Share: Bea loses it. Shared again: she has it back.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/${threadId}`);
        const visibility = async (which: "private" | "shared") => {
          await app(ada).getByRole("button", { name: "Share" }).click();
          await app(ada).locator(`[data-people-visibility='${which}']`).click();
          await expect
            .poll(
              () =>
                app(ada)
                  .locator(`[data-people-visibility='${which}']`)
                  .getAttribute("aria-pressed"),
              // The change, then the thread read again.
              { timeout: 10_000 },
            )
            .toBe("true");
          await ada.page.keyboard.press("Escape");
        };
        await visibility("private");
        await row(bea).waitFor({ state: "detached", timeout: 30_000 });
        await showsTimes(bea, "Harbour plans", 0);
        await visibility("shared");
        await row(bea)
          .filter({ hasText: "Harbour plans" })
          .waitFor({ timeout: 30_000 });

        // Bea's row menu has her own marks and nothing that changes Ada's thread; by address she
        // is refused, in the backend's words, and it stays.
        await row(bea).click({ button: "right" });
        await menuItem(bea, "Pin thread").waitFor();
        for (const name of [
          "Rename thread",
          "Archive thread",
          "Delete",
          "Regenerate title",
        ])
          expect(await menuItem(bea, name).count()).toBe(0);
        await bea.page.keyboard.press("Escape");
        const notHers = await asSomeone("bea@example.com", "threads.delete", {
          threadId,
        });
        expect([notHers.status, notHers.body.error.name]).toEqual([
          422,
          "Denied",
        ]);
        const notHersToName = await asSomeone(
          "bea@example.com",
          "threads.update",
          {
            threadId,
            title: "Bea's harbour",
          },
        );
        expect([
          notHersToName.status,
          notHersToName.body.error.message,
        ]).toEqual([
          422,
          "Only Ada, who created this thread, can write in it.",
        ]);
        await row(bea).waitFor();

        // Archived: gone from both lists.
        await row(ada).click({ button: "right" });
        await menuItem(ada, "Archive thread").click();
        await row(ada).waitFor({ state: "detached", timeout: 30_000 });
        await row(bea).waitFor({ state: "detached", timeout: 30_000 });
        // Restored from Settings, Archived: back in both.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/archived`);
        const unarchive = app(ada).getByRole("button", { name: "Unarchive" });
        await unarchive.waitFor({ timeout: 30_000 });
        await app(ada).getByText("Harbour plans").first().waitFor();
        await shot(ada, "/tmp/bbx-s2-3-archived.png");
        await unarchive.click();
        await app(ada)
          .getByText("No archived threads")
          .first()
          .waitFor({ timeout: 30_000 });
        await row(bea)
          .filter({ hasText: "Harbour plans" })
          .waitFor({ timeout: 30_000 });
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await row(ada)
          .filter({ hasText: "Harbour plans" })
          .waitFor({ timeout: 30_000 });

        // Deleted by Ada: gone for both.
        await row(ada).click({ button: "right" });
        await menuItem(ada, "Delete").click();
        await app(ada).getByRole("button", { name: "Confirm" }).click();
        await row(ada).waitFor({ state: "detached", timeout: 30_000 });
        await row(bea).waitFor({ state: "detached", timeout: 30_000 });
        await quiet(ada);
        await quiet(bea);
      },
    );

    extended(
      "a draft and a setting are kept by the backend: there after a reload, and in Ada's other tab",
      async () => {
        // A second tab of Ada's, with the first.
        const page = await ada.context.newPage();
        page.on("pageerror", (error) =>
          ada.errors.push(`uncaught: ${error.message} (other tab)`),
        );
        page.on("console", (message: ConsoleMessage) => {
          if (message.type() === "error")
            ada.errors.push(
              `console: ${message.text()} (${message.location().url}) (other tab)`,
            );
        });
        const other: Someone = { ...ada, page, requests: watchRequests(page) };

        // A setting of General's: changed in one tab, the other follows; after a reload, it holds.
        const archiving = (one: Someone) =>
          app(one).getByRole("switch", { name: "Confirm thread archiving" });
        for (const one of [ada, other]) {
          await beforeLeaving(one);
          await one.page.goto(`${platform.url}/a/agents/settings/general`);
          await archiving(one).waitFor({ timeout: 30_000 });
          expect(await archiving(one).isChecked()).toBe(false);
        }
        await archiving(ada).click();
        await expect.poll(() => archiving(ada).isChecked()).toBe(true);
        await expect
          .poll(() => archiving(other).isChecked(), { timeout: 30_000 })
          .toBe(true);
        await beforeLeaving(ada);
        await ada.page.reload();
        await archiving(ada).waitFor({ timeout: 30_000 });
        expect(await archiving(ada).isChecked()).toBe(true);
        // And Appearance's: a theme (light or dark is bb box's, chosen in its Settings), in
        // both, and after a reload.
        const dark = (one: Someone) =>
          app(one).getByRole("button", { name: /^Use Grove theme/ });
        for (const one of [ada, other]) {
          await beforeLeaving(one);
          await one.page.goto(`${platform.url}/a/agents/settings/appearance`);
          await dark(one).waitFor({ timeout: 30_000 });
        }
        await dark(ada).click();
        await expect
          .poll(() => dark(other).getAttribute("aria-pressed"), {
            timeout: 30_000,
          })
          .toBe("true");
        await beforeLeaving(ada);
        await ada.page.reload();
        await dark(ada).waitFor({ timeout: 30_000 });
        expect(await dark(ada).getAttribute("aria-pressed")).toBe("true");
        // Back as they were, from the other tab.
        await app(other)
          .getByRole("button", { name: /^Use Agents theme/ })
          .click();
        await expect
          .poll(() => dark(ada).getAttribute("aria-pressed"), {
            timeout: 30_000,
          })
          .toBe("false");
        await beforeLeaving(other);
        await other.page.goto(`${platform.url}/a/agents/settings/general`);
        await archiving(other).click();
        await expect.poll(() => archiving(other).isChecked()).toBe(false);

        // A draft in her thread, not sent: kept by the backend under a key of its own.
        await beforeLeaving(ada);
        await ada.page.goto(threadAddress);
        await composer(ada).waitFor({ timeout: 30_000 });
        await composer(ada).fill("A draft to come back to");
        const keptDraft = async () =>
          (
            (await asAda("users.kept", {})).body.items as {
              key: string;
              value: string;
            }[]
          ).filter(
            (item) =>
              item.key.startsWith("agents:composer-draft:v1:") &&
              item.value.includes("A draft to come back to"),
          ).length;
        await expect.poll(keptDraft, { timeout: 30_000 }).toBe(1);
        await beforeLeaving(ada);
        await ada.page.reload();
        await composer(ada).waitFor({ timeout: 30_000 });
        await expect
          .poll(() => composer(ada).innerText(), { timeout: 30_000 })
          .toBe("A draft to come back to");
        await shot(ada, "/tmp/bbx-s2-5-draft-after-reload.png");
        // In her other tab too.
        await beforeLeaving(other);
        await other.page.goto(threadAddress);
        await composer(other).waitFor({ timeout: 30_000 });
        await expect
          .poll(() => composer(other).innerText(), { timeout: 30_000 })
          .toBe("A draft to come back to");
        // Taken out of the composer, it is taken out of what is kept.
        await composer(ada).fill("");
        await expect.poll(keptDraft, { timeout: 30_000 }).toBe(0);
        await quiet(other);
        await page.close();
        await quiet(ada);
      },
    );

    /** Whether a file is still on its way: its chip shows how far it got ("37%"). */
    const uploading = (one: Someone) =>
      appFrame(one).evaluate(() =>
        [...document.querySelectorAll("span")].some(
          (element) =>
            element.childElementCount === 0 &&
            /^\d{1,3}%$/.test(element.textContent?.trim() ?? ""),
        ),
      );
    /** A file saved by `press`: its name and its bytes, as the browser downloaded them. */
    const saving = async (one: Someone, press: () => Promise<void>) => {
      const downloaded = one.page.waitForEvent("download", { timeout: 30_000 });
      try {
        await press();
      } catch (error) {
        // The press failed, so no download comes: the wait for it would end later as an error
        // of its own, unhandled, and one failure would be reported as two.
        downloaded.catch(() => undefined);
        throw error;
      }
      const download = await downloaded;
      const path = await download.path();
      return { name: download.suggestedFilename(), bytes: readFileSync(path) };
    };

    files(
      "Ada attaches a picture and a small file and sends them: both see the picture; Ada saves the file before it is sent; Bea saves it, reads its preview, saves the picture and copies it",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await composer(ada).fill("Here are the picture and the notes.");
        const posted = ada.requests.posts("/open/agents/uploads/");
        await attach(ada, [
          { name: "dot.png", mimeType: "image/png", buffer: PIXEL },
          {
            name: "notes.txt",
            mimeType: "text/plain",
            buffer: Buffer.from("Things to do\n"),
          },
        ]);
        // Posted to the places the backend gave, as Agents posts them (XHR, with their type), and
        // arrived: nothing is on its way any more.
        await app(ada)
          .getByText("notes.txt")
          .first()
          .waitFor({ timeout: 30_000 });
        await expect
          .poll(() => uploading(ada), { timeout: 30_000 })
          .toBe(false);
        expect(ada.requests.posts("/open/agents/uploads/") - posted).toBe(2);
        await shot(ada, "/tmp/bbx-s3-1-attach.png");
        // Not sent yet, the file is saved from its preview by its upload's link to save.
        await app(ada)
          .locator("[data-slot='context-chip']")
          .filter({ hasText: "notes.txt" })
          .click();
        const unsent = await saving(ada, () =>
          app(ada).getByRole("button", { name: "Save file" }).click(),
        );
        // Its bytes, under the name it went up with (signed into its place, said by its link).
        expect([unsent.name, unsent.bytes.toString()]).toEqual([
          "notes.txt",
          "Things to do\n",
        ]);
        await ada.page.keyboard.press("Escape");
        await composer(ada).press("Enter");
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        pictureAddress = ada.page.url();
        await idle(ada);
        await beforeLeaving(bea);
        await bea.page.goto(pictureAddress);
        for (const one of [ada, bea]) {
          await expect
            .poll(() => pictureShown(one), { timeout: 30_000 })
            .toBe(true);
        }
        await shot(bea, "/tmp/bbx-s3-2-picture-sent.png");
        // Bea saves the file from the message: its link answers it as a download.
        const fromMessage = await saving(bea, () =>
          app(bea).getByRole("button", { name: "Download notes.txt" }).click(),
        );
        expect([fromMessage.name, fromMessage.bytes.toString()]).toEqual([
          "notes.txt",
          "Things to do\n",
        ]);
        // Its preview reads the file by its link and draws its text; saved from there, by its bytes.
        await app(bea)
          .getByRole("button", { name: "Preview notes.txt" })
          .click();
        await app(bea)
          .getByText("Things to do")
          .first()
          .waitFor({ timeout: 30_000 });
        await shot(bea, "/tmp/bbx-r3-4-text-preview.png");
        const fromPreview = await saving(bea, () =>
          app(bea).getByRole("button", { name: "Save file" }).click(),
        );
        expect([fromPreview.name, fromPreview.bytes.toString()]).toEqual([
          "notes.txt",
          "Things to do\n",
        ]);
        await bea.page.keyboard.press("Escape");
        // The picture, opened larger and copied from its menu: read by its link and put on the
        // clipboard. A person's Chromium lets a page it shows write there after a click; a test's
        // asks for the grant (Firefox and WebKit give it for the click).
        if (engine === "chromium")
          await bea.context.grantPermissions(
            ["clipboard-read", "clipboard-write"],
            {
              origin: platform.url,
            },
          );
        await app(bea)
          .locator("button[aria-label^='Preview '] img")
          .first()
          .click();
        const larger = app(bea)
          .locator("[aria-label='Expanded image preview'] img")
          .first();
        await larger.waitFor({ timeout: 30_000 });
        // Saved from its menu by its link to save: the picture's own bytes.
        await larger.click({ button: "right" });
        const picture = await saving(bea, () =>
          menuItem(bea, "Save image").click(),
        );
        expect(picture.bytes.equals(PIXEL)).toBe(true);
        // A message's picture is named for what it is, by the backend.
        expect(picture.name).toBe("picture.png");
        await larger.click({ button: "right" });
        await menuItem(bea, "Copy image").click();
        const told = app(bea)
          .getByText(/^(Image copied|Could not .*)$/)
          .first();
        await told.waitFor({ timeout: 30_000 });
        const words = `${await told.textContent()}: ${await app(bea)
          .locator("[data-slot=toast-description]")
          .allTextContents()}`;
        console.log(`[join] ${engine}: copy image: ${words}`);
        expect(words).toMatch(/^Image copied/);
        if (engine === "chromium") {
          // What the clipboard holds: a picture.
          const types = await bea.page.evaluate(async () =>
            (await navigator.clipboard.read()).flatMap((item) => [
              ...item.types,
            ]),
          );
          expect(types).toContain("image/png");
        }
        await bea.page.keyboard.press("Escape");
        for (const tab of bea.context.pages())
          if (tab !== bea.page) await tab.close();
        await app(bea).locator("[data-people-read-only]").waitFor();
      },
    );

    files(
      "a 5 MB file shows its upload moving, is sent, and Bea saves it whole",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(pictureAddress);
        await composer(ada).waitFor({ timeout: 30_000 });
        await watchProgress(ada);
        const five = Buffer.alloc(5 * 1024 * 1024, "five megabytes ");
        await composer(ada).fill("A large file.");
        // On this machine the bytes arrive at once. In Chromium they are sent at 2 MB a second
        // (its DevTools protocol, on the app's frame), so the upload is seen as it goes.
        const slowed =
          engine === "chromium"
            ? await ada.context.newCDPSession(
                ada.page.frame({ url: /\/a\/agents\// }) ?? ada.page,
              )
            : undefined;
        await slowed?.send("Network.enable");
        await slowed?.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: 2 * 1024 * 1024,
        });
        await attach(ada, [
          { name: "large.log", mimeType: "text/plain", buffer: five },
        ]);
        // Its chip is drawn in the app's neutral colours, not blue.
        const chip = app(ada)
          .locator("[data-slot='context-chip']")
          .filter({ hasText: "large.log" });
        await chip.first().waitFor({ timeout: 30_000 });
        expect(await bluesOf(chip.first())).toEqual([]);
        // Part of the way (where it is slowed): the moment of the shot.
        const partWay = async () =>
          (await progressSeen(ada)).some(
            (step) => step !== "0%" && step !== "100%",
          );
        if (slowed !== undefined) {
          await expect
            .poll(partWay, { timeout: 30_000, interval: 50 })
            .toBe(true);
          await shot(ada, "/tmp/bbx-r3-3-upload-progress.png");
        }
        await expect
          .poll(() => uploading(ada), { timeout: 60_000 })
          .toBe(false);
        await slowed?.detach();
        // Moving: at least one step between none and all of it was drawn.
        const seen = await progressSeen(ada);
        console.log(`[join] ${engine}: progress drawn ${seen.join(" ")}`);
        if (slowed !== undefined) {
          expect(
            seen.filter((step) => step !== "0%" && step !== "100%").length,
          ).toBeGreaterThan(2);
        }
        await composer(ada).press("Enter");
        await idle(ada);
        // Sent, Ada's emptied draft is written at once (a keystroke's change waits for the next).
        // Her page, left as soon as nothing is on its way, comes back with the composer empty: not
        // the sent words, and the file as one to attach again, which held a later send (K22, K24).
        await beforeLeaving(ada);
        await ada.page.reload();
        await app(ada)
          .getByText("A large file.")
          .first()
          .waitFor({ timeout: 30_000 });
        expect((await composer(ada).innerText()).trim()).toBe("");
        expect(
          await app(ada).locator("[data-slot='context-chip']").count(),
        ).toBe(0);
        // What the backend keeps of her drafts holds no file: read once, nothing waited for.
        expect(await keptDraftFiles()).toEqual([]);
        await beforeLeaving(bea);
        await bea.page.goto(pictureAddress);
        await app(bea)
          .getByRole("button", { name: "Download large.log" })
          .waitFor({ timeout: 30_000 });
        const saved = await saving(bea, () =>
          app(bea).getByRole("button", { name: "Download large.log" }).click(),
        );
        expect(saved.name).toBe("large.log");
        expect(saved.bytes.equals(five)).toBe(true);
        await app(bea).locator("[data-people-read-only]").waitFor();
      },
    );

    files(
      "a file over 25 MB is refused before anything is posted, and one the backend refuses in its words",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(pictureAddress);
        await composer(ada).waitFor({ timeout: 30_000 });
        const posted = () => ada.requests.posts("/open/agents/uploads/");
        const before = posted();
        // Over a message's most: the page knows the limit and says so, asking nothing.
        await attach(ada, [
          {
            name: "huge.bin",
            mimeType: "application/octet-stream",
            buffer: Buffer.alloc(25 * 1024 * 1024 + 1),
          },
        ]);
        await app(ada)
          .getByText("'huge.bin' exceeds the 25 MB attachment limit.")
          .first()
          .waitFor({
            timeout: 30_000,
          });
        await shot(ada, "/tmp/bbx-s3-3-too-large.png");
        // A type the backend does not take (as a browser may say one): refused at its place, in the
        // backend's words, before anything is posted.
        const refused = await asAda("uploads.place", {
          size: 4,
          contentType: "not a type",
        });
        expect([refused.status, refused.body.error.name]).toEqual([
          422,
          "Invalid",
        ]);
        await attach(ada, [
          {
            name: "odd.dat",
            mimeType: "not a type",
            buffer: Buffer.from("odd\n"),
          },
        ]);
        await app(ada)
          .getByText(refused.body.error.message, { exact: true })
          .first()
          .waitFor({
            timeout: 30_000,
          });
        await app(ada).getByText("Could not attach odd.dat").first().waitFor();
        // The words can be read: their color against the toast's, as WCAG reckons contrast.
        expect(
          await contrastOf(ada, refused.body.error.message),
        ).toBeGreaterThanOrEqual(4.5);
        expect(posted()).toBe(before);
        await composer(ada).fill("");
        await showsTimes(ada, "upload failed", 0);
      },
    );

    files(
      "an agent's visual in the timeline and a panel beside the thread: both see them; Ada's close closes it for Bea, who has none",
      async () => {
        await beforeLeaving(ada);
        // A freshly opened thread draws its composer before its messages arrive. Hold the
        // read until the first Enter is taken; pressing again would hide a lost send.
        const state = "**/app.bb.agents/threads.state";
        const reads: Promise<void>[] = [];
        let release = () => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        await ada.page.route(state, (route) => {
          const read = released.then(() => route.continue());
          reads.push(read);
          return read;
        });
        try {
          await ada.page.goto(pictureAddress);
          await composer(ada).waitFor({ timeout: 30_000 });
          await expect.poll(() => reads.length).toBeGreaterThan(0);
          await send(
            ada,
            `/tool visual ${JSON.stringify({ title: "Signups by week", html: "<!doctype html><p>hello visual</p>" })}`,
          );
          await expect
            .poll(async () => (await composer(ada).innerText()).trim(), {
              timeout: 2_000,
            })
            .toBe("");
        } finally {
          release();
          await Promise.all(reads);
          await ada.page.unroute(state);
        }
        await idle(ada);
        for (const one of [ada, bea]) {
          await app(one)
            .frameLocator("iframe[src*='/open/agents/pages/visual/']")
            .getByText("hello visual")
            .waitFor({ timeout: 30_000 });
        }
        // Fitted to its page: the page posts its height to the frame that shows it (Agents' few
        // lines served in it), not left at the 480 pixels given where none is known.
        for (const one of [ada, bea]) {
          await expect
            .poll(
              async () =>
                (
                  await app(one)
                    .locator("iframe[src*='/open/agents/pages/visual/']")
                    .boundingBox()
                )?.height ?? 0,
              { timeout: 30_000 },
            )
            .toBeLessThan(200);
        }
        // The reply finished (the run may not have begun when Ada's send came back), and the
        // visual in view.
        await idle(ada);
        await app(ada)
          .locator("iframe[src*='/open/agents/pages/visual/']")
          .scrollIntoViewIfNeeded();
        await shot(ada, "/tmp/bbx-s3-4-visual.png");
        await send(
          ada,
          `/tool panel ${JSON.stringify({ action: "open", id: "notes", title: "Notes", html: "<!doctype html><p>pinned here</p>" })}`,
        );
        await idle(ada);
        for (const one of [ada, bea]) {
          const panel = app(one).locator("[data-agents-panel='notes']");
          await panel.waitFor({ timeout: 30_000 });
          await panel
            .frameLocator("iframe")
            .getByText("pinned here")
            .waitFor({ timeout: 30_000 });
        }
        await shot(ada, "/tmp/bbx-s3-5-panel.png");
        // Closing a panel changes the thread: its creator's.
        expect(
          await app(bea)
            .locator("[data-agents-panel='notes']")
            .getByRole("button", { name: "Close" })
            .count(),
        ).toBe(0);
        await app(ada)
          .locator("[data-agents-panel='notes']")
          .getByRole("button", { name: "Close" })
          .click();
        for (const one of [ada, bea]) {
          await app(one).locator("[data-agents-panel='notes']").waitFor({
            state: "detached",
            timeout: 30_000,
          });
        }
        expect(
          (await asAda("pages.panels", { threadId: idOf(pictureAddress) }))
            .body,
        ).toEqual({
          panels: [],
        });
      },
    );

    files(
      "Ada makes her thread with a picture private: Bea's page says it is not here, and after a reload neither it nor its picture is hers",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await composer(ada).fill("A picture, private soon.");
        const posted = ada.requests.posts("/open/agents/uploads/");
        await attach(ada, [
          { name: "secret.png", mimeType: "image/png", buffer: PIXEL },
        ]);
        // Sent once it is up: until then the page holds the send ("Attachment still uploading"),
        // and an Enter is not taken. No progress drawn is not that: it is so before the upload
        // has begun (once, on a loaded machine, Enter came then and the draft stayed a draft).
        await expect
          .poll(() => ada.requests.posts("/open/agents/uploads/") - posted)
          .toBe(1);
        await expect
          .poll(() => app(ada).locator("[data-composer-send]").isEnabled())
          .toBe(true);
        await composer(ada).press("Enter");
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        const secret = ada.page.url();
        await idle(ada);
        await expect
          .poll(() => pictureShown(ada), { timeout: 30_000 })
          .toBe(true);
        await beforeLeaving(bea);
        await bea.page.goto(secret);
        await expect
          .poll(() => pictureShown(bea), { timeout: 30_000 })
          .toBe(true);
        // The link her page was given.
        const [link] = await picturesShown(bea);
        expect(new URL(link!).pathname).toMatch(
          /^\/open\/agents\/pages\/image\//,
        );
        // Made private, while she has it open: not hers now, by the page or by the link she had,
        // and not after a reload.
        await app(ada).getByRole("button", { name: "Share" }).click();
        await app(ada).locator("[data-people-visibility='private']").click();
        await expect
          .poll(
            () =>
              app(ada)
                .locator("[data-people-visibility='private']")
                .getAttribute("aria-pressed"),
            { timeout: 10_000 },
          )
          .toBe("true");
        await ada.page.keyboard.press("Escape");
        await app(bea)
          .locator("[data-people-no-access]")
          .waitFor({ timeout: 30_000 });
        await beforeLeaving(bea);
        await bea.page.reload();
        await app(bea)
          .locator("[data-people-no-access]")
          .waitFor({ timeout: 30_000 });
        expect(await pictureShown(bea)).toBe(false);
        expect((await fetch(link!)).status).toBe(404);
        await quiet(bea);
      },
    );

    people(
      "Cy's thread, once Cy is no longer a member: Ada and Bea read it, and it says it does not run",
      async () => {
        // Cy joins, and starts a shared thread of hers that is answered.
        await asAda("users.current", {});
        const { person: owner } = await callers.get("ada@example.com")!;
        const invited = await owner.call("POST", "/shell/invitations");
        const cy = new Person(platform.url);
        await cy.signUp("Cy", "cy@example.com", {
          invitation: invited.body.token,
        });
        const cyId = (await cy.call("GET", "/shell/me")).body.me.id as string;
        const created = await asSomeone("cy@example.com", "threads.create", {
          requestId: `r-cy-${engine}`,
          private: false,
        });
        expect(created.status).toBe(200);
        const threadId = created.body.id as string;
        const sent = await asSomeone("cy@example.com", "threads.send", {
          threadId,
          text: "Cy's plan for the harbour.",
          requestId: `r-cy-send-${engine}`,
        });
        expect(sent.status).toBe(200);
        await expect
          .poll(
            async () => {
              const state = (await asAda("threads.state", { threadId })).body;
              return !state.busy && state.messages.at(-1)?.role === "assistant";
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        // Ada, the owner here, takes Cy out of the workspace.
        expect(
          (await owner.call("DELETE", `/shell/members/${cyId}`)).status,
        ).toBe(200);
        for (const one of [ada, bea]) {
          await beforeLeaving(one);
          await one.page.goto(`${platform.url}/a/agents/${threadId}`);
          await app(one)
            .getByText("You said: Cy's plan for the harbour.")
            .first()
            .waitFor({
              timeout: 30_000,
            });
          const bar = app(one).locator(
            "[data-people-read-only='creator-gone']",
          );
          await bar.waitFor({ timeout: 30_000 });
          expect(await bar.innerText()).toContain(
            "Cy created this thread and is no longer a member here, so it cannot run.",
          );
          expect(await composer(one).count()).toBe(0);
        }
        await shot(bea, "/tmp/bbx-sp-3-creator-gone.png");
        await quiet(ada);
        await quiet(bea);
      },
    );

    people(
      "the Inbox, and what is not served yet: a settings page, themes online",
      async () => {
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await app(ada).locator("[data-thread-item]").nth(1).waitFor();
        await shot(ada, "1-inbox");
        await shot(ada, "/tmp/bbn-footer-1-inbox.png");
        // Agents' own settings, from the workspace's row at the sidebar's foot; Back to threads
        // returns.
        await quiet(ada);
        await app(ada)
          .locator("[data-sidebar-footer] [data-sidebar-settings]")
          .click();
        await expect
          .poll(() => new URL(ada.page.url()).pathname)
          .toBe("/a/agents/settings/models");
        await app(ada)
          .getByText("Default model")
          .first()
          .waitFor({ timeout: 30_000 });
        await app(ada)
          .getByRole("button", { name: "Back to threads", exact: true })
          .click();
        // Back to where she was: the new thread's draft that the Inbox opened on.
        await expect
          .poll(() => new URL(ada.page.url()).pathname)
          .toMatch(/^\/a\/agents\/(draft\/[^/]+)?$/);
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        // An address that is no page: said in the product's name, with the threads' sidebar as
        // it is everywhere.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/no/such/page`);
        await app(ada)
          .getByText("This page is not here")
          .waitFor({ timeout: 30_000 });
        await app(ada)
          .getByText("There is no page at this address in Agents.")
          .waitFor();
        expect(new URL(ada.page.url()).pathname).toBe("/a/agents/no/such/page");
        await app(ada).locator("[data-thread-item]").first().waitFor();
        await quiet(ada);
        // API (tokens, webhooks, Agents' own MCP server): none of it served here, and the page
        // says so in one sentence and offers nothing.
        await ada.page.goto(`${platform.url}/a/agents/settings/api`);
        await app(ada)
          .getByText("Programs outside a browser cannot reach Agents here yet")
          .first()
          .waitFor({ timeout: 30_000 });
        expect(await shown(ada, "claude mcp add")).toBe(0);
        await shot(ada, "7-settings-not-yet");
        // Finding a theme online would ask another host from the frame: not here yet. (What the
        // page asks of another host is checked at the end.)
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/appearance`);
        await app(ada)
          .getByRole("button", { name: "Add theme" })
          .first()
          .click({ timeout: 30_000 });
        await app(ada).locator("[data-theme-search='not-served']").waitFor();
        await ada.page.keyboard.press("Escape");
        await quiet(ada);
      },
    );

    chat(
      "Settings, Worktrees: Ada's own, under their computer, with the rules she sets; Bea, a member, sees hers alone and no rules",
      async () => {
        // A thread of Ada's makes a worktree of the repository on the server's computer.
        const listed = (await asAda("machines.list", {})).body as {
          machines: { name: string }[];
        };
        const computer = listed.machines[0]!;
        const created = await asAda("threads.create", {
          requestId: `r-wt-${engine}`,
        });
        expect(created.status).toBe(200);
        const threadId = created.body.id as string;
        const branch = `frame-wt-${engine}`;
        const sent = await asAda("threads.send", {
          threadId,
          text: `/tool worktree ${JSON.stringify({ repository: join(home, "proj"), branch, machine: computer.name })}`,
          requestId: `r-wt-${engine}-1`,
        });
        expect(sent.status).toBe(200);
        await expect
          .poll(
            async () => {
              const state = (await asAda("threads.state", { threadId }))
                .body as {
                resources?: { kind: string }[];
              };
              return (state.resources ?? []).some(
                (one) => one.kind === "worktree",
              );
            },
            { timeout: 60_000 },
          )
          .toBe(true);
        // Ada's page lists it under its computer, and the rules, which are hers to set.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/worktrees`);
        const adas = app(ada).getByRole("table", {
          name: `Worktrees on ${computer.name}`,
        });
        await adas.waitFor({ timeout: 30_000 });
        await expect
          .poll(async () => (await adas.textContent()) ?? "")
          .toContain(branch);
        await app(ada)
          .getByText("Clean up automatically")
          .waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbx-c2-worktrees-ada.png");
        // Bea's lists none of Ada's, and has no rules: they are the owner's.
        await beforeLeaving(bea);
        await bea.page.goto(`${platform.url}/a/agents/settings/worktrees`);
        await app(bea).getByText("No worktrees.").waitFor({ timeout: 30_000 });
        expect(await app(bea).getByText("Clean up automatically").count()).toBe(
          0,
        );
        expect(await shown(bea, "only the owner can change these")).toBe(0);
        expect(await app(bea).getByText(branch).count()).toBe(0);
        await shot(bea, "/tmp/bbx-c2-worktrees-bea.png");
        await quiet(ada);
        await quiet(bea);
      },
    );

    chat(
      "Archived at the foot lists the settled with the archived; a snoozed thread is out of the list, and no Settled or Snoozed section is drawn",
      async () => {
        const made: Record<"archived" | "settled" | "snoozed", string> = {
          archived: "",
          settled: "",
          snoozed: "",
        };
        for (const kind of ["archived", "settled", "snoozed"] as const) {
          const created = await asAda("threads.create", {
            text: `A thread to put away, ${kind}.`,
            requestId: `r-away-${kind}-${engine}`,
          });
          expect(created.status).toBe(200);
          const threadId = created.body.id as string;
          await expect
            .poll(
              async () =>
                (
                  (await asAda("threads.state", { threadId })).body as {
                    busy: boolean;
                  }
                ).busy,
              { timeout: 60_000 },
            )
            .toBe(false);
          await asAda("threads.update", {
            threadId,
            title: `Put away ${kind} ${engine}`,
          });
          made[kind] = threadId;
        }
        expect(
          (await asAda("threads.archive", { threadId: made.archived })).status,
        ).toBe(200);
        expect(
          (
            await asAda("threads.settle", {
              threadId: made.settled,
              settled: true,
            })
          ).status,
        ).toBe(200);
        expect(
          (
            await asAda("threads.snooze", {
              threadId: made.snoozed,
              until: Date.now() + 3_600_000,
            })
          ).status,
        ).toBe(200);

        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/`);
        const rows = app(ada).locator("[data-thread-item]");
        await rows.first().waitFor({ timeout: 30_000 });
        // None of the three is a row of the list, and the list has no sections for them.
        for (const kind of ["archived", "settled", "snoozed"] as const)
          await expect
            .poll(() => rows.filter({ hasText: `Put away ${kind}` }).count())
            .toBe(0);
        expect(
          await app(ada)
            .locator(
              "[data-testid=sidebar-settled-header], [data-testid=sidebar-snoozed-header]",
            )
            .count(),
        ).toBe(0);
        // Archived counts the archived and the settled, and lists both, the settled said so.
        const shelf = app(ada).getByRole("button", { name: /^Archived/ });
        await shelf.waitFor();
        if ((await shelf.getAttribute("aria-expanded")) !== "true")
          await shelf.click();
        const settledRow = app(ada).locator(
          `[data-settled-thread="${made.settled}"]`,
        );
        await settledRow.waitFor({ timeout: 30_000 });
        expect(await settledRow.innerText()).toContain("Settled");
        await app(ada)
          .locator(`[data-archived-thread="${made.archived}"]`)
          .waitFor();
        expect(await shelf.innerText()).toContain("2");
        expect(
          await app(ada)
            .locator("[data-sidebar-archived]")
            .getByText(`Put away snoozed ${engine}`)
            .count(),
        ).toBe(0);
        await shot(ada, "/tmp/bbx-c3-archived-settled.png");
        // Opened from Archived, a settled thread is the thread.
        await settledRow.click();
        await expect
          .poll(() => new URL(ada.page.url()).pathname)
          .toBe(`/a/agents/${made.settled}`);
        await shelf.click();
        await expect
          .poll(() => shelf.getAttribute("aria-expanded"))
          .toBe("false");

        // Put back as they were, for the cases after this one.
        await asAda("threads.unarchive", { threadId: made.archived });
        await asAda("threads.settle", {
          threadId: made.settled,
          settled: false,
        });
        await asAda("threads.snooze", { threadId: made.snoozed, until: null });
        await rows
          .filter({ hasText: `Put away snoozed ${engine}` })
          .waitFor({ timeout: 30_000 });
        await quiet(ada);
      },
    );

    extended(
      "every page of Settings opens without an error, and says which are not served yet",
      async () => {
        const pages = [
          "general",
          "appearance",
          "keybindings",
          "archived",
          "models",
          "credentials",
          "github",
          "tools",
          "worktrees",
          "workspace-models",
          "workspace-credentials",
          "thread-behaviour",
          "workspace-tools",
          "skills",
          "schedules",
          "memory",
          "usage",
          "api",
        ];
        // A part that is not served yet, though it is to be, says so in one line where it would be:
        // none now that connectors are. (API, with none of its parts served, is one sentence of
        // its own, checked with the Inbox. Worktrees are served: each person's own, and the rules
        // the owner's.)
        const NOT_YET: string[] = [];
        const notYet: string[] = [];
        for (const name of pages) {
          const before = ada.errors.length;
          await beforeLeaving(ada);
          await ada.page.goto(`${platform.url}/a/agents/settings/${name}`);
          await app(ada)
            .getByRole("button", { name: "Back to threads", exact: true })
            .waitFor({ timeout: 30_000 });
          await quiet(ada);
          await ada.page.waitForTimeout(500);
          await quiet(ada);
          // Nothing refused or failed: no alert with words, and nothing in the console.
          const alerts = (
            await app(ada).locator("[role=alert]").allInnerTexts()
          ).filter(
            (text) =>
              text.trim() !== "" &&
              text.trim() !== "This is not available here yet.",
          );
          expect({ name, alerts, errors: ada.errors.slice(before) }).toEqual({
            name,
            alerts: [],
            errors: [],
          });
          if ((await shown(ada, "This is not available here yet.")) > 0)
            notYet.push(name);
          await noBlue(ada, `settings/${name}`);
        }
        expect(notYet).toEqual(NOT_YET);
        // What bb box has none of is not offered at all: no workspace machines of Agents' own,
        // and a person's computers are looked after in Machines' own page.
        const rail = async (group: string) =>
          (
            await app(ada)
              .getByRole("list", { name: `${group} settings` })
              .innerText()
          )
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== "");
        expect(await rail("You")).toEqual([
          "Models",
          "Credentials",
          "GitHub",
          "Tools",
        ]);
        expect(await rail("Workspace")).toEqual([
          "Worktrees",
          "Models",
          "Credentials",
          "Thread behaviour",
          "Tools",
          "Skills and connectors",
          "Schedules",
          "Memory",
          "Usage",
          "API",
        ]);
        await shot(ada, "/tmp/bbx-c2-rail.png");
      },
    );

    files(
      "what the page makes itself reaches Ada's disk: a theme of hers as a file",
      async () => {
        const placed = () =>
          ada.requests.asked.filter((one) => one.url.endsWith("/uploads.place"))
            .length;
        const placedBefore = placed();
        const briefs: boolean[] = [];
        const noteBrief = (request: Request) => {
          if (request.url().endsWith("/uploads.place"))
            briefs.push((request.postData() ?? "").includes('"brief":true'));
        };
        ada.page.on("request", noteBrief);
        // A theme of her own, made from Agents', exported.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/appearance`);
        await app(ada)
          .getByRole("button", { name: "Duplicate Agents" })
          .click({ timeout: 30_000 });
        const editor = app(ada).getByRole("dialog", { name: "Create theme" });
        // The editor is there first, as anything the page opens is waited for; then its name,
        // which it opens with. (A poll alone has a second for both: on a loaded machine the
        // editor took longer to open, with the right name in it.)
        await editor.getByLabel("Theme name").waitFor({ timeout: 30_000 });
        await expect
          .poll(() => editor.getByLabel("Theme name").inputValue())
          .toBe("Agents copy");
        await editor.getByRole("button", { name: "Create theme" }).click();
        const exported = app(ada).getByRole("button", {
          name: "Export Agents copy",
        });
        await exported.waitFor({ timeout: 30_000 });
        const theme = await saving(ada, () => exported.click());
        expect(theme.name).toBe("agents-copy.json");
        expect(JSON.parse(theme.bytes.toString("utf8"))).toMatchObject({
          id: "agents-copy",
          name: "Agents copy",
        });
        // It went up as an upload of hers to be saved by its link, and is let go after; it was
        // placed as brief, which the server lets go of within the hour if the page does not.
        expect(placed() - placedBefore).toBe(1);
        expect(briefs).toEqual([true]);
        ada.page.off("request", noteBrief);
        // Back to the theme she had, with her own taken away.
        await app(ada)
          .getByRole("button", { name: "Remove Agents copy" })
          .click();
        await app(ada).getByRole("button", { name: "Remove theme" }).click();
        await exported.waitFor({ state: "detached" });
        await quiet(ada);
      },
    );

    settings(
      "a computer pairs by its code on Machines' page: opening its link confirms nothing, Ada confirms, shares it with Bea alone, who sees it as hers to use",
      async () => {
        // Machines' page says how to connect one: the line Machines hands out, and what it runs as.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/machines/`);
        const command = app(ada).getByLabel("Command to connect a computer");
        await command.waitFor({ timeout: 30_000 });
        // A line to copy (@bb-box/ui's CopyLine): a read-only field.
        expect(await command.inputValue()).toMatch(
          /^curl -fsSL \S+\/install\.sh \| sh$/,
        );
        expect(await shown(ada, "commands run as that user")).toBeGreaterThan(
          0,
        );
        expect(
          await shown(ada, "Sharing a computer shares what is on it."),
        ).toBeGreaterThan(0);
        // A code nothing asked with is not valid: typed here, it is said so on the pairing page.
        await app(ada)
          .getByRole("textbox", { name: "Pairing code" })
          .fill("abcd-1234");
        await app(ada).getByRole("button", { name: "Continue" }).click();
        await app(ada)
          .locator("[data-pair-state='refused']")
          .waitFor({ timeout: 30_000 });
        expect(await shown(ada, "not valid")).toBeGreaterThan(0);
        expect(
          new URL(ada.page.url()).pathname + new URL(ada.page.url()).search,
        ).toBe("/a/machines/pair?code=ABCD-1234");
        // A computer running the daemon prints a code and Machines' page to confirm it on.
        const computer = await pairDaemon(
          `${platform.url}/open/machines`,
          "--name",
          "ada-laptop",
        );
        try {
          expect(computer.verifyUrl).toBe(
            `${platform.url}/a/machines/pair?code=${computer.code}`,
          );
          // She opens it, and sees what is asking. Opening it does nothing more: until she
          // presses Confirm, the computer is nobody's and its daemon still waits.
          await beforeLeaving(ada);
          await ada.page.goto(computer.verifyUrl);
          const asking = app(ada).locator("[data-pair-state='asking']");
          await asking.waitFor({ timeout: 30_000 });
          expect(await asking.textContent()).toContain(computer.home);
          expect(await asking.textContent()).toContain(computer.code);
          expect(await asking.textContent()).toContain(
            "Sharing it shares what is on it",
          );
          await quiet(ada);
          await ada.page.waitForTimeout(2_000);
          const names = async () =>
            (
              (await asAdaToMachines("list", {})).body as {
                machines: { name: string }[];
              }
            ).machines.map((one) => one.name);
          expect(await names()).not.toContain("ada-laptop");
          expect(computer.output()).not.toMatch(/Paired as/);
          await shotLightAndDark(ada, "/tmp/bbx-mp-pair");
          await asking.getByRole("button", { name: "Confirm" }).click();
          await app(ada)
            .getByText("ada-laptop is connected")
            .waitFor({ timeout: 30_000 });
          await expect
            .poll(() => /Paired as "ada-laptop"/.test(computer.output()), {
              timeout: 30_000,
            })
            .toBe(true);

          // Computers lists it, online, hers alone.
          await quiet(ada);
          await app(ada)
            .getByRole("button", { name: "Go to Computers" })
            .click();
          const row = app(ada).locator("[data-machine-row='ada-laptop']");
          await row
            .locator("[data-machine-status='on']")
            .waitFor({ timeout: 30_000 });
          // Online first, as its daemon connects; where it runs once the daemon says hello, which
          // Machines tells the page of as another change.
          await expect
            .poll(async () => (await row.textContent()) ?? "", {
              timeout: 30_000,
            })
            .toContain(computer.home);
          expect(await row.textContent()).not.toContain("Shared");
          await shotLightAndDark(ada, "/tmp/bbx-mp-computers");
          // Bea has nothing shared with her yet.
          await beforeLeaving(bea);
          await bea.page.goto(`${platform.url}/a/machines/`);
          await app(bea)
            .getByLabel("Command to connect a computer")
            .waitFor({ timeout: 30_000 });
          expect(
            await app(bea).locator("[data-machine-row='ada-laptop']").count(),
          ).toBe(0);

          // Ada shares it with Bea alone; the dialog says what that lets her do, in Machines' words.
          await row.getByRole("button", { name: "Share ada-laptop" }).click();
          const dialog = app(ada).locator("[data-share-dialog='ada-laptop']");
          await dialog.waitFor({ timeout: 30_000 });
          expect(await dialog.textContent()).toContain(
            "as the user its program was started by",
          );
          await dialog.getByRole("switch", { name: "Bea" }).click();
          await expect
            .poll(() => row.textContent(), { timeout: 30_000 })
            .toContain("Shared with Bea");
          expect(
            await dialog.getByRole("switch", { name: "Bea" }).isChecked(),
          ).toBe(true);
          expect(
            await dialog
              .getByRole("switch", { name: "Everyone here" })
              .isChecked(),
          ).toBe(false);
          await shotLightAndDark(ada, "/tmp/bbx-mp-share");
          await dialog.getByRole("button", { name: "Done" }).click();
          // Machines says the same.
          const held = (await asAdaToMachines("list", {})).body as {
            machines: { name: string; shared: boolean; sharedWith: string[] }[];
          };
          const laptop = held.machines.find(
            (one) => one.name === "ada-laptop",
          )!;
          expect([laptop.shared, laptop.sharedWith]).toEqual([
            false,
            [(await signedIn("bea@example.com")).id],
          ]);

          // Bea sees it, Ada's, under Shared with you, and what her threads do there.
          const shared = app(bea).locator("[data-machine-row='ada-laptop']");
          await shared.waitFor({ timeout: 30_000 });
          expect(await shared.textContent()).toContain("Ada's computer");
          expect(await shared.textContent()).toContain(
            "as the user its program was started by",
          );
          expect(await shared.getByRole("button").count()).toBe(0);
          await shot(bea, "/tmp/bbx-mp-shared-with-bea.png");

          // Read-only: Ada makes it so, and Bea's page says so; then lets threads change it again.
          await row
            .getByRole("button", { name: "More actions for ada-laptop" })
            .click();
          await app(ada)
            .getByRole("menuitem", { name: "Make read-only" })
            .click();
          await row.getByText("Read-only").first().waitFor({ timeout: 30_000 });
          await shared
            .getByText("Read-only")
            .first()
            .waitFor({ timeout: 30_000 });
          await row
            .getByRole("button", { name: "More actions for ada-laptop" })
            .click();
          await app(ada)
            .getByRole("menuitem", { name: "Let threads change files" })
            .click();
          await expect
            .poll(() => row.getByText("Read-only").count(), { timeout: 30_000 })
            .toBe(0);
          await expect
            .poll(() => shared.getByText("Read-only").count(), {
              timeout: 30_000,
            })
            .toBe(0);

          // She stops sharing it: gone from Bea's page.
          await row.getByRole("button", { name: "Share ada-laptop" }).click();
          await dialog.getByRole("switch", { name: "Bea" }).click();
          await expect
            .poll(() => row.textContent(), { timeout: 30_000 })
            .not.toContain("Shared");
          await dialog.getByRole("button", { name: "Done" }).click();
          await expect.poll(() => shared.count(), { timeout: 30_000 }).toBe(0);
        } finally {
          computer.child.kill("SIGTERM");
        }
        await quiet(ada);
        await quiet(bea);
      },
    );

    settings(
      "Ada signs in to a model provider in Settings, Models, and a thread of hers answers with it",
      async () => {
        // Its page opens from its address, as a link to it does.
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/models`);
        const signIn = app(ada).getByRole("button", {
          name: "Sign in to Stand-in",
        });
        await signIn.waitFor({ timeout: 30_000 });
        // Each select shows its value on one line: "Server default (Echo)" is cut, not wrapped.
        expect(
          await appFrame(ada).evaluate(() =>
            [
              ...document.querySelectorAll(
                "[data-slot=settings-row] .astryx-selector",
              ),
            ].flatMap((selector) => {
              // The lines its words are drawn on.
              const lines = new Set<number>();
              const words = document.createTreeWalker(
                selector,
                NodeFilter.SHOW_TEXT,
              );
              for (
                let text = words.nextNode();
                text !== null;
                text = words.nextNode()
              ) {
                const range = document.createRange();
                range.selectNodeContents(text);
                for (const rect of range.getClientRects())
                  if (rect.width > 0) lines.add(Math.round(rect.top));
              }
              return lines.size > 1 ? [selector.textContent] : [];
            }),
          ),
        ).toEqual([]);
        await shot(ada, "/tmp/bbn-models-1-settings.png");
        await signIn.click();
        // Its link opens a tab of its own, out of the frame's sandbox: the provider's page as it
        // is, at its own address.
        const [tab] = await Promise.all([
          ada.context.waitForEvent("page"),
          app(ada).getByText("Open the sign-in page").click(),
        ]);
        await tab.waitForLoadState();
        expect(await tab.evaluate(() => window.origin)).toBe(
          new URL(standIn!.env["AGENTS_TEST_STAND_IN_URL"]!).origin,
        );
        const code = await tab.locator("#code").innerText();
        expect(code).toBe(STAND_IN_CODE);
        await tab.close();
        // The code goes back whole, with its "#".
        await app(ada)
          .getByLabel("Paste the code Stand-in shows after you sign in:")
          .fill(code);
        await shot(ada, "/tmp/bbn-models-2-signing-in.png");
        await app(ada).getByRole("button", { name: "Continue" }).click();
        const account = app(ada).locator("[data-agents-sign-in='standin']");
        await account.waitFor({ timeout: 30_000 });
        await app(ada)
          .getByText("Signed in by Ada", { exact: false })
          .first()
          .waitFor();
        await shot(ada, "/tmp/bbn-models-3-signed-in.png");

        // Back in the app, without a reload: the composer offers the account's model.
        await app(ada)
          .getByRole("button", { name: "Back to threads", exact: true })
          .click();
        await app(ada)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await app(ada)
          .locator("[data-chat-provider-model-picker]")
          .first()
          .click();
        const offered = app(ada).getByRole("option", { name: /Stand-in Big/ });
        await offered.waitFor({ timeout: 30_000 });
        await shot(ada, "/tmp/bbn-models-4-picker.png");
        await offered.click();
        await send(ada, "Hello, stand-in");
        await expect
          .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
          .toMatch(/^\/a\/agents\/[0-9a-f-]{36}$/);
        const address = ada.page.url();
        await showsTimes(ada, STAND_IN_ANSWER, 1);
        await idle(ada);
        expect(standIn!.completions).toContain("stand-in-access");

        // Bea reads it, and is not offered Ada's own account in it.
        await beforeLeaving(bea);
        await bea.page.goto(address);
        await app(bea)
          .locator("[data-people-read-only='true']")
          .waitFor({ timeout: 30_000 });
        await showsTimes(bea, STAND_IN_ANSWER, 1);

        // Ada signs the workspace in with a key, on its own Models page: a thread of Bea's runs
        // on it.
        await beforeLeaving(ada);
        await ada.page.goto(
          `${platform.url}/a/agents/settings/workspace-models`,
        );
        await app(ada)
          .getByRole("button", { name: "Use a key for Stand-in" })
          .click({
            timeout: 30_000,
          });
        await app(ada).getByLabel("API key").fill(STAND_IN_KEY);
        await app(ada).getByRole("button", { name: "Save key" }).click();
        await app(ada)
          .locator("[data-agents-sign-in='standin']")
          .waitFor({ timeout: 30_000 });
        await beforeLeaving(bea);
        await bea.page.goto(`${platform.url}/a/agents/`);
        await app(bea)
          .getByText("What should we work on?")
          .waitFor({ timeout: 30_000 });
        await app(bea)
          .locator("[data-chat-provider-model-picker]")
          .first()
          .click();
        await app(bea)
          .getByRole("option", { name: /Stand-in Big/ })
          .click({ timeout: 30_000 });
        await send(bea, "Hello from Bea, on the stand-in");
        await showsTimes(bea, STAND_IN_ANSWER, 1);
        await idle(bea);
        expect(standIn!.completions.at(-1)).toBe(STAND_IN_KEY);
      },
    );

    settings(
      "Ada adds a connector with a token and one that signs her in, in Settings; the sign-in comes back to the page; Bea changes none; Ada removes one",
      async () => {
        const [docs, calendar] = await Promise.all([
          fakeMcp({ token: "s3cret-token" }),
          fakeMcp({ oauth: true }),
        ]);
        mcps.push(docs, calendar);
        await beforeLeaving(ada);
        await ada.page.goto(`${platform.url}/a/agents/settings/skills`);
        const add = app(ada).getByRole("button", { name: "Add connector" });
        await add.waitFor({ timeout: 30_000 });
        await app(ada)
          .getByText("No connectors.", { exact: false })
          .waitFor({ timeout: 30_000 });
        expect(await shown(ada, "This is not available here yet.")).toBe(0);
        const row = (one: Someone, name: string) =>
          app(one).locator(`[data-connector="${name}"]`);
        const status = (one: Someone, name: string) =>
          row(one, name).locator("[data-connector-status]");

        // One reached with a token: connected at once, its tools counted.
        const form = async (name: string, url: string, token = "") => {
          await app(ada).getByLabel("Name", { exact: true }).fill(name);
          await app(ada).getByLabel("MCP server address").fill(url);
          await app(ada).getByLabel("Access token").fill(token);
          await add.click();
        };
        await form("Docs", docs.url, "s3cret-token");
        await expect
          .poll(() => status(ada, "Docs").getAttribute("data-connector-status"))
          .toBe("connected");
        expect(await status(ada, "Docs").innerText()).toBe(
          "Connected, 3 tools",
        );
        // The token is written, never shown again: the form is empty once it is added.
        expect(await app(ada).getByLabel("Access token").inputValue()).toBe("");
        expect(await shown(ada, "s3cret-token")).toBe(0);

        // One whose service signs people in: a link to its page, opened in a tab of its own.
        await form("Calendar", calendar.url);
        await expect
          .poll(() =>
            status(ada, "Calendar").getAttribute("data-connector-status"),
          )
          .toBe("needs_auth");
        await shot(ada, "/tmp/bbn-connectors-1-sign-in.png");
        const [tab] = await Promise.all([
          ada.context.waitForEvent("page"),
          app(ada).getByRole("link", { name: "Sign in to Calendar" }).click(),
        ]);
        // The service sends the tab back to Agents' open route, which sends it on to this page,
        // in the shell: the page finishes the sign-in as Ada, and takes it out of the address.
        await tab
          .frameLocator("iframe.app-frame")
          .locator("[data-connector-signed-in]")
          .waitFor({ timeout: 30_000 });
        expect(
          await tab
            .frameLocator("iframe.app-frame")
            .locator("[data-connector-signed-in]")
            .innerText(),
        ).toBe("Signed in to Calendar.");
        expect(calendar.authorized).toHaveLength(1);
        expect(new URL(calendar.authorized[0]!).pathname).toBe(
          "/open/agents/connectors/callback",
        );
        await expect
          .poll(() => {
            const at = new URL(tab.url());
            return `${at.pathname}${at.search}`;
          })
          .toBe("/a/agents/settings/skills");
        await expect
          .poll(() =>
            tab
              .frameLocator("iframe.app-frame")
              .locator('[data-connector="Calendar"] [data-connector-status]')
              .getAttribute("data-connector-status"),
          )
          .toBe("connected");
        await tab.close();
        // Ada's own page shows it connected once it reads the list again.
        await beforeLeaving(ada);
        await ada.page.reload();
        await expect
          .poll(() =>
            status(ada, "Calendar").getAttribute("data-connector-status"),
          )
          .toBe("connected");
        await shot(ada, "/tmp/bbn-connectors-2-connected.png");

        // Bea sees both, and can change neither: the server's connectors are the owner's.
        await beforeLeaving(bea);
        await bea.page.goto(`${platform.url}/a/agents/settings/skills`);
        await expect
          .poll(() =>
            status(bea, "Calendar").getAttribute("data-connector-status"),
          )
          .toBe("connected");
        expect(
          await app(bea)
            .getByRole("button", { name: "Add connector" })
            .isDisabled(),
        ).toBe(true);
        expect(
          await app(bea)
            .getByRole("button", { name: "Remove Docs" })
            .isDisabled(),
        ).toBe(true);
        await shot(bea, "/tmp/bbn-connectors-3-member.png");

        // Ada removes Docs.
        await app(ada).getByRole("button", { name: "Remove Docs" }).click();
        await app(ada)
          .getByRole("alertdialog")
          .getByRole("button", { name: "Remove", exact: true })
          .click();
        await row(ada, "Docs").waitFor({ state: "detached", timeout: 30_000 });
        expect(await row(ada, "Calendar").count()).toBe(1);
        await quiet(ada);
      },
    );

    test("drew nothing in blue, on any screen looked at", () => {
      expect(bluesSeen).toEqual([]);
    });

    test("said no error, asked nothing of another host, an old address or what is not served, was given no storage", async () => {
      for (const one of [ada, bea]) {
        // WebKit (Playwright's Linux build) reports ResizeObserver's note that some sizes wait
        // for the next frame as an uncaught error, when an approval card comes and goes: the
        // timeline's width settles over two frames (594, 606, 600). Not an exception of the
        // page's; let through in WebKit alone, by its exact words.
        // What the tests asked for themselves (an empty title, a delete by Bea, a file too
        // large, a pairing code nothing asked with), which a browser logs as a request that
        // failed: let through by operation, status and test.
        const refusal = (
          op: string,
          test: string,
          status = 422,
          api = "app\\.bb\\.agents",
        ) =>
          new RegExp(
            `^console: Failed to load resource: the server responded with a status of ${status} .*/${api}/${op}\\) in ${test}`,
          );
        const ASKED = [
          refusal("threads\\.(update|delete)", "Ada renames her thread"),
          refusal(
            "pairing\\.get",
            "a computer pairs by its code",
            422,
            "app\\.bb\\.machines",
          ),
          // Bea's page, opened on the address of a thread made private: a page opened there
          // asks for the thread and its state together (`threadRows.open`), and cannot know
          // before it asks that it is not hers to read.
          refusal(
            "threads\\.(get|state)",
            "Ada makes her thread with a picture private",
          ),
          refusal(
            "threads\\.(get|state)",
            "Ada's private thread is hers alone",
          ),
          // The backend killed while it was held stopped: what the page had asked of it (its
          // list, read again when the follow closed) is answered 502 as it dies.
          refusal(
            "[a-zA-Z.]+",
            "the backend goes away in the middle of a reply",
            502,
          ),
          refusal("uploads\\.place", "a file over 25 MB is refused"),
          /^console: Failed to load resource: the server responded with a status of 403 .*\/subscribe\) in (Ada makes her thread with a picture private|Ada's private thread is hers alone)/,
        ];
        const asked = (error: string) => ASKED.some((one) => one.test(error));
        const errors = one.errors.filter(
          (error) =>
            !asked(error) &&
            !(
              engine === "webkit" &&
              error.startsWith(
                "uncaught: ResizeObserver loop completed with undelivered notifications.",
              )
            ),
        );
        expect(errors).toEqual([]);
        expect(one.requests.elsewhere(platform.url)).toEqual([]);
        expect(
          one.requests
            .paths()
            .filter((path) => /^\/api\/(v1|account)\//.test(path)),
        ).toEqual([]);
        // Every document of the frame was watched, and none was given the browser's storage.
        expect(one.storage.unwatched).toEqual([]);
        expect(one.storage.documents.length).toBeGreaterThan(0);
        expect(one.storage.given).toEqual([]);
        // Nothing drawn asked for what is not served here.
        expect(one.notServed).toEqual([]);
      }
    });

    // Stopped here, not in a test: a failure in this engine leaves no platform on the port for
    // the next.
    afterAll(async () => {
      await browser?.close();
      await platform?.stop();
      await standIn?.close();
      await Promise.all(mcps.map((mcp) => mcp.close()));
    });
  });
}

/** How many replies of the backend's start with the long message's echo. */
const countSaid = (state: { messages: { role: string; parts: unknown[] }[] }) =>
  state.messages.filter(
    (message) =>
      message.role === "assistant" &&
      JSON.stringify(message.parts).includes(
        "You said: Please repeat this, slowly.",
      ),
  ).length;
