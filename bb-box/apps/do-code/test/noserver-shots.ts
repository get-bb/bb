/**
 * Pictures of Do Code for an owner with no computer at all, on a server started with
 * `BB_MACHINES_SERVER_COMPUTER=0`, for a person to look at: not a test. It starts the platform
 * from source with Do Code (on the echo model) and Machines, and writes into the folder given,
 * in Chromium, light, dark and at a phone's width:
 *
 * - `<prefix>-new-*.png`: a new thread, its "where" menu open;
 * - `<prefix>-thread-*.png`: a thread that asked for a command, its card open;
 *
 * then, on a server that had its computer, started again with it turned off:
 *
 * - `<prefix>-had-thread-*.png`: a thread that worked there, asked for a command again;
 * - `<prefix>-had-machines-*.png`: Machines' page, the server's computer turned off.
 *
 *   BB_BOX_TEST_PORT=21200 node --experimental-transform-types test/noserver-shots.ts <folder> [prefix]
 *
 * Run `pnpm build` first: the platform serves the built shell, and Do Code its built page.
 */
import { mkdirSync } from "node:fs";
import type { ThreadState } from "@do-code/protocol";
import { launch } from "../../../platform/test/browsers.ts";
import {
  cleanUp,
  restartPort,
  startPlatform,
  tempDir,
  withTwo,
} from "../../../platform/test/platform.ts";
import { online, Via } from "../../machines/test/helpers.ts";
import { withComputer } from "./computer.ts";
import { Client, echoEnv, requestId, settled } from "./helpers.ts";

const out = process.argv[2] ?? "/tmp/noserver-shots";
const prefix = process.argv[3] ?? "noserver";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1440, height: 900 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};
type Browser = Awaited<ReturnType<typeof launch>>;
type BrowserContextOptions = Parameters<Browser["newContext"]>[0];
type Page = Awaited<ReturnType<Browser["newPage"]>>;

const OFF = { BB_MACHINES_SERVER_COMPUTER: "0" };
const {
  platform,
  ada: adaPerson,
  workspace,
} = await withTwo(withComputer({ ...echoEnv, ...OFF }));
const browser = await launch("chromium");
let current = platform;
try {
  await platform.waitFor(/\[do-code\] ready/, 60_000);
  let ada = new Client(platform, adaPerson, workspace);
  const made = (await ada.ok("threads.create", {
    requestId: requestId(),
  })) as { id: string };
  const say = async (text: string, threadId = made.id) => {
    const view = await ada.follow(threadId);
    const before = view.state!.messages.length;
    await ada.ok("threads.send", {
      threadId,
      text,
      requestId: requestId(),
    });
    await view.until(
      (one: ThreadState) => settled(one) && one.messages.length >= before + 2,
      60_000,
    );
    view.events.close();
  };
  await say("Run the tests, please.");
  await say('/tool bash {"command":"pnpm test"}');

  const open = async (options: BrowserContextOptions, path: string) => {
    const context = await browser.newContext(options);
    await context.addCookies(
      [...adaPerson.cookies].map(([name, value]) => ({
        name,
        value,
        url: current.url,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${current.url}/a/${path}`);
    await page.waitForTimeout(3000);
    return page;
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/${prefix}-${name}.png` });

  for (const [name, options] of [
    ["light", wide],
    ["dark", { ...wide, colorScheme: "dark" as const }],
    ["phone", phone],
  ] as const) {
    const page = await open(options, "do-code/");
    const frame = page.frameLocator("iframe.app-frame");
    const where = frame.locator("[data-where-hint]").first();
    await where.waitFor({ timeout: 30_000 });
    await where.click();
    await page.waitForTimeout(600);
    await shot(page, `new-${name}`);
    await page.context().close();

    const thread = await open(options, `do-code/${made.id}`);
    await thread.waitForTimeout(1000);
    await shot(thread, `thread-${name}`);
    await thread.context().close();
  }
  await platform.stop();

  // A server that had its computer: a thread of Ada's works there, then it is turned off.
  const home = tempDir("home");
  const dataDir = tempDir("data");
  const apps = withComputer({}).apps;
  const had = await withTwo({
    apps,
    dataDir,
    env: { ...echoEnv, HOME: home },
    port: restartPort,
    hold: true,
  });
  current = had.platform;
  await had.platform.waitFor(/\[do-code\] ready/, 60_000);
  await online(
    new Via(had.platform, had.ada, had.workspace),
    (one) => one.server,
    false,
    60_000,
  );
  adaPerson.cookies = had.ada.cookies;
  ada = new Client(had.platform, had.ada, had.workspace);
  const there = (await ada.ok("threads.create", {
    requestId: requestId(),
  })) as { id: string };
  await say("Run the tests, please.", there.id);
  await say('/tool bash {"command":"pnpm test"}', there.id);
  await had.platform.stop();
  current = await startPlatform({
    apps,
    dataDir,
    env: { ...echoEnv, HOME: home, ...OFF },
    port: restartPort,
    hold: true,
  });
  await current.waitFor(/\[do-code\] ready/, 60_000);
  ada = new Client(current, had.ada, had.workspace);
  await say('/tool bash {"command":"pnpm test"}', there.id);
  for (const [name, options] of [
    ["light", wide],
    ["dark", { ...wide, colorScheme: "dark" as const }],
    ["phone", phone],
  ] as const) {
    const thread = await open(options, `do-code/${there.id}`);
    await thread.waitForTimeout(1000);
    await shot(thread, `had-thread-${name}`);
    await thread.context().close();
    const machines = await open(options, "machines/");
    await shot(machines, `had-machines-${name}`);
    await machines.context().close();
  }
  console.log(`Written to ${out}`);
} finally {
  await browser.close();
  await current.stop();
  await cleanUp();
}
