/**
 * Filmstrips of page loads, for finding what flickers between the first paint and a settled page:
 * not a test. It opens each scene in Chromium, records every frame the compositor paints
 * (DevTools' screencast) from the navigation (or the click) for a few seconds, and writes the
 * frames, a list of their times and the layout shifts each document saw to <out>/<scene>/.
 * test/filmstrip.py turns a folder into a contact sheet, a GIF and a video.
 *
 *   node --experimental-transform-types test/load-filmstrip.ts <url> <out> [--slow]
 *     [--email ada@example.com] [--thread <id>] [--only <scene>,...] [--schemes light,dark]
 *     [--appearance light|dark] [--seconds 8]
 *
 * --appearance records as someone who chose light or dark: their Appearance in bb box's Settings
 * (`POST /shell/appearance`), or, on a bb box from before the shell had one, Agents' own
 * Appearance mode, kept with Agents' backend. Put back to "system" at the end.
 *
 * --slow throttles the CPU four times and the network (40 ms, 20 Mbit/s), so that a short flash
 * lasts long enough to be seen; sandboxed frames then share the page's process, so the throttling
 * reaches them too.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { frameCall, Person } from "./platform.ts";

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
  "--schemes",
  "--appearance",
];
const [base, out] = args.filter(
  (arg, i) => !arg.startsWith("--") && !valued.includes(args[i - 1] ?? ""),
) as [string, string];
const slow = args.includes("--slow");
const seconds = Number(flag("--seconds") ?? (slow ? 9 : 5));
const email = flag("--email");
const only = flag("--only")?.split(",");
const thread = flag("--thread");
const appearance = flag("--appearance");

type Scheme = "light" | "dark";
interface Scene {
  name: string;
  path: string;
  signedIn: boolean;
  /** Done after the first load, and recorded from: a reload, a click. */
  after?: (page: Page) => Promise<void>;
}
const rail = (from: string, to: string) => async (page: Page) => {
  await page.locator(`a[href="${to}"]`).first().click();
};
const scenes: Scene[] = [
  { name: "signin", path: "/", signedIn: false },
  { name: "home-cold", path: "/", signedIn: true },
  {
    name: "home-reload",
    path: "/",
    signedIn: true,
    after: (p) => p.reload().then(() => undefined),
  },
  ...(thread
    ? [
        { name: "agents-thread", path: "/a/agents/" + thread, signedIn: true },
        // The owner's recording: a thread's address, reloaded.
        {
          name: "agents-thread-reload",
          path: "/a/agents/" + thread,
          signedIn: true,
          after: (p: Page) => p.reload().then(() => undefined),
        },
      ]
    : []),
  { name: "agents-new", path: "/a/agents/", signedIn: true },
  { name: "machines", path: "/a/machines/", signedIn: true },
  { name: "settings", path: "/settings/members", signedIn: true },
  {
    name: "rail-agents-to-machines",
    path: "/a/agents/",
    signedIn: true,
    after: rail("/a/agents/", "/a/machines/"),
  },
  {
    name: "rail-machines-to-agents",
    path: "/a/machines/",
    signedIn: true,
    after: rail("/a/machines/", "/a/agents/"),
  },
  {
    name: "rail-home-to-agents",
    path: "/",
    signedIn: true,
    after: rail("/", "/a/agents/"),
  },
];

// Playwright turns off paint holding (Chrome keeps the last page's picture on a navigation within
// one site until the next page paints): a person's Chrome has it, so it is on here. The full
// Chromium in its new headless mode, which draws as Chrome does.
const playwrightOff =
  "AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,AvoidCorsURLLoaderRestartOnRedirect,TcpPortRandomizationWin,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled,PreconnectToSearch,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion";
const off = playwrightOff
  .split(",")
  .filter((feature) => feature !== "PaintHolding")
  .concat(slow ? ["IsolateSandboxedIframes"] : []);
const start = () =>
  chromium.launch({
    channel: "chromium",
    ignoreDefaultArgs: [`--disable-features=${playwrightOff}`],
    args: [`--disable-features=${off.join(",")}`],
  });
