/**
 * Do Code in the installed package (`pnpm check:package`, which sets `BB_BOX_PACKAGE_DIR`): the
 * package started with its own apps has Do Code on the rail beside Agents, Do Code's page loads
 * in its frame (Chromium), and a thread on the echo model answers through the platform.
 */
import { randomBytes } from "node:crypto";
import { afterAll, expect, test } from "vitest";
import { launch } from "../../platform/test/browsers.ts";
import {
  cleanUp,
  frameCall,
  packageDir,
  Person,
  startPlatform,
  tempDir,
  waitUntil,
} from "../../platform/test/platform.ts";

if (packageDir === undefined) throw new Error("Run these with pnpm check:package.");

type Message = { role: string; parts: { type: string; text?: string }[] };
type State = { busy: boolean; status: string; messages: Message[] };
const requestId = () => `r-${randomBytes(8).toString("hex")}`;

afterAll(cleanUp);

test("Do Code is on the rail, its page loads in the frame, and an echo thread answers", async () => {
  const starting = Date.now();
  // The package's own apps, on the echo model whatever this machine's environment holds.
  const platform = await startPlatform({
    env: { OPENROUTER_API_KEY: "", ANTHROPIC_API_KEY: "", HOME: tempDir("home") },
  });
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  console.log(`Do Code ready ${((Date.now() - starting) / 1000).toFixed(1)} s after the start`);
  await platform.waitFor(/\[agents\] ready/, 60_000);

  const browser = await launch("chromium");
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${platform.url}/setup/${platform.setupToken}`);
    await page.getByLabel("Name").fill("Ada");
    await page.getByLabel("Email").fill("ada@example.com");
    await page.getByLabel("Password").fill("correct horse");
    await page.getByRole("button", { name: "Create account" }).click();
    const apps = page.getByRole("navigation", { name: "Apps" });
    await apps.getByRole("link", { name: "Do Code", exact: true }).waitFor();
    await apps.getByRole("link", { name: "Agents", exact: true }).waitFor();

    await apps.getByRole("link", { name: "Do Code", exact: true }).click();
    const frame = page.frameLocator("iframe.app-frame");
    await frame.getByRole("navigation", { name: "Inbox" }).waitFor({ timeout: 30_000 });
    await frame.getByText("What should we work on?").waitFor({ timeout: 30_000 });
    // The model the backend offers: the echo model.
    await frame.getByText("Echo", { exact: true }).first().waitFor({ timeout: 30_000 });
    expect(errors).toEqual([]);

    // A thread on the echo model, through the platform, as the page calls.
    const ada = new Person(platform.url);
    expect((await ada.signIn("ada@example.com")).status).toBe(200);
    const ws = (await ada.call("GET", "/shell/me")).body.workspace.id as string;
    const token = await ada.frameToken("do-code");
    const call = async (op: string, input: unknown) => {
      const { status, body } = await frameCall(
        platform.url,
        token,
        `/api/w/${ws}/app.bb.docode/${op}`,
        input,
      );
      expect(status, `${op}: ${JSON.stringify(body)}`).toBe(200);
      return body;
    };
    // Shared, said outright, as the page says it for every thread it starts.
    const thread = await call("threads.create", { private: false, requestId: requestId() });
    expect(thread.model).toMatch(/^echo\//);
    await call("threads.send", { threadId: thread.id, text: "hello", requestId: requestId() });
    await waitUntil(async () => {
      const state = (await call("threads.state", { threadId: thread.id })) as State;
      const last = state.messages.at(-1);
      return (
        !state.busy &&
        last?.role === "assistant" &&
        last.parts.some((part) => part.text?.includes("You said: hello") === true)
      );
    }, 60_000);
  } finally {
    await browser.close();
    await platform.stop();
  }
});
