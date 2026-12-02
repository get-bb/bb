// Do Code's web app on its real backend, in bb next's frame, in Chromium, Firefox and WebKit: a
// real platform started by the platform's own test harness, with the real Do Code app
// (`bb-next/apps/do-code`, its build as the frontend), the echo model and a scratch HOME. Ada
// signs up and invites Bea; one thread is worked in by both, end to end, live; the backend goes
// away in the middle of a reply and comes back. Throughout: no console error, no uncaught error,
// no request to an old address, no read of browser storage. `pnpm --filter @do-code/web
// test:frame` (it builds the app first); screenshots with BB_NEXT_WEB_SHOTS=1 (Chromium) to
// /tmp/bbn-join-*.png.
import type {
  Browser,
  BrowserContext,
  ConsoleMessage,
  Frame,
  Locator,
  Page,
} from "playwright-core";
import { afterAll, describe, expect, test } from "vite-plus/test";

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

/**
 * One port of this checkout's (20290 to 20299 are this work's; inbox.test.ts has 20290), and the
 * backend takes the next free one above it.
 */
const port = Number(process.env["DO_CODE_JOIN_PORT"] ?? 20292);
const shots = process.env["BB_NEXT_WEB_SHOTS"] === "1";
const TOOL = '/tool bash {"command":"echo hi"}';
/** What the echo model writes after every answer. */
const TRAILER = "(No OPENROUTER_API_KEY is configured";

/** Counts every read of the browser's storage in the app's frame (as inbox.test.ts). */
const watchStorage = () => {
  const reads: string[] = [];
  (globalThis as { __storageReads?: string[] }).__storageReads = reads;
  for (const name of ["localStorage", "sessionStorage", "indexedDB"] as const) {
    const owner = name === "indexedDB" ? globalThis : Window.prototype;
    const described = Object.getOwnPropertyDescriptor(owner, name);
    if (described?.get === undefined) continue;
    const get = described.get;
    Object.defineProperty(window, name, {
      configurable: true,
      get() {
        reads.push(name);
        return get.call(this);
      },
    });
  }
};

