/**
 * Pictures of an Agents thread that used the box's own tools, for a person to look at: not a
 * test. It starts the platform from source with Agents (on the echo model) and Machines,
 * installs the starter as Jot (as the owner, from the shell), then has a thread of Ada's list
 * the APIs, describe Jot's `add`, call it, call `app.bb.box`'s `apps.list`, and be refused Do
 * Code's own operation. With every call's row opened, it writes into the folder given, in
 * Chromium, light and dark: `connect-light.png` (the list and the description),
 * `connect-light-call.png` (the call), `connect-light-end.png` (the refusal), and the same with
 * `dark`.
 *
 *   BB_BOX_TEST_PORT=21000 node --experimental-transform-types test/connect-shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell, and Agents its built page.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadState } from "@bb-box/agents-protocol";
import { launch } from "../../../platform/test/browsers.ts";
import { cleanUp, tempDir, withTwo } from "../../../platform/test/platform.ts";
import { withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled } from "./helpers.ts";

const out = process.argv[2] ?? "/tmp/connect-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1440, height: 900 } };
// Playwright's types, as the platform's browsers give them: this app does not depend on it.
type Browser = Awaited<ReturnType<typeof launch>>;
type BrowserContextOptions = Parameters<Browser["newContext"]>[0];
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const {
  platform,
  ada: adaPerson,
  workspace,
} = await withTwo(withComputer(echoEnv));
const browser = await launch("chromium");
try {
  await platform.waitFor(/\[agents\] ready/, 60_000);

  // The starter, named Jot, installed as the owner would from Settings.
  const work = tempDir("jot");
  execFileSync("tar", [
    "-xzf",
    new URL("../../../packages/starter/dist/starter.tgz", import.meta.url)
      .pathname,
    "-C",
    work,
  ]);
  const edit = (file: string, change: (text: string) => string) =>
    writeFileSync(
      join(work, file),
      change(readFileSync(join(work, file), "utf8")),
    );
  edit("app.json", (text) =>
    text.replace('"id": "notes"', '"id": "jot"').replace('"Notes"', '"Jot"'),
  );
  for (const file of ["api.json", "public/app.js"])
    edit(file, (text) => text.replaceAll("app.local.notes", "app.local.jot"));
  const archive = join(tempDir("archive"), "jot.tgz");
  execFileSync("tar", ["-czf", archive, "-C", work, "."]);
  const installed = await adaPerson.call(
    "POST",
    "/shell/apps",
    readFileSync(archive),
  );
  if (installed.status !== 200) throw new Error(JSON.stringify(installed.body));

  const ada = new Client(platform, adaPerson, workspace);
  const made = (await ada.ok("threads.create", {
    text: "What is on this box?",
    requestId: requestId(),
  })) as { id: string };
  const say = async (text: string) => {
    const view = await ada.follow(made.id);
    const before = view.state!.messages.length;
    await ada.ok("threads.send", {
      threadId: made.id,
      text,
      requestId: requestId(),
    });
    await view.until(
      (one: ThreadState) => settled(one) && one.messages.length >= before + 2,
      60_000,
    );
    view.events.close();
  };
  await (await ada.follow(made.id)).until(settled, 60_000);
  await say("/tool box_list_apis {}");
  await say('/tool box_describe_api {"api":"app.local.jot","operation":"add"}');
  await say(
    '/tool box_call_operation {"api":"app.local.jot","operation":"add","input":{"text":"Water the plants"}}',
  );
  await say(
    '/tool box_call_operation {"api":"app.bb.box","operation":"apps.list","input":{}}',
  );
  await say(
    '/tool box_call_operation {"api":"app.bb.agents","operation":"threads.list","input":{}}',
  );

  const open = async (options: BrowserContextOptions) => {
    const context = await browser.newContext(options);
    await context.addCookies(
      [...adaPerson.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${platform.url}/a/agents/${made.id}`);
    await page
      .frameLocator("iframe.app-frame")
      .getByText("The tool returned:")
      .first()
      .waitFor({ timeout: 30_000 });
    await page.mouse.move(700, 450);
    await page.waitForTimeout(800);
    return page;
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/${name}.png` });

  for (const [name, options] of [
    ["connect-light", wide],
    ["connect-dark", { ...wide, colorScheme: "dark" as const }],
  ] as const) {
    const page = await open(options);
    const frame = page.frameLocator("iframe.app-frame");
    // Each call's row opened, as a person would to see what the agent did.
    const closed = frame.locator(
      'button[aria-label="Used 1 tool"][aria-expanded="false"]',
    );
    while ((await closed.count()) > 0) {
      await closed.first().click();
      await page.waitForTimeout(150);
    }
    // From the top: the list, the description and the call.
    await frame
      .getByText("List the box's APIs")
      .first()
      .scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, name);
    await frame
      .getByText("Call Jot: add", { exact: true })
      .first()
      .scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(page, `${name}-call`);
    // The end: the last call, refused, and what the model was shown of it.
    await page.mouse.move(800, 450);
    await page.mouse.wheel(0, 50_000);
    await page.waitForTimeout(800);
    while ((await closed.count()) > 0) {
      await closed.first().click();
      await page.waitForTimeout(150);
    }
    await page.mouse.wheel(0, 50_000);
    await page.waitForTimeout(800);
    await shot(page, `${name}-end`);
    await page.context().close();
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await platform.stop();
  await cleanUp();
}
