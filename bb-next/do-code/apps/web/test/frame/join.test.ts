// Do Code's web app on its real backend, in bb next's frame, in Chromium, Firefox and WebKit: a
// real platform started by the platform's own test harness, with the real Do Code app
// (`bb-next/apps/do-code`, its build as the frontend), the echo model and a scratch HOME. Ada
// signs up and invites Bea; a shared thread is worked in by both, end to end, live; the backend
// goes away in the middle of a reply and comes back; a private thread Bea is added to and taken
// out of leaves nothing on her page. A reply the test must catch running is held by the echo
// model (`/stall`, while the test's stall file is there), not caught by its length. Throughout:
// no console error, no uncaught error, no request to another host (but what `ALLOWED_ELSEWHERE`
// names) or to an old address, no browser storage given to any document of the app's frame.
// `pnpm --filter @do-code/web test:frame` (it builds the app first); screenshots with
// BB_NEXT_WEB_SHOTS=1 (Chromium) to /tmp/bbn-join-*.png.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Browser,
  BrowserContext,
  ConsoleMessage,
  Frame,
  Locator,
  Page,
} from "playwright-core";
import { afterAll, afterEach, describe, expect, test } from "vite-plus/test";

import { backendPid, doCodeApp } from "../../../../../apps/do-code/test/backend.ts";
import { engines, launch } from "../../../../../platform/test/browsers.ts";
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
import { watchNotServed, watchRequests, watchStorage } from "./watch.ts";

/**
 * One port of this checkout's (20290 to 20299 are this work's; inbox.test.ts has 20290), and the
 * backend takes the next free one above it.
 */
const port = Number(process.env["DO_CODE_JOIN_PORT"] ?? 20292);
const shots = process.env["BB_NEXT_WEB_SHOTS"] === "1";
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
  page.getByRole("navigation", { name: "Apps" }).getByRole("link", { name, exact: true });
const app = (one: Someone) => one.page.frameLocator("iframe.app-frame");
const appFrame = (one: Someone): Frame => {
  const found = one.page
    .frames()
    .find((frame) => new URL(frame.url()).pathname.startsWith("/apps/do-code/"));
  if (found === undefined) throw new Error("The app's frame is not there.");
  return found;
};
/** How many times the page shows this text, in what a person can read. */
const shown = async (one: Someone, text: string) =>
  (await appFrame(one).evaluate(() => document.body.innerText)).split(text).length - 1;
