import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { agentsApp, echoEnv, requestId, seedThread } from "../../agents/test/helpers.ts";
import { engines, launch } from "../../../platform/test/browsers.ts";
import { isOpen, openEvents } from "../../../platform/test/events.ts";
import {
  appsDir,
  cleanUp,
  frameCall,
  restartPort,
  startPlatform,
  tempDir,
  type Running,
} from "../../../platform/test/platform.ts";
import type { Message } from "../src/api.ts";

const uiApp = fileURLToPath(new URL("..", import.meta.url));
const rail = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Apps" }).getByRole("link", { name, exact: true });
const ui = (page: Page) => page.frameLocator("iframe[title=Agents]");
const pathOf = (page: Page) => new URL(page.url()).pathname;
const listPath = "/a/agents-ui/";
const heading = (page: Page) =>
  ui(page).getByRole("region", { name: "Thread", exact: true }).getByRole("heading");
const rows = (page: Page) => ui(page).locator("article[data-seq]");
const reconnecting = (page: Page) => ui(page).getByText("Reconnecting…", { exact: true });
const documents = (page: Page) =>
  Promise.all([
    page.evaluate(() => performance.timeOrigin),
    ui(page)
      .locator("html")
      .evaluate(() => performance.timeOrigin),
  ]);
const platformError = (status: number, name: string, message: string) => ({
  status,
  headers: { "access-control-allow-origin": "*" },
  json: { error: { name, message, from: "platform" } },
});

const signUp = async (page: Page, url: string, name: string) => {
  await page.goto(url);
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email").fill(`${name.toLowerCase()}@example.com`);
  await page.getByLabel("Password").fill("correct horse");
  await page.getByRole("button", { name: "Create account" }).click();
  await rail(page, "Agents").waitFor();
};

const credentials = (page: Page) =>
  page.evaluate(async () => {
    const me = await (await fetch("/shell/me")).json();
    const token = await (
      await fetch("/shell/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"app":"agents-ui"}',
      })
    ).json();
    return { ws: me.workspace.id as string, token: token.token as string };
  });

const hangingAgentsApp = () => {
  const dir = join(tempDir("hanging-model"), "agents");
  const wrapper = fileURLToPath(new URL("./fixtures/hanging-agents.ts", import.meta.url));
  mkdirSync(dir);
  copyFileSync(join(agentsApp, "api.json"), join(dir, "api.json"));
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      id: "agents",
      name: "Agents",
      api: "api.json",
      backend: { start: `node ${JSON.stringify(wrapper)}` },
    }),
  );
  return dir;
};

const cutAfterChanged = (page: Page) =>
  page.addInitScript(() => {
    const fetchReal = window.fetch.bind(window);
    let opened = false;
    window.fetch = async (url, init) => {
      const response = await fetchReal(url, init);
      if (
        opened ||
        typeof url !== "string" ||
        !url.endsWith("/events") ||
        !response.ok ||
        !response.body
      )
        return response;
      opened = true;
      let buffer = "";
      const stream = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(
          new TransformStream<string, string>({
            transform(chunk, out) {
              buffer += chunk;
              const frames = buffer.split("\n\n");
              buffer = frames.pop()!;
              for (const frame of frames) {
                if (
                  frame.startsWith("data: ") &&
                  JSON.parse(frame.slice(6)).event?.type === "changed"
                ) {
                  out.terminate();
                  break;
                }
                out.enqueue(frame + "\n\n");
              }
            },
          }),
        )
        .pipeThrough(new TextEncoderStream());
      return new Response(stream, { status: response.status, headers: response.headers });
    };
  });

afterAll(cleanUp);