/** One person's browser: their page, and what it said and asked for. */
type Someone = {
  context: BrowserContext;
  page: Page;
  errors: string[];
  requests: string[];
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
const send = async (one: Someone, text: string) => {
  await composer(one).fill(text);
  await one.page.keyboard.press("Enter");
};
/** The thread is at rest: nothing to stop. */
const idle = async (one: Someone, timeout = 30_000) => {
  await app(one).getByRole("button", { name: "Stop generation" }).waitFor({
    state: "detached",
    timeout,
  });
};
/**
 * Wait until the page has asked for nothing for a while: a document left in the middle of an
 * idle fetch reports it as an error in Firefox and WebKit, which is the test's doing.
 */
const quiet = async (one: Someone) => {
  let seen = -1;
  for (let tries = 0; tries < 40 && seen !== one.requests.length; tries++) {
    seen = one.requests.length;
    await one.page.waitForTimeout(1_000);
  }
};

afterAll(cleanUp);

for (const engine of engines) {
  describe(engine, () => {
    let platform: Running;
    let browser: Browser;
    let ada: Someone;
    let bea: Someone;
    let threadAddress = "";
    /** How many times Ada's first message shows on its thread's page (timeline and title). */
    let said = 0;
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
      await one.page.screenshot({ path: `/tmp/bbn-join-${name}.png` });
    };
    const someone = async (): Promise<Someone> => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await context.addInitScript(watchStorage);
      const page = await context.newPage();
      const one: Someone = { context, page, errors: [], requests: [] };
      // Each with the test it came in.
      const during = () => expect.getState().currentTestName?.split(" > ").at(-1) ?? "";
      page.on("console", (message: ConsoleMessage) => {
        if (message.type() === "error")
          one.errors.push(`console: ${message.text()} (${message.location().url}) in ${during()}`);
      });
      page.on("pageerror", (error) => one.errors.push(`uncaught: ${error.message} in ${during()}`));
      page.on("request", (request) => one.requests.push(new URL(request.url()).pathname));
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
      platform = await startPlatform({
        apps: appsDir(doCodeApp),
        port,
        env: {
          // The echo model, whatever this machine's environment holds, writing at a pace a
          // reply can be caught in the middle of.
          OPENROUTER_API_KEY: "",
          DOCODE_ECHO_TOKENS_PER_SECOND: "300",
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

    test("Ada invites Bea to write; Bea's message and its reply reach Ada live", async () => {
      // Do Code: a thread's owner, and whom they invite, write in it; the rest read it.
      await app(ada).getByRole("button", { name: "Share" }).click();
      await app(ada).locator("[data-people-add='Bea']").click();
      await app(ada).locator("[data-people-collaborator='Bea']").waitFor();
      await ada.page.keyboard.press("Escape");
      await composer(bea).waitFor({ timeout: 30_000 });
      await send(bea, "Hello from Bea");
      await showsTimes(ada, "You said: Hello from Bea", 1);
      await idle(ada);
      await showsTimes(bea, "You said: Hello from Bea", 1);
    });

    test("a reload on the thread's address comes back to it, whole", async () => {
      await quiet(ada);
      await ada.page.reload();
      await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
      await showsTimes(ada, "You said: Hello from Bea", 1);
      await showsTimes(ada, "The tool returned:", 1);
      await showsTimes(ada, TOOL, said);
      expect(ada.page.url()).toBe(threadAddress);
      await idle(ada);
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
        await app(ada).locator("[data-sidebar-person]").waitFor();
        await ada.page.mouse.move(200, 400);
        await shot(ada, "9-phone-drawer");
        // Back to the wide screen, from the thread's address.
        await quiet(ada);
        await ada.page.setViewportSize({ width: 1440, height: 900 });
        await ada.page.goto(threadAddress);
        await app(ada).getByText("Ran 1 command").waitFor({ timeout: 30_000 });
        await idle(ada);
      }
    });

    test("the backend goes away in the middle of a reply: both say so, then the reply is finished once", async () => {
      // Long enough (about 15 s of reply) that it is still being written when the backend stops.
      const text = `Please repeat this, slowly. ${"Every word of it comes back. ".repeat(600)}The end.`;
      await send(ada, text);
      await showsTimes(ada, "You said: Please repeat this, slowly.", 1);
      await showsTimes(bea, "You said: Please repeat this, slowly.", 1);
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

    test("a second message while the first is answered is taken, once; stop stops", async () => {
      // Long enough (about ten seconds of reply) that the second message comes while it is written.
      await send(ada, `Say it back. ${"Word after word comes back. ".repeat(400)}`);
      await showsTimes(ada, "You said: Say it back.", 1);
      await send(ada, "And one more thing");
      await showsTimes(ada, "You said: And one more thing", 1, 60_000);
      await idle(ada, 60_000);
      // Long enough (about half a minute of reply) to be stopped in the middle.
      await send(ada, `Say it again. ${"Word after word comes back. ".repeat(1200)}`);
      await showsTimes(ada, "You said: Say it again.", 1);
      // The run is interrupted: the composer offers to resume it. (Its "Run interrupted" line is
      // at the foot of the timeline, which WebKit may leave scrolled above it.)
      await pressUntil(
        app(ada).getByRole("button", { name: "Stop generation" }),
        app(ada).getByRole("button", { name: "Resume thread" }),
      );
      await idle(ada);
    });

    test("Ada, the workspace's owner, stops a run in Bea's thread, which she may only read", async () => {
      await app(bea).getByTestId("sidebar-new-thread").click();
      await app(bea).getByText("What should we work on?").waitFor();
      await send(bea, `Bea asks. ${"Word after word comes back. ".repeat(1200)}`);
      await expect
        .poll(() => new URL(bea.page.url()).pathname, { timeout: 30_000 })
        .toMatch(/^\/a\/do-code\/[0-9a-f-]{36}$/);
      await showsTimes(bea, "You said: Bea asks.", 1);
      await quiet(ada);
      await ada.page.goto(bea.page.url());
      await app(ada).locator("[data-people-read-only]").waitFor({ timeout: 30_000 });
      await app(ada).locator("[data-people-stop]").waitFor({ timeout: 30_000 });
      await shot(ada, "8-owner-stop");
      // Stopped, with what was waiting held: Bea is offered to resume it.
      await pressUntil(
        app(ada).locator("[data-people-stop]"),
        app(bea).getByRole("button", { name: "Resume thread" }),
      );
      await app(ada).locator("[data-people-stop]").waitFor({ state: "detached" });
      await idle(bea);
    });

    test("the Inbox, and a settings page that is not served yet", async () => {
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/`);
      await app(ada).getByText("What should we work on?").waitFor({ timeout: 30_000 });
      await app(ada).locator("[data-thread-item]").nth(1).waitFor();
      await shot(ada, "1-inbox");
      await quiet(ada);
      await ada.page.goto(`${platform.url}/a/do-code/settings/credentials`);
      await app(ada).getByText("This is not available here yet.").first().waitFor({
        timeout: 30_000,
      });
      await shot(ada, "7-settings-not-yet");
      await quiet(ada);
    });

    test("said no error, asked no old address, read no storage", async () => {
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
        expect(one.requests.filter((path) => /^\/api\/(v1|account)\//.test(path))).toEqual([]);
        const reads = await appFrame(one).evaluate(
          () => (globalThis as { __storageReads?: string[] }).__storageReads ?? ["(no watcher)"],
        );
        expect(reads).toEqual([]);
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