/** Waits until the page shows this text exactly `times` times. */
const showsTimes = async (one: Someone, text: string, times: number, timeout = 30_000) => {
  await expect.poll(() => shown(one, text).catch(() => -1), { timeout }).toBe(times);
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
/**
 * Send what the composer holds. While a reply is written, Enter steers it (Do Code's default)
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
      .poll(async () => (await composer(one).innerText()).trim(), { timeout: 5_000 })
      .toBe("")
      .then(
        () => true,
        () => false,
      );
    if (sent) return;
    await composer(one).focus();
  }
  throw new Error(`"${text}" stayed in the composer.`);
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
/** A reply is being written: the composer offers to stop it. */
const busy = (one: Someone) =>
  app(one).getByRole("button", { name: "Stop generation" }).waitFor({ timeout: 30_000 });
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
let standIn: StandIn | undefined;
afterAll(async () => {
  await cleanUp();
  await standIn?.close();
});

for (const engine of engines) {
  describe(engine, () => {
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
    /** How many times Ada's first message shows on its thread's page (timeline and title). */
    let said = 0;
    /** A screenshot to /tmp/bbn-join-<name>.png, or to the path given. */
    const shot = async (one: Someone, name: string) => {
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
    const someone = async (): Promise<Someone> => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
      const during = () => expect.getState().currentTestName?.split(" > ").at(-1) ?? "";
      page.on("console", (message: ConsoleMessage) => {
        if (message.type() === "error")
          one.errors.push(`console: ${message.text()} (${message.location().url}) in ${during()}`);
      });
      page.on("pageerror", (error) => one.errors.push(`uncaught: ${error.message} in ${during()}`));
      return one;
    };
    /**
     * An operation of Do Code's, as Ada, from outside the browser (what the test sets up or
     * reads back): with the workspace it is in.
     */
    const asAda = async (op: string, input: (workspace: string) => unknown) => {
      const person = new Person(platform.url);
      await person.signIn("ada@example.com");
      const workspace = (await person.call("GET", "/shell/me")).body.workspace.id as string;
      const token = await person.frameToken("do-code");
      return frameCall(
        platform.url,
        token,
        `/api/w/${workspace}/app.bb.docode/${op}`,
        input(workspace),
      );
    };

    test("Ada signs up and invites Bea; both open Do Code", async () => {
      standIn ??= await startStandIn();
      platform = await startPlatform({
        apps: appsDir(doCodeApp),
        port,
        env: {
          // A provider to sign in to, of the test's own, beside the echo model.
          ...standIn.env,
          // The echo model, whatever this machine's environment holds, holding a `/stall`
          // reply while the stall file is there.
          OPENROUTER_API_KEY: "",
          DOCODE_ECHO_TOKENS_PER_SECOND: "300",
          DOCODE_ECHO_STALL_WHILE: stallFile,
          HOME: tempDir("home"),
        },
      });
      await platform.waitFor(/\[do-code\] ready/, 60_000);
      browser = await launch(engine);
      ada = await someone();
      bea = await someone();

      await ada.page.goto(`${platform.url}/setup/${platform.setupToken}`);
      await ada.page.getByLabel("Name").fill("Ada");
      await ada.page.getByLabel("Email").fill("ada@example.com");
      await ada.page.getByLabel("Password").fill("correct horse");
      await ada.page.getByRole("button", { name: "Create account" }).click();
      // Members is in bb next's Settings.
      await rail(ada.page, "Settings").click();
      await ada.page.getByRole("button", { name: "Create an invitation link" }).click();
      const link = await ada.page.getByLabel("Invitation link").inputValue();
      await bea.page.goto(link);
      await bea.page.getByRole("heading", { name: "Join Ada's workspace" }).waitFor();
      await bea.page.getByLabel("Name").fill("Bea");
      await bea.page.getByLabel("Email").fill("bea@example.com");
      await bea.page.getByLabel("Password").fill("correct horse");
      await bea.page.getByRole("button", { name: "Create account" }).click();
      // The account's entry in the rail is named for who is signed in.
      await bea.page.getByRole("button", { name: "Bea (member)", exact: true }).waitFor();
      // What the shell said before Do Code was opened is the shell's.
      ada.errors.length = 0;
      bea.errors.length = 0;

      // Bea has Do Code open, with nothing in it yet.
      await rail(bea.page, "Do Code").click();
      await app(bea).getByRole("navigation", { name: "Inbox" }).waitFor({ timeout: 30_000 });
      await app(bea).getByText("No threads yet").waitFor({ timeout: 30_000 });
      await rail(ada.page, "Do Code").click();
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      // The model the backend offers: the echo model.
      await app(ada).getByText("Echo", { exact: true }).first().waitFor();
    });

    test("Ada starts a thread from the empty state: her message, the tool call and its output", async () => {
      await send(ada, TOOL);
      // A draft's address first, the thread's own once the backend has it.
      await expect
        .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
        .toMatch(/^\/a\/do-code\/[0-9a-f-]{36}$/);
      threadAddress = ada.page.url();
      await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
      said = await shown(ada, TOOL);
      console.log(`[join] ${engine}: the first message shows ${said} times`);
      expect(said).toBeGreaterThan(0);
      await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
      await idle(ada);
      await showsTimes(ada, "The tool returned:", 1);
      await app(ada).getByText("hi", { exact: true }).first().waitFor();
      await showsTimes(ada, TOOL, said);
      await shot(ada, "2-thread-light");
    });

    test("Bea sees it arrive in her Inbox without a reload, opens it and sees the same", async () => {
      const row = app(bea).locator("[data-thread-item]").first();
      await row.waitFor({ timeout: 30_000 });
      await row.click();
      await app(bea).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
      await showsTimes(bea, "The tool returned:", 1);
      await app(bea).getByText("hi", { exact: true }).first().waitFor();
      expect(new URL(bea.page.url()).pathname).toBe(new URL(threadAddress).pathname);
    });

    test("Bea writes in Ada's shared thread at once; her message and its reply reach Ada live", async () => {
      // A shared thread is every member's: no read-only bar, and no Share or collaborators,
      // which are a private thread's.
      await composer(bea).waitFor({ timeout: 30_000 });
      for (const one of [ada, bea]) {
        expect(await app(one).locator("[data-people-read-only]").count()).toBe(0);
        expect(await app(one).locator("[data-people-share]").count()).toBe(0);
        expect(
          await app(one)
            .getByLabel(/^Can write:/)
            .count(),
        ).toBe(0);
      }
      await send(bea, "Hello from Bea");
      await showsTimes(ada, "You said: Hello from Bea", 1);
      await idle(ada);
      await showsTimes(bea, "You said: Hello from Bea", 1);
      // Each says who wrote it, from the thread as the page follows it: Bea's, heard live on
      // Ada's page, and Ada's on Bea's.
      await app(ada).locator("[data-people-author='Bea']").first().waitFor();
      await app(bea).locator("[data-people-author='Ada']").first().waitFor();
    });

    test("a reload on the thread's address comes back to it, whole", async () => {
      await quiet(ada);
      const before = ada.requests.asked.length;
      await ada.page.reload();
      await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
      await showsTimes(ada, "You said: Hello from Bea", 1);
      await showsTimes(ada, "The tool returned:", 1);
      await showsTimes(ada, TOOL, said);
      expect(ada.page.url()).toBe(threadAddress);
      await idle(ada);
      // The threads are listed by the Inbox's rows (and archived), by who sees which (and
      // archived), and once to know the backend answers: 5, where it was 7.
      await quiet(ada);
      const lists = ada.requests.asked
        .slice(before)
        .filter((one) => new URL(one.url).pathname.endsWith("/app.bb.docode/threads.list"));
      expect(lists.length).toBeLessThanOrEqual(5);
      if (shots && engine === "chromium") {
        await ada.page.emulateMedia({ colorScheme: "dark" });
        await ada.page.waitForTimeout(500);
        await shot(ada, "3-thread-dark");
        await ada.page.emulateMedia({ colorScheme: "light" });
        await ada.page.setViewportSize({ width: 390, height: 844 });
        await ada.page.waitForTimeout(800);
        await shot(ada, "4-phone-thread");
        // Do Code's drawer, over the thread; the shell's row of entries stays at the foot.
        await app(ada).getByRole("button", { name: "Toggle main sidebar" }).first().click();
        await app(ada).getByRole("navigation", { name: "Inbox" }).waitFor();
        await ada.page.mouse.move(200, 400);
        await shot(ada, "9-phone-drawer");
        await shot(ada, "/tmp/bbn-footer-2-phone-drawer.png");
        // Back to the wide screen, from the thread's address.
        await quiet(ada);
        await ada.page.setViewportSize({ width: 1440, height: 900 });
        await ada.page.goto(threadAddress);
        await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
        await idle(ada);
      }
    });

    test("what is drawn is served here: the thread's menu, a row's menu, the composer", async () => {
      // The actions of a thread's menu whose operation the backend does not serve yet.
      const UNSERVED = [
        "Pin thread",
        "Unpin thread",
        "Settle thread",
        "Un-settle thread",
        "Wake thread",
        "Snooze",
        "Rename thread",
        "Regenerate title",
        "Mark unread",
        "Auto-settle behavior",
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
      await app(ada).locator("[data-thread-item]").first().click({ button: "right" });
      const fromRow = await offered();
      await ada.page.keyboard.press("Escape");
      await expect.poll(() => items.count()).toBe(0);
      for (const menu of [fromHeader, fromRow]) {
        expect(menu.length).toBeGreaterThan(0);
        expect(menu.filter((label) => UNSERVED.includes(label))).toEqual([]);
      }
      // Files cannot be attached here yet: no button for it.
      expect(
        await app(ada)
          .getByRole("button", { name: /^Attach/ })
          .count(),
      ).toBe(0);
    });

    test("Tab from the shell's rail goes into Do Code at its start, and stays where it lands", async () => {
      const page = ada.page;
      await rail(page, "Do Code").focus();
      for (let presses = 0; presses < 10; presses++) {
        if (await page.evaluate(() => document.activeElement?.tagName === "IFRAME")) break;
        await page.keyboard.press("Tab");
      }
      /** What has focus in the frame, once the frames that could move it have been drawn. */
      const focused = () =>
        appFrame(ada).evaluate(async () => {
          for (let frames = 0; frames < 4; frames++)
            await new Promise((drawn) => requestAnimationFrame(drawn));
          const one = document.activeElement;
          return one?.getAttribute("aria-label") ?? one?.tagName ?? "";
        });
      // The sidebar's toggle comes first; the composer once took focus from it.
      expect(await focused()).toBe("Toggle main sidebar");
      await page.keyboard.press("Tab");
      expect(await focused()).toBe("Show threads as single lines");
      await page.keyboard.press("Shift+Tab");
      expect(await focused()).toBe("Toggle main sidebar");
    });

    test("the backend goes away in the middle of a reply: both say so, then the reply is finished once", async () => {
      // Held after its first words while the stall file is there: it is being written when the
      // backend stops, whatever the machine's pace.
      stall.on();
      const text = `Please repeat this, slowly.\n/stall\n${"Every word of it comes back. ".repeat(40)}The end.`;
      await send(ada, text);
      await busy(ada);
      await busy(bea);
      const pid = backendPid(platform);
      // Stopped where it stands first, so that it is away long enough to be seen away (the
      // platform starts a killed backend again in about a second), then killed.
      process.kill(pid, "SIGSTOP");
      try {
        await app(ada).getByText("Do Code is reconnecting").waitFor({ timeout: 20_000 });
        await app(bea).getByText("Do Code is reconnecting").waitFor({ timeout: 20_000 });
        // The platform is there: the shell's own words over the frame ("Opening", "Cannot reach
        // the workspace") are not shown with the app's.
        for (const one of [ada, bea])
          expect(await one.page.locator(".frame-state").count()).toBe(0);
        await shot(ada, "6-reconnecting");
      } finally {
        process.kill(pid, "SIGKILL");
        stall.off();
      }
      await expect
        .poll(
          () => {
            try {
              return backendPid(platform) !== pid;
            } catch {
              return false;
            }
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      // The reply, finished, once on each page, and once in what the backend has.
      await showsTimes(ada, `The end.\n\n${TRAILER}`, 1, 60_000);
      await showsTimes(bea, `The end.\n\n${TRAILER}`, 1, 30_000);
      await app(ada).getByText("Do Code is reconnecting").waitFor({ state: "detached" });
      await app(bea).getByText("Do Code is reconnecting").waitFor({ state: "detached" });
      await idle(ada);
      const read = await asAda("threads.state", () => ({
        threadId: new URL(threadAddress).pathname.split("/").at(-1),
      }));
      expect(read.status).toBe(200);
      const replies = (read.body.messages as { role: string; parts: unknown[] }[]).filter(
        (message) =>
          message.role === "assistant" && JSON.stringify(message.parts).includes("The end."),
      );
      expect(replies).toHaveLength(1);
      // The reply cut short is the one finished, not a second: one in what the backend has, and
      // one on each page.
      expect(countSaid(read.body)).toBe(1);
      for (const one of [ada, bea]) {
        expect(await shown(one, "You said: Please repeat this, slowly.")).toBe(1);
        expect(await shown(one, "Run interrupted")).toBe(0);
      }
    });

    test("a thread from the new-thread button asks before a command, and is answered", async () => {
      const rules = await asAda("approvals.setRules", (workspace) => ({
        workspaceId: workspace,
        scope: "workspace",
        rules: { "tool:bash": "ask" },
      }));
      expect(rules.status).toBe(200);
      await app(ada).getByTestId("sidebar-new-thread").click();
      await app(ada).getByText("What should we work on?").waitFor();
      await send(ada, '/tool bash {"command":"echo asked"}');
      await app(ada).getByRole("button", { name: "Allow once" }).waitFor({ timeout: 30_000 });
      await shot(ada, "5-approval");
      await app(ada).getByRole("button", { name: "Allow once" }).click();
      await app(ada).getByRole("button", { name: "Allow once" }).waitFor({ state: "detached" });
      await idle(ada);
    });

    test("a second message while the first is answered is queued, and taken once; stop stops", async () => {
      stall.on();
      await send(ada, "Say it back.\n/stall");
      await busy(ada);
      await send(ada, "And one more thing", "ControlOrMeta+Enter");
      // Waiting while the first is answered.
      await app(ada).getByLabel("1 queued message").waitFor({ timeout: 30_000 });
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
    });

    test("a reply being written: Thinking goes with it, and no row is drawn over another as it grows", async () => {
      await send(ada, `Say it slowly. ${"Word after word comes back. ".repeat(600)}`);
      await busy(ada);
      // Its first words are there: the run's "Thinking" is drawn in the reply's own row.
      await app(ada).getByText("You said: Say it slowly.").first().waitFor({ timeout: 30_000 });
      await app(ada).locator("[data-thinking-under-reply]").waitFor();
      // It grows by a second of text at a time; four growths are watched, frame by frame.
      expect(await rowsOver(ada, 4_000)).toBe("none");
      await pressUntil(
        app(ada).getByRole("button", { name: "Stop generation" }),
        app(ada).getByRole("button", { name: "Resume thread" }),
      );
      await idle(ada);
    });

    test("Ada stops a run in Bea's shared thread, which she writes in too", async () => {
      await app(bea).getByTestId("sidebar-new-thread").click();
      await app(bea).getByText("What should we work on?").waitFor();
      stall.on();
      await send(bea, `Bea asks.\n/stall\n${"Word after word comes back. ".repeat(40)}`);
      await expect
        .poll(() => new URL(bea.page.url()).pathname, { timeout: 30_000 })
        .toMatch(/^\/a\/do-code\/[0-9a-f-]{36}$/);
      await busy(bea);
      await quiet(ada);
      await ada.page.goto(bea.page.url());
      await busy(ada);
      expect(await app(ada).locator("[data-people-read-only]").count()).toBe(0);
      await shot(ada, "8-shared-stop");
      // Stopped, with what was waiting held: Bea is offered to resume it.
      await pressUntil(
        app(ada).getByRole("button", { name: "Stop generation" }),
        app(bea).getByRole("button", { name: "Resume thread" }),
      );
      stall.off();
      await idle(bea);
      await idle(ada);
    });

    test("Ada's private thread: Bea added, then taken out; nothing of it stays on Bea's page", async () => {
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/`);
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      await app(ada).getByRole("button", { name: "Who sees this thread" }).click();
      await app(ada).getByRole("menuitemradio", { name: "Private" }).click();
      await ada.page.keyboard.press("Escape");
      await send(ada, "A private plan. The secret words are amber lantern.");
      await expect
        .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
        .toMatch(/^\/a\/do-code\/[0-9a-f-]{36}$/);
      const secret = ada.page.url();
      await idle(ada);
      // Bea is added: she reads it and writes in it.
      await app(ada).getByRole("button", { name: "Share" }).click();
      await app(ada).locator("[data-people-add='Bea']").click();
      await app(ada).locator("[data-people-collaborator='Bea']").waitFor();
      await ada.page.keyboard.press("Escape");
      await quiet(bea);
      await bea.page.goto(secret);
      await app(bea).getByText("You said: A private plan.").first().waitFor({ timeout: 30_000 });
      // A draft of hers in it, not sent.
      await composer(bea).fill("My own amber lantern notes");
      // Taken out, while she has it open.
      await app(ada).getByRole("button", { name: "Share" }).click();
      await app(ada).getByRole("button", { name: "Remove Bea" }).click();
      await app(ada).locator("[data-people-collaborator='Bea']").waitFor({ state: "detached" });
      await ada.page.keyboard.press("Escape");
      await app(bea).locator("[data-people-no-access]").waitFor({ timeout: 30_000 });
      await shot(bea, "10-no-access");
      // Nothing of it on her page: not its words, its row, or her draft. (Its row goes a moment
      // after the page says it is not hers: the rows are drawn on the next frame.)
      for (const word of ["amber", "lantern", "A private plan"]) await showsTimes(bea, word, 0);
      // Nor after she goes to her Inbox and back to its address.
      await quiet(bea);
      await bea.page.goto(`${platform.url}/a/do-code/`);
      await app(bea).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      for (const word of ["amber", "lantern", "A private plan"])
        expect(await shown(bea, word)).toBe(0);
      await quiet(bea);
      // Private was Ada's choice for that thread alone: her next thread starts shared, also
      // after a reload.
      for (const fresh of [false, true]) {
        await quiet(ada);
        if (fresh) await ada.page.reload();
        else await ada.page.goto(`${platform.url}/a/do-code/`);
        const who = app(ada).getByRole("button", { name: "Who sees this thread" });
        await who.waitFor({ timeout: 30_000 });
        expect(await who.getAttribute("data-people-private")).toBeNull();
      }
    });

    test("the Inbox, and what is not served yet: a settings page, a computer's code, themes online", async () => {
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/`);
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      await app(ada).locator("[data-thread-item]").nth(1).waitFor();
      await shot(ada, "1-inbox");
      await shot(ada, "/tmp/bbn-footer-1-inbox.png");
      // Do Code's own Settings, from the link in its footer under "Settled"; Back returns.
      await quiet(ada);
      await app(ada).locator("[data-sidebar-footer] a[data-sidebar-settings]").click();
      await expect.poll(() => new URL(ada.page.url()).pathname).toBe("/a/do-code/settings/general");
      await app(ada).getByText("Response streaming").first().waitFor({ timeout: 30_000 });
      await app(ada)
        .locator("[data-slot=sidebar-footer]")
        .getByRole("button", { name: "Back" })
        .click();
      // Back to where she was: the new thread's draft that the Inbox opened on.
      await expect
        .poll(() => new URL(ada.page.url()).pathname)
        .toMatch(/^\/a\/do-code\/(draft\/[^/]+)?$/);
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      // An address that is no page: said in the product's name, with the Inbox as it is
      // everywhere (its rows say who sees them).
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/no/such/page`);
      await app(ada).getByText("Page not found").waitFor({ timeout: 30_000 });
      await app(ada).getByText("This link doesn't point to a page in Do Code.").waitFor();
      await app(ada).locator("[data-thread-no-project]", { hasText: "Shared" }).first().waitFor();
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/settings/credentials`);
      await app(ada).getByText("This is not available here yet.").first().waitFor({
        timeout: 30_000,
      });
      await shot(ada, "7-settings-not-yet");
      // Connecting a computer is not served here: said so, not "this code is not valid".
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/pair?code=ABCD-1234`);
      await app(ada).locator("[data-pair-state='not-served']").waitFor({ timeout: 30_000 });
      expect(await shown(ada, "not valid")).toBe(0);
      // Finding a theme online would ask another host from the frame: not here yet. (What the
      // page asks of another host is checked at the end.)
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/settings/appearance`);
      await app(ada).getByRole("button", { name: "Add theme" }).first().click({ timeout: 30_000 });
      await app(ada).locator("[data-theme-search='not-served']").waitFor();
      await ada.page.keyboard.press("Escape");
      await quiet(ada);
    });

    test("Ada signs in to a model provider in Settings, Models, and a thread of hers answers with it", async () => {
      // Its page opens from its address, as a link to it does.
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/settings/models`);
      const signIn = app(ada).getByRole("button", { name: "Sign in to Stand-in" });
      await signIn.waitFor({ timeout: 30_000 });
      // Each select shows its value on one line: "Server default (Echo)" is cut, not wrapped.
      expect(
        await appFrame(ada).evaluate(() =>
          [...document.querySelectorAll("[data-slot=settings-row] .astryx-selector")].flatMap(
            (selector) => {
              // The lines its words are drawn on.
              const lines = new Set<number>();
              const words = document.createTreeWalker(selector, NodeFilter.SHOW_TEXT);
              for (let text = words.nextNode(); text !== null; text = words.nextNode()) {
                const range = document.createRange();
                range.selectNodeContents(text);
                for (const rect of range.getClientRects())
                  if (rect.width > 0) lines.add(Math.round(rect.top));
              }
              return lines.size > 1 ? [selector.textContent] : [];
            },
          ),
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
        new URL(standIn!.env["DOCODE_TEST_STAND_IN_URL"]!).origin,
      );
      const code = await tab.locator("#code").innerText();
      expect(code).toBe(STAND_IN_CODE);
      await tab.close();
      // The code goes back whole, with its "#".
      await app(ada).getByLabel("Paste the code Stand-in shows after you sign in:").fill(code);
      await shot(ada, "/tmp/bbn-models-2-signing-in.png");
      await app(ada).getByRole("button", { name: "Continue" }).click();
      const account = app(ada).locator("[data-docode-sign-in='standin']");
      await account.waitFor({ timeout: 30_000 });
      await app(ada).getByText("Signed in by Ada", { exact: false }).first().waitFor();
      await shot(ada, "/tmp/bbn-models-3-signed-in.png");

      // Back in the app, without a reload: the composer offers the account's model.
      await app(ada).getByRole("button", { name: "Back", exact: true }).click();
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      await app(ada).locator("[data-chat-provider-model-picker]").first().click();
      const offered = app(ada).getByRole("option", { name: /Stand-in Big/ });
      await offered.waitFor({ timeout: 30_000 });
      await shot(ada, "/tmp/bbn-models-4-picker.png");
      await offered.click();
      await send(ada, "Hello, stand-in");
      await expect
        .poll(() => new URL(ada.page.url()).pathname, { timeout: 30_000 })
        .toMatch(/^\/a\/do-code\/[0-9a-f-]{36}$/);
      const address = ada.page.url();
      await showsTimes(ada, STAND_IN_ANSWER, 1);
      await idle(ada);
      expect(standIn!.completions).toContain("stand-in-access");

      // Bea writes in it: Ada's own account serves only Ada, and the page says so in the
      // backend's words.
      await quiet(bea);
      await bea.page.goto(address);
      await composer(bea).waitFor({ timeout: 30_000 });
      // The thread's model, though she is not offered it: not moved to one of hers.
      await expect
        .poll(() =>
          app(bea).locator("[data-chat-provider-model-picker-label]").first().textContent(),
        )
        .toBe("standin/big-1");
      const asked = standIn!.completions.length;
      await sendUntilSent(bea, "Hello from Bea, on the stand-in");
      await app(bea)
        .getByText(/Ada's does not serve yours/)
        .first()
        .waitFor({ timeout: 30_000 });
      expect(standIn!.completions.length).toBe(asked);

      // Ada signs the workspace in with a key, on its own Models page: what Bea asks runs on it.
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/settings/workspace-models`);
      await app(ada).getByRole("button", { name: "Use a key for Stand-in" }).click({
        timeout: 30_000,
      });
      await app(ada).getByLabel("API key").fill(STAND_IN_KEY);
      await app(ada).getByRole("button", { name: "Save key" }).click();
      await app(ada).locator("[data-docode-sign-in='standin']").waitFor({ timeout: 30_000 });
      await idle(bea);
      await sendUntilSent(bea, "Hello again from Bea");
      await showsTimes(bea, STAND_IN_ANSWER, 2);
      expect(standIn!.completions.at(-1)).toBe(STAND_IN_KEY);
    });

    test("said no error, asked nothing of another host, an old address or what is not served, was given no storage", async () => {
      for (const one of [ada, bea]) {
        // WebKit (Playwright's Linux build) reports ResizeObserver's note that some sizes wait
        // for the next frame as an uncaught error, when an approval card comes and goes: the
        // timeline's width settles over two frames (594, 606, 600). Not an exception of the
        // page's; let through in WebKit alone, by its exact words.
        const errors = one.errors.filter(
          (error) =>
            !(
              engine === "webkit" &&
              error.startsWith(
                "uncaught: ResizeObserver loop completed with undelivered notifications.",
              )
            ),
        );
        expect(errors).toEqual([]);
        expect(one.requests.elsewhere(platform.url)).toEqual([]);
        expect(one.requests.paths().filter((path) => /^\/api\/(v1|account)\//.test(path))).toEqual(
          [],
        );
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
    });
  });
}

/** How many replies of the backend's start with the long message's echo. */
const countSaid = (state: { messages: { role: string; parts: unknown[] }[] }) =>
  state.messages.filter(
    (message) =>
      message.role === "assistant" &&
      JSON.stringify(message.parts).includes("You said: Please repeat this, slowly."),
  ).length;
