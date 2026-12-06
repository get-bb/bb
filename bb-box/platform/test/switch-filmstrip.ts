/**
 * Filmstrips of switching threads in Agents, for finding what flickers between the thread on
 * screen and the next: not a test. Each scene opens a thread, sets itself up, then records every
 * frame the compositor paints (DevTools' screencast) from the click (or Back) for a few seconds,
 * and writes the frames and a list of their times to <out>/<scene>-<scheme>/, as
 * test/load-filmstrip.ts does. test/filmstrip.py turns a folder into a contact sheet, a GIF and
 * a video.
 *
 *   node --experimental-transform-types test/switch-filmstrip.ts <url> <out> --thread <id>
 *     [--long <id>] [--slow] [--email ada@example.com] [--only <scene>,...]
 *     [--schemes light,dark] [--seconds 3]
 *
 * --thread is the thread each scene starts on; the others are the sidebar's rows under it, in
 * order. --long is a thread with many messages (apps/agents/test/seed-long-thread.ts makes one);
 * without it the long thread's scenes are left out. --slow throttles the CPU four times.
 *
 * What lasts a frame over a page and its server on one machine lasts a round trip over a server
 * far away: record through test/latency-proxy.ts, with the platform told it is at the proxy's
 * address (the restyle preview's PREVIEW_URL), so that every request and the socket wait.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Frame, type Page } from "playwright-core";
import { Person } from "./platform.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const valued = [
  "--email",
  "--only",
  "--seconds",
  "--thread",
  "--long",
  "--schemes",
];
const [base, out] = args.filter(
  (arg, i) => !arg.startsWith("--") && !valued.includes(args[i - 1] ?? ""),
);
const slow = args.includes("--slow");
const seconds = Number(flag("--seconds") ?? (slow ? 3 : 1.5));
const email = flag("--email") ?? "ada@example.com";
const only = flag("--only")?.split(",");
const thread = flag("--thread");
const long = flag("--long");
if (base === undefined || out === undefined || thread === undefined) {
  console.log(
    "usage: switch-filmstrip.ts <url> <out> --thread <id> [--long <id>] [--slow] [--only ...]",
  );
  process.exit(2);
}
const pause = (page: Page) => page.waitForTimeout(seconds * 1000);

/** Agents' frame in the shell. */
const agentsOf = async (page: Page): Promise<Frame> => {
  for (let tries = 0; tries < 200; tries++) {
    const frame = page
      .frames()
      .find(
        (f) =>
          URL.canParse(f.url()) &&
          new URL(f.url()).pathname.startsWith("/apps/agents/"),
      );
    if (frame !== undefined) return frame;
    await page.waitForTimeout(50);
  }
  throw new Error("Agents' frame never came");
};
/** Clicks the sidebar's row of a thread. */
const open = async (page: Page, threadId: string) => {
  const agents = await agentsOf(page);
  await agents
    .locator(`[data-thread-item$="${threadId}"] [data-testid^="sidebar-row"]`)
    .first()
    .click();
};
const newThread = async (page: Page) => {
  const agents = await agentsOf(page);
  await agents.getByRole("button", { name: "New thread" }).first().click();
};

/** The threads the scenes go to: --thread, then the sidebar's other rows in order. */
type Rows = string[];
type Scene = {
  name: string;
  /** Before the recording. */
  setup?: (page: Page, rows: Rows) => Promise<void>;
  /** What is recorded. */
  act: (page: Page, rows: Rows) => Promise<void>;
  needsLong?: boolean;
};
const scenes: Scene[] = [
  {
    // Two threads both read: the next row, opened and left a moment ago.
    name: "switch-loaded",
    setup: async (page, rows) => {
      await open(page, rows[1]!);
      await pause(page);
      await open(page, rows[0]!);
      await pause(page);
    },
    act: (page, rows) => open(page, rows[1]!),
  },
  {
    // A thread not opened yet, nor read ahead (the first rows are read ahead when idle).
    name: "switch-cold",
    act: (page, rows) => open(page, rows[12] ?? rows.at(-1)!),
  },
  {
    name: "switch-long",
    needsLong: true,
    act: (page) => open(page, long!),
  },
  {
    // A new thread, then back to the thread before it.
    name: "new-then-back",
    act: async (page, rows) => {
      await newThread(page);
      await pause(page);
      await open(page, rows[0]!);
    },
  },
  {
    // From a thread to the next, then Back, then Forward.
    name: "back-forward",
    setup: async (page, rows) => {
      await open(page, rows[1]!);
      await pause(page);
    },
    act: async (page) => {
      await page.goBack();
      await pause(page);
      await page.goForward();
    },
  },
];

// Playwright's own Chromium flags, as load-filmstrip.ts: with PaintHolding on, so that the frames
// are what a person's Chromium paints.
const playwrightOff =
  "AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,AvoidCorsURLLoaderRestartOnRedirect,TcpPortRandomizationWin,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion";
const off = playwrightOff
  .split(",")
  .filter((feature) => feature !== "PaintHolding")
  .concat(slow ? ["IsolateSandboxedIframes"] : []);
const browser = await chromium.launch({
  channel: "chromium",
  ignoreDefaultArgs: [`--disable-features=${playwrightOff}`],
  args: [`--disable-features=${off.join(",")}`],
});
const person = new Person(base);
await person.signIn(email);
const cookies = [...person.cookies].map(([name, value]) => ({
  name,
  value,
  url: base,
}));

const schemes = (flag("--schemes") ?? "light,dark").split(",") as (
  | "light"
  | "dark"
)[];
for (const scheme of schemes) {
  for (const scene of scenes) {
    if (only !== undefined && !only.includes(scene.name)) continue;
    if (scene.needsLong && long === undefined) continue;
    try {
      await record(scene, scheme);
    } catch (error) {
      console.log(scene.name, scheme, "failed:", String(error).split("\n")[0]);
    }
  }
}
await browser.close();

async function record(scene: Scene, scheme: "light" | "dark") {
  const name = `${scene.name}-${scheme}`;
  const dir = join(out!, name);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
  });
  await context.addCookies(cookies);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (slow) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  try {
    await page.goto(`${base}/a/agents/${thread}`);
    const agents = await agentsOf(page);
    await agents.locator("[data-message-id]").first().waitFor();
    await pause(page);
    const others = await agents
      .locator("[data-thread-item]")
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-thread-item")!),
      );
    const rows = [
      thread!,
      ...others
        .map((key) => key.split(":").at(-1)!)
        .filter((id) => id !== thread && id !== long),
    ];
    await scene.setup?.(page, rows);
    const frames: { at: number; file: string }[] = [];
    let n = 0;
    cdp.on("Page.screencastFrame", (frame) => {
      const file = `${String(n++).padStart(4, "0")}.jpg`;
      writeFileSync(join(dir, file), Buffer.from(frame.data, "base64"));
      frames.push({
        at: Math.round((frame.metadata.timestamp ?? 0) * 1000),
        file,
      });
      void cdp
        .send("Page.screencastFrameAck", { sessionId: frame.sessionId })
        .catch(() => undefined);
    });
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 85,
      everyNthFrame: 1,
    });
    await page.waitForTimeout(300);
    const start = Date.now();
    await scene.act(page, rows);
    await pause(page);
    await cdp.send("Page.stopScreencast");
    writeFileSync(
      join(dir, "frames.json"),
      JSON.stringify(
        { start, scene: scene.name, scheme, slow, frames, shifts: [] },
        null,
        1,
      ),
    );
    console.log(name, frames.length, "frames");
  } finally {
    await context.close();
  }
}
