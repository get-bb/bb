/**
 * A frame's last calls and its called-off ones, in each engine (docs/app-page.md, "Calls"): a
 * call made with `keepalive` reaches its backend though its page is closed or its frame removed
 * at once, and one called off by its signal rejects as an abort. The page is the parting
 * fixture's, app-kit's own `connect` built with vite before the tests.
 *
 * The platform is stopped (SIGSTOP) while the page goes, so nothing of the call can have been
 * answered before: a frame's call from its opaque origin with a token is preflighted, and
 * without keepalive Chromium and WebKit drop it with the page, before even the preflight is
 * answered.
 */
import { build } from "vite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { engines, launch } from "./browsers.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  frameCall,
  Person,
  type Running,
  startPlatform,
} from "./platform.ts";

afterAll(cleanUp);

const parting = fixture("apps", "parting");

beforeAll(async () => {
  await build({
    root: parting,
    base: "/apps/parting/",
    configFile: false,
    logLevel: "silent",
    build: { outDir: "dist", emptyOutDir: true, target: "esnext" },
  });
}, 60_000);

/** Runs `then` with the platform stopped, so that nothing is answered meanwhile. */
const whileStopped = async (platform: Running, then: () => Promise<void>) => {
  process.kill(platform.child.pid!, "SIGSTOP");
  try {
    await then();
  } finally {
    process.kill(platform.child.pid!, "SIGCONT");
  }
};

test.each(engines)(
  "%s: a keepalive call leaves with its page, and one called off rejects as an abort",
  async (engine) => {
    const platform = await startPlatform({ apps: appsDir(parting) });
    await platform.waitFor(/\[parting\] ready/);
    const browser = await launch(engine);
    try {
      const context = await browser.newContext();
      const setup = await context.newPage();
      await setup.goto(`${platform.url}/setup/${platform.setupToken}`);
      await setup.getByLabel("Name").fill("Ada");
      await setup.getByLabel("Email").fill("ada@example.com");
      await setup.getByLabel("Password").fill("correct horse");
      await setup.getByRole("button", { name: "Create account" }).click();
      await setup.getByRole("navigation", { name: "Apps" }).waitFor();

      const ada = new Person(platform.url);
      await ada.signIn("ada@example.com");
      const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id;
      const token = await ada.frameToken("parting");
      const ask = (operation: string) =>
        frameCall(
          platform.url,
          token,
          `/api/w/${workspace}/test.bb.parting/${operation}`,
        );
      const notes = async () => (await ask("notes")).body.notes as string[];

      /** A tab with the parting page, and its frame once app-kit has connected. */
      const open = async () => {
        const page = await context.newPage();
        await page.goto(`${platform.url}/a/parting`);
        await page
          .frameLocator("iframe.app-frame")
          .getByText("Ready.")
          .waitFor();
        return {
          page,
          frame: page.frames().find((f) => f.url().includes("/apps/parting/"))!,
        };
      };
      /** Starts a keepalive call of `note` and returns once its request has been made. */
      const leave = (
        frame: Awaited<ReturnType<typeof open>>["frame"],
        text: string,
      ) =>
        frame.evaluate((text) => {
          const kit = (window as any).parting;
          void kit
            .call("note", { text }, { keepalive: true })
            .catch(() => undefined);
          // The call's fetch is made within the promises of this turn.
          return new Promise((resolve) => setTimeout(resolve, 0));
        }, text);

      // The tab closed at once.
      const closing = await open();
      await whileStopped(platform, async () => {
        await leave(closing.frame, "the tab closed");
        await closing.page.close();
      });
      await expect
        .poll(notes, { timeout: 10_000 })
        .toContain("the tab closed (14)");

      // The frame removed from the shell at once.
      const removing = await open();
      await whileStopped(platform, async () => {
        await leave(removing.frame, "the frame removed");
        await removing.page.evaluate(() =>
          document.querySelector("iframe.app-frame")!.remove(),
        );
      });
      await expect
        .poll(notes, { timeout: 10_000 })
        .toContain("the frame removed (17)");
      await removing.page.close();

      const { page, frame } = await open();
      // Over the browser's keepalive limit: refused, and sent again without it.
      expect(
        await frame.evaluate(async () => {
          const kit = (window as any).parting;
          const call = (text: string) =>
            kit.call("note", { text }, { keepalive: true });
          await call("a".repeat(70_000));
          // Two that fit alone, not together.
          await Promise.all([
            call("b".repeat(40_000)),
            call("c".repeat(40_000)),
          ]);
          return "answered";
        }),
      ).toBe("answered");
      expect(await notes()).toEqual(
        expect.arrayContaining([
          `${"a".repeat(20)} (70000)`,
          `${"b".repeat(20)} (40000)`,
          `${"c".repeat(20)} (40000)`,
        ]),
      );

      // Called off before its answer: the caller's abort, not Unavailable.
      expect(
        await frame.evaluate(async () => {
          const kit = (window as any).parting;
          const caller = new AbortController();
          const held = kit.call("hold", {}, { signal: caller.signal }).then(
            () => "answered",
            (error: unknown) =>
              error === caller.signal.reason
                ? `${(error as Error).name}`
                : String(error),
          );
          // Once its request has been made.
          await new Promise((resolve) => setTimeout(resolve, 0));
          caller.abort();
          return held;
        }),
      ).toBe("AbortError");
      await ask("release");
      await page.close();
    } finally {
      await browser.close();
    }
  },
  120_000,
);