let browser = await start();
let cookies: { name: string; value: string; url: string }[] = [];
if (email !== undefined) {
  const person = new Person(base);
  const signedIn = await person.signIn(email);
  if (signedIn.status !== 200) throw new Error(JSON.stringify(signedIn.body));
  cookies = [...person.cookies].map(([name, value]) => ({
    name,
    value,
    url: base,
  }));
  if (appearance !== undefined) await choose(person, appearance);
}

/** The person's light or dark, as --appearance says (above). */
async function choose(person: Person, choice: string) {
  const chosen = await person.call("POST", "/shell/appearance", {
    appearance: choice,
  });
  if (chosen.status === 200) return;
  const ws = (await person.call("GET", "/shell/me")).body.workspace.id;
  const kept = await frameCall(
    base,
    await person.frameToken("agents"),
    `/api/w/${ws}/app.bb.agents/users.keep`,
    {
      key: "agents:theme-appearance-mode",
      value: choice === "system" ? null : choice,
    },
  );
  if (kept.status !== 200) throw new Error(JSON.stringify(kept.body));
}

const shiftsScript = () => {
  const w = window as unknown as { __shifts: unknown[] };
  w.__shifts = [];
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as any[])
        w.__shifts.push({
          at: Math.round(performance.timeOrigin + e.startTime),
          value: e.value,
          recent: e.hadRecentInput,
          sources: (e.sources ?? []).map((s: any) => ({
            node: s.node
              ? (s.node.id ? "#" + s.node.id : "") +
                (s.node.className && typeof s.node.className === "string"
                  ? "." + s.node.className.split(" ").join(".")
                  : s.node.nodeName)
              : null,
            from: [
              s.previousRect.x,
              s.previousRect.y,
              s.previousRect.width,
              s.previousRect.height,
            ],
            to: [
              s.currentRect.x,
              s.currentRect.y,
              s.currentRect.width,
              s.currentRect.height,
            ],
          })),
        });
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
};

const schemes = (flag("--schemes") ?? "light,dark").split(",") as Scheme[];
for (const scheme of schemes) {
  for (const scene of scenes) {
    try {
      await record(scene, scheme);
    } catch (error) {
      console.log(scene.name, scheme, "failed:", String(error).split("\n")[0]);
      if (!browser.isConnected()) browser = await start();
    }
  }
}
await browser.close();
if (appearance !== undefined && email !== undefined) {
  const person = new Person(base);
  await person.signIn(email);
  await choose(person, "system");
}

async function record(scene: Scene, scheme: Scheme) {
  {
    if (only !== undefined && !only.includes(scene.name)) return;
    if (scene.signedIn && cookies.length === 0) return;
    const name = `${scene.name}-${scheme}`;
    const dir = join(out, name);
    mkdirSync(dir, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: scheme,
    });
    if (scene.signedIn) await context.addCookies(cookies);
    await context.addInitScript(shiftsScript);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (slow) {
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 40,
        downloadThroughput: (20 * 1024 * 1024) / 8,
        uploadThroughput: (5 * 1024 * 1024) / 8,
      });
    }
    if (scene.after !== undefined) {
      await page.goto(base + scene.path);
      await page.waitForTimeout(seconds * 1000);
    }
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
    if (scene.after !== undefined) await scene.after(page);
    else await page.goto(base + scene.path, { waitUntil: "commit" });
    await page.waitForTimeout(seconds * 1000);
    await cdp.send("Page.stopScreencast");
    const shifts: unknown[] = [];
    for (const f of page.frames()) {
      const s = await f
        .evaluate(() => (window as any).__shifts ?? [])
        .catch(() => []);
      shifts.push({
        frame: f === page.mainFrame() ? "shell" : f.url(),
        shifts: s,
      });
    }
    writeFileSync(
      join(dir, "frames.json"),
      JSON.stringify(
        { start, scene: scene.name, scheme, slow, frames, shifts },
        null,
        1,
      ),
    );
    console.log(name, frames.length, "frames");
    await context.close();
  }
}
