import { chromium, type Browser, type Page } from "playwright-core";
import { startRenderFixture, type RenderFixture } from "./fixture.js";
import { signInBrowserContext } from "./render-session.js";

const DEFAULT_RUNS = 9;
const CPU_SLOWDOWN = 4;
const READY_TIMEOUT_MS = 60_000;
const COMPOSER = "[data-composer-box] [contenteditable='true']";
const SIDEBAR_ROW = "a[data-sidebar-thread-id]";
const TIMELINE_ROW = "[data-timeline-row-id]";

interface OpenedPage {
  shownAfterMs: Record<string, number>;
  scriptKilobytes: number;
}

function readRuns(): number {
  const raw = process.env.BB_MEASURE_OPEN_RUNS;
  if (raw === undefined) return DEFAULT_RUNS;
  const runs = Number(raw);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new Error(`Invalid BB_MEASURE_OPEN_RUNS: ${raw}`);
  }
  return runs;
}

async function open(
  browser: Browser,
  fixture: RenderFixture,
  path: string,
  parts: Readonly<Record<string, string>>,
): Promise<OpenedPage> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  try {
    await signInBrowserContext(
      context,
      fixture.serverUrl,
      fixture.harness.server.localAuthorization,
    );
    const page: Page = await context.newPage();
    const devtools = await context.newCDPSession(page);
    await devtools.send("Emulation.setCPUThrottlingRate", {
      rate: CPU_SLOWDOWN,
    });
    await page.goto(fixture.serverUrl + path, { waitUntil: "commit" });
    const shown = await Promise.all(
      Object.entries(parts).map(async ([part, selector]) => {
        const at = await page.waitForFunction(
          (wanted) =>
            document.querySelector(wanted) === null ? null : performance.now(),
          selector,
          { timeout: READY_TIMEOUT_MS, polling: "raf" },
        );
        return [part, (await at.jsonValue()) ?? Number.NaN] as const;
      }),
    );
    const scriptBytes = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => new URL(entry.name).pathname.endsWith(".js"))
        .reduce(
          (total, entry) =>
            total + (entry as PerformanceResourceTiming).decodedBodySize,
          0,
        ),
    );
    return {
      shownAfterMs: Object.fromEntries(shown),
      scriptKilobytes: scriptBytes / 1024,
    };
  } finally {
    await context.close();
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(
    sorted.length % 2 === 1
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2,
  );
}

const runs = readRuns();
const fixture = await startRenderFixture();
const browser = await chromium.launch({ headless: true });
try {
  const pages = {
    home: { path: "/", parts: { sidebar: SIDEBAR_ROW, composer: COMPOSER } },
    thread: {
      path: `/threads/${fixture.timelineThreadId}`,
      parts: {
        sidebar: SIDEBAR_ROW,
        timeline: TIMELINE_ROW,
        composer: COMPOSER,
      },
    },
  };
  await open(browser, fixture, pages.thread.path, pages.thread.parts);
  const results: Record<string, OpenedPage[]> = { home: [], thread: [] };
  for (let run = 0; run < runs; run += 1) {
    for (const [name, { path, parts }] of Object.entries(pages)) {
      results[name]!.push(await open(browser, fixture, path, parts));
    }
  }
  for (const [name, opened] of Object.entries(results)) {
    const parts = Object.keys(opened[0]!.shownAfterMs).map((part) => {
      const times = opened.map(({ shownAfterMs }) => shownAfterMs[part]!);
      return `${part} ${median(times)} ms (${Math.round(Math.min(...times))}-${Math.round(Math.max(...times))})`;
    });
    const scripts = median(opened.map((page) => page.scriptKilobytes));
    process.stdout.write(
      `${name}: ${parts.join(", ")}, scripts ${scripts} KB\n`,
    );
  }
} finally {
  await browser.close();
  await fixture.cleanup();
}
process.exit(0);