for (const engine of engines) {
  describe(engine, () => {
    let browser: Browser;
    let platform: Running;
    let ada: Page;
    let owner: Awaited<ReturnType<typeof credentials>>;
    const call = (op: string, input: unknown) =>
      frameCall(platform.url, owner.token, `/api/w/${owner.ws}/app.bb.agents/${op}`, input);
    const shot = async (page: Page, name: string, followup = false) => {
      const flag = followup ? "BB_NEXT_UI_FOLLOWUP_SHOTS" : "BB_NEXT_UI_SHOTS";
      if (engine === "chromium" && process.env[flag] === "1") {
        await page.screenshot({ path: `/tmp/${followup ? "bbn6b" : "bbn6"}-${name}.png` });
      }
    };

    const platformShot = async (page: Page, name: string) => {
      if (engine === "chromium" && process.env["BB_NEXT_UI_PLATFORM_SHOTS"] === "1") {
        await page.screenshot({ path: `/tmp/bbn6c-${name}.png` });
      }
    };

    beforeAll(async () => {
      platform = await startPlatform({ apps: appsDir(agentsApp, uiApp), env: echoEnv });
      await platform.waitFor(/\[agents\] ready/);
      browser = await launch(engine);
      ada = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
      await signUp(ada, `${platform.url}/setup/${platform.setupToken}`, "Ada");
      owner = await credentials(ada);
      expect(owner.token).toBeTruthy();
    });
    afterAll(async () => {
      await browser?.close();
      await platform?.stop();
    });

    test("invite, see a thread appear and stream live, reply as a second member, and remove access", async () => {
      await ada.getByRole("button", { name: "Create an invitation link" }).click();
      const link = await ada.getByLabel("Invitation link").inputValue();
      const bea = await (
        await browser.newContext({ viewport: { width: 1200, height: 800 } })
      ).newPage();
      try {
        await signUp(bea, link, "Bea");
        const member = await credentials(bea);
        const session = await openEvents(platform.port, member.ws, member.token);
        if (!isOpen(session))
          throw new Error(`Couldn’t open observation stream: ${session.status}`);
        try {
          await Promise.all([rail(ada, "Agents").click(), rail(bea, "Agents").click()]);
          await ui(bea).getByText("No threads yet.").waitFor();
          await ui(ada).getByRole("button", { name: "New thread" }).click();
          const intro = "Planning the first release";
          const secondLine =
            "Let’s agree on what needs to be ready before we share the preview. I’d start with a short checklist for the first run: sign in, invite someone, and make sure both people can pick up the same conversation. After that, we can split up the release notes and the demo.";
          const input = ui(ada).getByRole("textbox", { name: "Message" });
          await input.fill(intro);
          await input.press("End");
          await input.press("Shift+Enter");
          expect(await input.inputValue()).toBe(`${intro}\n`);
          await input.fill(`${intro}\n${secondLine}`);
          await input.press("Enter");
          const discovered = ui(bea).getByRole("link", { name: new RegExp(intro) });
          await discovered.waitFor();
          await discovered.getByText("Working").waitFor();
          await shot(bea, "1-list");
          await discovered.click();
          const writing = ui(bea).locator('article.agent[data-state="writing"] .message-text');
          await writing.getByText(/You said:/).waitFor();
          const partial = await writing.textContent();
          expect(partial!.length).toBeLessThan(9 + intro.length + 1 + secondLine.length);
          await shot(bea, "2-thread-writing");
          await expect
            .poll(() => ui(bea).locator("article.agent[data-state=done]").count(), {
              timeout: 15_000,
            })
            .toBe(1);
          const followUp = "I’ll write the release notes.";
          await ui(bea).getByRole("textbox", { name: "Message" }).fill(followUp);
          await ui(bea).getByRole("button", { name: "Send", exact: true }).click();
          for (const page of [ada, bea]) {
            const first = rows(page).filter({ hasText: secondLine });
            await first.filter({ hasText: "Ada" }).waitFor();
            await rows(page).filter({ hasText: followUp }).filter({ hasText: "Bea" }).waitFor();
            await rows(page)
              .filter({ hasText: `You said: ${followUp}` })
              .filter({ hasText: "Agent" })
              .waitFor();
          }
          await shot(bea, "3-two-people");
          if (engine === "chromium" && process.env["BB_NEXT_UI_PLATFORM_SHOTS"] === "1") {
            await ui(bea)
              .locator('article.agent[data-state="done"]')
              .getByText(`You said: ${followUp}`, { exact: true })
              .waitFor();
            await bea.emulateMedia({ colorScheme: "light" });
            await platformShot(bea, "1-wide-light");
            await bea.emulateMedia({ colorScheme: "dark" });
            await platformShot(bea, "2-wide-dark");
          }
          const id = pathOf(bea).split("/").at(-1);
          const signedOut = bea.waitForEvent(
            "console",
            (message) => message.text() === "Agents showed sign-out",
          );
          await ui(bea)
            .locator("body")
            .evaluate((body) => {
              new MutationObserver(() => {
                if (body.querySelector('[role="status"]')?.textContent === "You’re signed out.") {
                  console.info("Agents showed sign-out");
                }
              }).observe(body, { childList: true, subtree: true });
            });
          await rail(ada, "Members").click();
          await ada.getByRole("button", { name: "Remove Bea" }).click();
          await bea.getByRole("heading", { name: "Sign in" }).waitFor();
          await signedOut;
          await session.waitFor((messages) =>
            messages.some(
              ({ type, error }) => type === "closed" && error?.name === "Unauthenticated",
            ),
          );
          await session.whenEnded;
          const denied = await frameCall(
            platform.url,
            member.token,
            `/api/w/${member.ws}/app.bb.agents/threads.get`,
            { thread: id },
          );
          expect(denied.status).toBe(401);
          expect(denied.body.error.name).toBe("Unauthenticated");
        } finally {
          session.close();
        }
      } finally {
        await bea.context().close();
      }
    });

    test("opens a 5,000-message thread with only its last 50 and preserves the scroll anchor on prepend", async () => {
      const thread = await call("threads.create", {
        title: "Long conversation",
        requestId: requestId(),
      });
      expect(thread.status).toBe(200);
      seedThread(platform, thread.body.id, 5000);
      const reads: { before?: number; limit?: number; count: number }[] = [];
      const record = async (response: import("playwright-core").Response) => {
        if (!response.url().endsWith("/messages.list") || response.request().method() !== "POST")
          return;
        const { before, limit } = response.request().postDataJSON();
        const { messages } = await response.json();
        reads.push({ before, limit, count: messages.length });
      };
      ada.on("response", record);
      try {
        await ada.goto(`${platform.url}${listPath}t/${thread.body.id}`);
        await rows(ada).last().getByText("You said: Message 4999", { exact: true }).waitFor();
        await expect.poll(() => reads.length).toBe(1);
        expect(reads).toEqual([{ limit: 50, before: undefined, count: 50 }]);
        expect(await rows(ada).first().getAttribute("data-seq")).toBe("4951");
        const pane = ui(ada).getByLabel("Transcript", { exact: true });
        const oldFirst = ui(ada).locator('[data-seq="4951"]');
        expect(
          await pane.evaluate((node) =>
            Math.abs(node.scrollHeight - node.scrollTop - node.clientHeight),
          ),
        ).toBeLessThan(2);
        // Hold only the second response so we can record the exact visual anchor before prepend.
        let release!: () => void;
        const gate = new Promise<void>((done) => {
          release = done;
        });
        await ada.route("**/messages.list", async (route) => {
          if (route.request().postDataJSON()?.before === 4951) await gate;
          await route.continue();
        });
        try {
          await pane.evaluate((node) => {
            node.scrollTop = 1;
          });
          const top = (await oldFirst.boundingBox())!.y;
          release();
          await expect.poll(() => rows(ada).count()).toBe(100);
          expect(Math.abs((await oldFirst.boundingBox())!.y - top)).toBeLessThan(2);
          expect(await rows(ada).first().getAttribute("data-seq")).toBe("4901");
          await expect.poll(() => reads.length).toBe(2);
          expect(reads[1]).toEqual({ limit: 50, before: 4951, count: 50 });
          await shot(ada, "4-long-thread");
        } finally {
          release();
          await ada.unroute("**/messages.list");
        }
      } finally {
        ada.off("response", record);
      }
    });

    test("refuses the first send, shows the pending message, and retries exactly once with the same ID", async () => {
      await ada.goto(`${platform.url}${listPath}`);
      await ui(ada).getByRole("button", { name: "New thread" }).click();
      const sends: { requestId: string; thread: string }[] = [];
      let release!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      await ada.route("**/messages.send", async (route) => {
        sends.push(route.request().postDataJSON());
        if (sends.length === 1) {
          await gate;
          await route.fulfill({
            status: 403,
            headers: { "access-control-allow-origin": "*" },
            json: {
              error: { name: "Forbidden", from: "platform", message: "This send was refused." },
            },
          });
        } else await route.continue();
      });
      try {
        const text = "One copy, please.";
        await ui(ada).getByRole("textbox", { name: "Message" }).fill(text);
        await ui(ada).getByRole("textbox", { name: "Message" }).press("Enter");
        await ui(ada)
          .locator('article[data-state="pending"]')
          .getByText(text, { exact: true })
          .waitFor();
        release();
        await ui(ada).getByRole("alert").getByText("This send was refused.").waitFor();
        await ui(ada).getByRole("button", { name: "Retry send" }).click();
        await rows(ada).getByText(text, { exact: true }).waitFor();
        await ui(ada).getByRole("button", { name: "Send", exact: true }).waitFor();
        expect(sends).toHaveLength(2);
        expect(sends[1]).toEqual(sends[0]);
        expect(sends[0]!.requestId).toMatch(/^[0-9a-f]{32}$/);
        const page = await call("messages.list", { thread: sends[0]!.thread });
        expect(page.status).toBe(200);
        expect(
          (page.body.messages as Message[])
            .filter((message) => message.author.kind === "member")
            .map(({ text }) => text),
        ).toEqual([text]);
      } finally {
        release();
        await ada.unroute("**/messages.send");
      }
    });

    test("settles a send from its live row when the accepted HTTP answer is lost", async () => {
      const text = "This message arrived even though the answer was lost.";
      const created = await call("threads.create", {
        title: "Lost answer",
        requestId: requestId(),
      });
      expect(created.status).toBe(200);
      await ada.goto(`${platform.url}${listPath}t/${created.body.id}`);
      const send = ui(ada).getByRole("button", { name: "Send", exact: true });
      const transcript = ui(ada).getByRole("region", { name: "Transcript" });
      let release!: () => void;
      const holdAnswer = new Promise<void>((done) => {
        release = done;
      });
      let acceptedStatus: number | undefined;
      const sends: string[] = [];
      await ada.route("**/messages.send", async (route) => {
        sends.push(route.request().postDataJSON().requestId);
        const accepted = await route.fetch();
        acceptedStatus = accepted.status();
        await holdAnswer;
        await route.abort("failed");
      });
      try {
        await ui(ada).getByRole("textbox", { name: "Message" }).fill(text);
        await send.click();
        // The live row alone must replace the optimistic row while HTTP is held.
        await rows(ada).filter({ hasText: "Ada" }).getByText(text, { exact: true }).waitFor();
        expect(await transcript.getByText(text, { exact: true }).count()).toBe(1);
        expect(await transcript.getByText("Sending…").count()).toBe(0);
        const lost = ada.waitForEvent("requestfailed", (request) =>
          request.url().endsWith("/messages.send"),
        );
        release();
        await lost;
        expect(acceptedStatus).toBe(200);
        await rows(ada).getByText(`You said: ${text}`, { exact: true }).waitFor();
        expect(await transcript.getByText(text, { exact: true }).count()).toBe(1);
        expect(await ui(ada).getByRole("button", { name: "Retry send" }).count()).toBe(0);
        expect(await transcript.getByRole("alert").count()).toBe(0);
        const input = ui(ada).getByRole("textbox", { name: "Message" });
        await input.fill("Another message");
        expect(await send.isEnabled()).toBe(true);
        await input.clear();
        const page = await call("messages.list", { thread: created.body.id });
        expect(page.status).toBe(200);
        const memberRows = (page.body.messages as Message[]).filter(
          (message) => message.author.kind === "member",
        );
        expect(memberRows.map((message) => message.requestId)).toEqual(sends);
        expect(sends).toHaveLength(1);
        await shot(ada, "2-lost-answer", true);
      } finally {
        release();
        await ada.unroute("**/messages.send");
      }
    });

    test("shows a failed reply in words and lets the next reply finish", async () => {
      const failing = await startPlatform({
        apps: appsDir(hangingAgentsApp(), uiApp),
        env: { ...echoEnv, BB_AGENTS_IDLE_MS: "600" },
      });
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      try {
        await failing.waitFor(/model hang\/hang/);
        await failing.waitFor(/\[agents\] ready/);
        const page = await context.newPage();
        await signUp(page, `${failing.url}/setup/${failing.setupToken}`, "Ada");
        await rail(page, "Agents").click();
        await ui(page).getByRole("button", { name: "New thread" }).click();
        const input = ui(page).getByRole("textbox", { name: "Message" });
        await input.fill("Help me put together a short release checklist.");
        await input.press("Enter");
        const failed = ui(page).locator('article.agent[data-state="failed"]');
        const words = "The agent couldn’t finish this reply. You can send another message.";
        await failed.getByText(words, { exact: true }).waitFor();
        expect(await failed.locator(".message-text").textContent()).toBe("Answ");
        await input.fill("Let’s start with the invitation flow.");
        await input.press("Enter");
        await ui(page)
          .locator('article.agent[data-state="done"]')
          .getByText("Answered in full.", { exact: true })
          .waitFor();
        expect(await failed.getByText(words, { exact: true }).count()).toBe(1);
        await shot(page, "1-failed-reply", true);
      } finally {
        await context.close();
        await failing.stop();
      }
    });

    test("Back and Forward follow the thread route without reloading the shell or frame", async () => {
      const title = "Back to the list";
      const created = await call("threads.create", { title, requestId: requestId() });
      expect(created.status).toBe(200);
      const page = await ada.context().newPage();
      try {
        await page.goto(`${platform.url}${listPath}`);
        const link = ui(page).getByRole("link", { name: new RegExp(title) });
        await link.waitFor();
        const before = await documents(page);
        await link.click();
        const path = `${listPath}t/${created.body.id}`;
        await expect.poll(() => pathOf(page)).toBe(path);
        await heading(page).getByText(title, { exact: true }).waitFor();
        await page.goBack();
        await expect.poll(() => pathOf(page)).toBe(listPath);
        await ui(page).getByText("Pick a thread or start a conversation.").waitFor();
        await link.waitFor();
        expect(await documents(page)).toEqual(before);
        await page.goForward();
        await expect.poll(() => pathOf(page)).toBe(path);
        await heading(page).getByText(title, { exact: true }).waitFor();
        expect(await documents(page)).toEqual(before);
      } finally {
        await page.close();
      }
    });

    test("two open threads reconnect after a platform restart without reload", async () => {
      const apps = appsDir(agentsApp, uiApp);
      const env = { ...echoEnv, BB_NEXT_FRAME_TOKEN_SECONDS: "5" };
      let own = await startPlatform({ apps, env, port: restartPort });
      const { dataDir, port, url } = own;
      const ownerContext = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const memberContext = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      try {
        await own.waitFor(/\[agents\] ready/);
        const ownerPage = await ownerContext.newPage();
        await signUp(ownerPage, `${url}/setup/${own.setupToken}`, "Ada");
        await ownerPage.getByRole("button", { name: "Create an invitation link" }).click();
        const memberPage = await memberContext.newPage();
        await signUp(memberPage, await ownerPage.getByLabel("Invitation link").inputValue(), "Bea");
        const auth = await credentials(ownerPage);
        const created = await frameCall(
          url,
          auth.token,
          `/api/w/${auth.ws}/app.bb.agents/threads.create`,
          {
            title: "Picking up where we left off",
            requestId: requestId(),
          },
        );
        expect(created.status).toBe(200);
        const pages = [ownerPage, memberPage];
        for (const page of pages) {
          await page.goto(`${url}${listPath}t/${created.body.id}`);
          await ui(page).getByRole("textbox", { name: "Message" }).waitFor();
          await reconnecting(page).waitFor({ state: "hidden" });
        }
        const before = await Promise.all(pages.map(documents));
        const send = async (page: Page, text: string) => {
          const input = ui(page).getByRole("textbox", { name: "Message" });
          await input.fill(text);
          await input.press("Enter");
        };
        const interrupted = [
          "The rollout checklist:",
          "1. Try the invitation link as a new member. Confirm the signed-in workspace shows the right apps and opens the first thread.",
          "2. Send a message from a second browser. Check that the other person can read the message and see the reply as it is written.",
          "3. Restart the workspace while both people have it open. Make sure their conversation carries on without refreshing the page.",
          "4. Read the release notes together, then give the preview link to the next group and leave time for their feedback.",
        ].join("\n");
        await send(ownerPage, interrupted);
        const writing = ui(memberPage)
          .locator('article.agent[data-state="writing"]')
          .filter({ hasText: "You said:" });
        await writing.waitFor();
        const sequence = await writing.getAttribute("data-seq");
        expect(sequence).toBeTruthy();
        await own.stop("SIGKILL");

        // As in the platform tests, keep the restart port reserved while dropping connections.
        const down = createServer((socket) => socket.destroy());
        await new Promise<void>((resolve, reject) =>
          down.once("error", reject).listen(port, "127.0.0.1", resolve),
        );
        const followUp = "The workspace is back. Let’s finish the checklist.";
        try {
          await Promise.all(pages.map((page) => reconnecting(page).waitFor()));
          await platformShot(memberPage, "5-reconnecting");
          await send(ownerPage, followUp);
          await ui(ownerPage)
            .getByText("Couldn’t reach the platform. Try again when it reconnects.")
            .waitFor();
          expect(await rows(memberPage).getByText(followUp, { exact: true }).count()).toBe(0);
        } finally {
          await new Promise<void>((resolve) => down.close(() => resolve()));
        }
        own = await startPlatform({ apps, env, dataDir, port });
        await own.waitFor(/\[agents\] ready/);
        for (const page of pages) {
          await reconnecting(page).waitFor({ state: "hidden" });
          const complete = ui(page).locator(
            `article.agent[data-seq="${sequence}"][data-state="done"]`,
          );
          await complete
            .getByText(`You said: ${interrupted}`, { exact: true })
            .waitFor({ timeout: 35_000 });
        }
        await ui(ownerPage).getByRole("button", { name: "Retry send" }).click();
        for (const page of pages) {
          await rows(page).getByText(followUp, { exact: true }).waitFor();
          await ui(page)
            .locator('article.agent[data-state="done"]')
            .getByText(`You said: ${followUp}`, { exact: true })
            .waitFor();
          expect(await rows(page).getByText(followUp, { exact: true }).count()).toBe(1);
        }
        expect(await Promise.all(pages.map(documents))).toEqual(before);
      } finally {
        await own.stop();
        await ownerContext.close();
        await memberContext.close();
      }
    });

    test("a phone shows the top rail and keeps the composer reachable in light and dark", async () => {
      const title = "On the phone";
      const created = await call("threads.create", { title, requestId: requestId() });
      expect(created.status).toBe(200);
      const phone = await (
        await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" })
      ).newPage();
      try {
        await phone.goto(`${platform.url}${listPath}`);
        await phone.getByLabel("Email").fill("ada@example.com");
        await phone.getByLabel("Password").fill("correct horse");
        await phone.getByRole("button", { name: "Sign in", exact: true }).click();
        const link = ui(phone).getByRole("link", { name: new RegExp(title) });
        await link.click();
        await expect.poll(() => pathOf(phone)).toBe(`${listPath}t/${created.body.id}`);
        await heading(phone).getByText(title, { exact: true }).waitFor();
        expect(
          await ui(phone).getByRole("heading", { name: "Threads", exact: true }).isVisible(),
        ).toBe(false);
        const input = ui(phone).getByRole("textbox", { name: "Message" });
        const send = ui(phone).getByRole("button", { name: "Send", exact: true });
        await input.fill("Hello from my phone.");
        await send.click();
        await ui(phone)
          .locator('article.agent[data-state="done"]')
          .getByText("You said: Hello from my phone.", { exact: true })
          .waitFor();
        for (const [scheme, shotName] of [
          ["light", "3-phone-light"],
          ["dark", "4-phone-dark"],
        ] as const) {
          await phone.emulateMedia({ colorScheme: scheme });
          const nav = (await phone.getByRole("navigation", { name: "Apps" }).boundingBox())!;
          const frame = (await phone.locator("iframe[title=Agents]").boundingBox())!;
          expect(nav.width).toBeGreaterThan(370);
          expect(nav.y + nav.height).toBeLessThanOrEqual(frame.y + 1);
          expect(
            Math.abs(
              (await rail(phone, "Agents").boundingBox())!.y -
                (await rail(phone, "Members").boundingBox())!.y,
            ),
          ).toBeLessThan(2);
          for (const control of [input, send]) {
            const box = (await control.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(390);
            expect(box.y).toBeGreaterThan(frame.y);
            expect(box.y + box.height).toBeLessThanOrEqual(844);
          }
          expect(
            await phone.locator("html").evaluate((root) => root.scrollWidth <= root.clientWidth),
          ).toBe(true);
          expect(
            await ui(phone)
              .locator("html")
              .evaluate((root) => root.scrollWidth <= root.clientWidth),
          ).toBe(true);
          await platformShot(phone, shotName);
        }
        // Just under the shell breakpoint, the app should still be in one-pane mode.
        await phone.setViewportSize({ width: 699, height: 844 });
        expect(
          await ui(phone).getByRole("complementary", { name: "Thread list" }).isVisible(),
        ).toBe(false);
        expect(await input.isVisible()).toBe(true);
        await phone.setViewportSize({ width: 390, height: 844 });
        await shot(phone, "5-phone");
        await phone.reload();
        await heading(phone).getByText(title, { exact: true }).waitFor();
        await expect.poll(() => phone.title()).toBe(`${title} | Agents`);
        await ui(phone).getByRole("button", { name: "← Threads" }).click();
        await link.waitFor();
        expect(await heading(phone).isVisible()).toBe(false);
      } finally {
        await phone.context().close();
      }
    });

    test("repairs a cut event, a revision gap, and missing message events with one-row reads", async () => {
      for (const fault of ["cut", "gap", "no-start", "no-final"] as const) {
        const created = await call("threads.create", {
          title: `Repair ${fault}`,
          requestId: requestId(),
        });
        expect(created.status).toBe(200);
        const seeded = fault === "no-start" ? 60 : 0;
        if (seeded) seedThread(platform, created.body.id, seeded);
        const page = await ada.context().newPage();
        try {
          // Fault injection only on delivery to this one frame. All RPCs (including repairs),
          // the actual event connection, and the model still run against the real platform.
          await page.addInitScript((fault) => {
            const fetchReal = window.fetch.bind(window);
            window.fetch = async (url, init) => {
              const response = await fetchReal(url, init);
              if (
                typeof url !== "string" ||
                !url.endsWith("/events") ||
                !response.ok ||
                !response.body
              )
                return response;
              let buffer = "";
              let injectedOldDelta = false;
              const stream = response.body
                .pipeThrough(new TextDecoderStream())
                .pipeThrough(
                  new TransformStream<string, string>({
                    transform(chunk, out) {
                      buffer += chunk;
                      const frames = buffer.split("\n\n");
                      buffer = frames.pop()!;
                      for (const frame of frames) {
                        if (!frame.startsWith("data: ")) {
                          out.enqueue(frame + "\n\n");
                          continue;
                        }
                        const data = JSON.parse(frame.slice(6));
                        const event = data.event;
                        if (fault === "gap" && event?.type === "text" && event.rev === 3) continue;
                        if (fault === "no-start" && event?.type === "text" && !injectedOldDelta) {
                          injectedOldDelta = true;
                          // An old delta outside the loaded window should not be fetched.
                          out.enqueue(
                            `data: ${JSON.stringify({ ...data, event: { ...event, id: "outside-window", seq: 1 } })}\n\n`,
                          );
                        }
                        if (
                          fault === "no-start" &&
                          event?.type === "message" &&
                          event.message.author.kind === "agent" &&
                          event.message.state === "writing"
                        )
                          continue;
                        if (
                          event?.type === "message" &&
                          event.message.author.kind === "agent" &&
                          event.message.state === "done"
                        ) {
                          if (fault === "no-final") continue;
                          if (fault === "cut") {
                            event.cut = true;
                            event.message.text = "cut by test";
                          }
                        }
                        out.enqueue(`data: ${JSON.stringify(data)}\n\n`);
                      }
                    },
                  }),
                )
                .pipeThrough(new TextEncoderStream());
              return new Response(stream, { status: response.status, headers: response.headers });
            };
          }, fault);
          await page.goto(`${platform.url}${listPath}t/${created.body.id}`);
          const text = `Repair ${fault}. ${"This reply has enough pieces to stream. ".repeat(3).trim()}`;
          await ui(page).getByRole("textbox", { name: "Message" }).fill(text);
          const reads: { before?: number; limit?: number }[] = [];
          page.on("request", (request) => {
            if (request.url().endsWith("/messages.list") && request.method() === "POST") {
              reads.push(request.postDataJSON());
            }
          });
          const readOne = page.waitForRequest((request) => {
            if (!request.url().endsWith("/messages.list") || request.method() !== "POST")
              return false;
            const { thread, before, limit } = request.postDataJSON();
            return thread === created.body.id && before === seeded + 3 && limit === 1;
          });
          await ui(page).getByRole("button", { name: "Send", exact: true }).click();
          await readOne;
          await ui(page)
            .locator('article.agent[data-state="done"]')
            .getByText(`You said: ${text}`, { exact: true })
            .waitFor();
          if (seeded) {
            expect(reads.filter(({ before }) => before === 2)).toEqual([]);
            expect(reads.every(({ limit }) => limit === 1)).toBe(true);
          }
        } finally {
          await page.close();
        }
      }
    });

    test("pages the thread list on demand and reads it again after a lost live position", async () => {
      for (let i = 1; i <= 51; i++) {
        const created = await call("threads.create", {
          title: `Saved thread ${i}`,
          requestId: requestId(),
        });
        expect(created.status).toBe(200);
      }
      const page = await ada.context().newPage();
      try {
        await cutAfterChanged(page);
        let lost = false;
        let subscribes = 0;
        await page.route("**/subscribe", async (route) => {
          subscribes++;
          if (!lost && route.request().postDataJSON()?.from) {
            lost = true;
            await route.fulfill({
              status: 410,
              headers: { "access-control-allow-origin": "*" },
              json: {
                error: {
                  name: "PositionGone",
                  from: "platform",
                  message: "The old position is gone.",
                },
              },
            });
          } else await route.continue();
        });
        await page.goto(`${platform.url}${listPath}`);
        const items = ui(page)
          .getByRole("complementary", { name: "Thread list" })
          .getByRole("link");
        const more = ui(page).getByRole("button", { name: "More threads" });
        await more.waitFor();
        expect(await items.count()).toBe(50);
        await more.click();
        await expect.poll(() => items.count()).toBeGreaterThan(50);
        expect(await more.count()).toBe(0);
        const title = "Thread created just before disconnect";
        expect((await call("threads.create", { title, requestId: requestId() })).status).toBe(200);
        await items.first().getByText(title, { exact: true }).waitFor();
        expect(lost).toBe(true);
        // Initial subscribe, resume from an expired position, then one replacement.
        expect(subscribes).toBe(3);
        expect(await items.count()).toBe(50);
        expect(await more.count()).toBe(1);
      } finally {
        await page.close();
      }
    });

    test("a refused resubscription shows reload controls for the list and thread", async () => {
      const title = "A thread to reload";
      const created = await call("threads.create", { title, requestId: requestId() });
      expect(created.status).toBe(200);
      const page = await ada.context().newPage();
      const refused = new Set<string>();
      try {
        await cutAfterChanged(page);
        await page.route("**/subscribe", async (route) => {
          const { from, topic } = route.request().postDataJSON();
          if (from && !refused.has(topic)) {
            refused.add(topic);
            await route.fulfill(platformError(403, "Forbidden", "Subscription refused."));
          } else await route.continue();
        });
        await page.goto(`${platform.url}${listPath}t/${created.body.id}`);
        await ui(page).getByText("No messages yet.").waitFor();
        expect(
          (await call("threads.create", { title: "New during the cut", requestId: requestId() }))
            .status,
        ).toBe(200);
        await ui(page).getByText("The thread list is no longer live.").waitFor();
        await ui(page).getByText("This thread is no longer live.").waitFor();
        expect(refused.size).toBe(2);
        await ui(page).getByRole("button", { name: "Reload list" }).click();
        await ui(page)
          .getByRole("link", { name: /New during the cut/ })
          .waitFor();
        const snapshot = page.waitForResponse(
          (response) => response.url().endsWith("/messages.list") && response.ok(),
        );
        await ui(page).getByRole("button", { name: "Reload thread" }).click();
        await snapshot;
        await ui(page).getByText("No messages yet.").waitFor();
        const text = "Receiving updates again.";
        expect(
          (await call("messages.send", { thread: created.body.id, text, requestId: requestId() }))
            .status,
        ).toBe(200);
        await rows(page).getByText(`You said: ${text}`, { exact: true }).waitFor();
      } finally {
        await page.close();
      }
    });

    test("an unavailable read shows reconnecting and retries without a broken page", async () => {
      const created = await call("threads.create", {
        title: "A temporary outage",
        requestId: requestId(),
      });
      expect(created.status).toBe(200);
      const page = await ada.context().newPage();
      let reads = 0;
      try {
        await page.route("**/messages.list", async (route) => {
          if (++reads === 1)
            await route.fulfill(platformError(503, "Unavailable", "Could not reach the platform."));
          else await route.continue();
        });
        await page.goto(`${platform.url}${listPath}t/${created.body.id}`);
        await reconnecting(page).waitFor();
        expect(await ui(page).getByRole("alert").count()).toBe(0);
        await ui(page).getByText("No messages yet.").waitFor();
        await reconnecting(page).waitFor({ state: "hidden" });
        expect(reads).toBe(2);
      } finally {
        await page.close();
      }
    });

    test("unknown threads show a readable error", async () => {
      await ada.goto(`${platform.url}${listPath}t/not-a-thread`);
      await ui(ada).getByRole("alert").getByText("This thread couldn’t be found.").waitFor();
      expect(await ui(ada).getByRole("textbox", { name: "Message" }).count()).toBe(0);
    });
  });
}
