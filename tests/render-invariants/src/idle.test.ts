import {
  appendStoredThreadEventsInTransaction,
  getAppSettings,
  setAppSettings,
} from "@bb/db";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { failedTurnEvents } from "../../../packages/thread-view/test/failed-turn-fixture.js";
import {
  getThreadTimeline,
  sendTextMessage,
  stopThread,
} from "../../integration/helpers/api.js";
import { waitForThreadStatus } from "../../integration/helpers/assertions.js";
import { signInBrowserContext } from "./render-session.js";
import { useRenderFixture } from "./test-fixture.js";

declare global {
  interface Window {
    __renderInvariantsEvaluatedPlugins?: string[];
  }
}

const ONBOARDING_TIMEOUT_MS = 30_000;
const PLUGIN_READY_TIMEOUT_MS = 20_000;
const PRIORITY_BUNDLE_DELAY_MS = 2_000;
const REQUEST_QUIET_MS = 1_500;
const PLUGIN_BUNDLE_URL = /\/plugin-app-assets\/[^/]+\/app\.js$/u;
const FULL_PLUGIN_LIST_PATH = "/api/v1/plugins";
const PRIORITY_PLUGIN_ID = "thread-list";
const ROOT_PANEL_STORAGE_KEY = "bb.thread.fixedPanelTabsState-root-compose-1";
const RUNNING_THREAD_COUNT = 3;
const RUNNING_TURN_MS = 120_000;
const RUNNING_STATUS_TIMEOUT_MS = 30_000;
const MOTION_SETTLE_MS = 2_000;
const SIDEBAR_ROW = "a[data-sidebar-thread-id]";
const SPIN_MOTION_NAME = "bb-motion-spin";

interface RunningMotion {
  name: string;
  target: string;
  html: boolean;
  properties: string[];
  stepped: boolean;
  sidebarThreadId: string | null;
}

async function runningMotions(page: Page): Promise<RunningMotion[]> {
  return page.evaluate((sidebarRow) => {
    const timingKeys = new Set([
      "offset",
      "computedOffset",
      "easing",
      "composite",
    ]);
    const sidebarThreadIdOf = (element: Element | null): string | null => {
      let node: Element | null = element;
      while (node !== null) {
        const rows = node.querySelectorAll(sidebarRow);
        if (rows.length === 1) {
          return rows[0]!.getAttribute("data-sidebar-thread-id");
        }
        if (rows.length > 1) return null;
        const root = node.getRootNode();
        node =
          node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
      }
      return null;
    };
    return document.getAnimations().flatMap((animation) => {
      const effect = animation.effect;
      if (
        animation.playState !== "running" ||
        !(effect instanceof KeyframeEffect) ||
        effect.getTiming().iterations !== Infinity
      ) {
        return [];
      }
      const target = effect.target;
      const keyframes = effect.getKeyframes();
      return [
        {
          name:
            animation instanceof CSSAnimation
              ? animation.animationName
              : animation.id,
          target: target === null ? "none" : target.tagName.toLowerCase(),
          html: target instanceof HTMLElement,
          properties: [
            ...new Set(
              keyframes.flatMap((frame) =>
                Object.keys(frame).filter((key) => !timingKeys.has(key)),
              ),
            ),
          ],
          stepped: keyframes
            .slice(0, Math.max(1, keyframes.length - 1))
            .every((frame) => frame.easing?.startsWith("steps(") === true),
          sidebarThreadId: sidebarThreadIdOf(target),
        },
      ];
    });
  }, SIDEBAR_ROW);
}

function redrawingMotions(motions: RunningMotion[]): string[] {
  return motions.flatMap((motion) => {
    const problems = [
      motion.html
        ? null
        : `runs on <${motion.target}>, which Chromium cannot composite`,
      motion.properties.every((property) =>
        ["transform", "opacity"].includes(property),
      )
        ? null
        : `animates ${motion.properties.join(", ")}`,
      motion.stepped || motion.name === SPIN_MOTION_NAME
        ? null
        : "is not stepped",
    ].filter((problem) => problem !== null);
    return problems.map((problem) => `${motion.name} ${problem}`);
  });
}

async function scrollSidebarRowOutOfView(page: Page, threadId: string) {
  await page.evaluate(
    ({ sidebarRow, id }) => {
      const findRow = (root: Document | ShadowRoot): Element | null => {
        const row = root.querySelector(
          `${sidebarRow}[data-sidebar-thread-id="${id}"]`,
        );
        if (row !== null) return row;
        for (const host of root.querySelectorAll("*")) {
          const found = host.shadowRoot ? findRow(host.shadowRoot) : null;
          if (found !== null) return found;
        }
        return null;
      };
      let node = findRow(document)?.parentElement ?? null;
      while (node && node.scrollHeight <= node.clientHeight + 1) {
        node = node.parentElement;
      }
      if (!node) throw new Error("sidebar row has no scroll container");
      node.scrollTop = node.scrollHeight;
    },
    { sidebarRow: SIDEBAR_ROW, id: threadId },
  );
}

const pluginListSchema = z.object({
  plugins: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      description: z.string().nullable(),
      enabled: z.boolean(),
      status: z.string(),
      app: z.object({
        bundle: z
          .object({ jsUrl: z.string(), compatible: z.boolean() })
          .nullable(),
      }),
    }),
  ),
});

interface RunnableBundle {
  pluginId: string;
  name: string;
  description: string;
  path: string;
}

async function runnableBundles(
  serverUrl: string,
  localAuthorization: string,
): Promise<RunnableBundle[]> {
  const response = await fetch(`${serverUrl}${FULL_PLUGIN_LIST_PATH}`, {
    headers: { authorization: localAuthorization },
  });
  const { plugins } = pluginListSchema.parse(await response.json());
  return plugins
    .flatMap((plugin) =>
      plugin.enabled &&
      plugin.status === "running" &&
      plugin.app.bundle?.compatible === true
        ? [
            {
              pluginId: plugin.id,
              name: plugin.name ?? plugin.id,
              description: plugin.description ?? "",
              path: new URL(plugin.app.bundle.jsUrl, serverUrl).pathname,
            },
          ]
        : [],
    )
    .sort((left, right) => left.path.localeCompare(right.path));
}

function watchPluginBoot(page: Page) {
  const requested = new Set<string>();
  const fullListRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (PLUGIN_BUNDLE_URL.test(pathname)) requested.add(pathname);
    if (pathname === FULL_PLUGIN_LIST_PATH) {
      fullListRequests.push(request.url());
    }
  });
  return {
    requestedBundles: () => [...requested].sort(),
    fullListRequests,
  };
}

async function delayBundle(page: Page, bundle: RunnableBundle): Promise<void> {
  const marker = `\n;(globalThis.__renderInvariantsEvaluatedPlugins ??= []).push(${JSON.stringify(bundle.pluginId)});\n`;
  await page.route(
    (url) => url.pathname === bundle.path,
    async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      await new Promise((resolve) =>
        setTimeout(resolve, PRIORITY_BUNDLE_DELAY_MS),
      );
      await route.fulfill({ response, body: `${body}${marker}` });
    },
  );
}

function watchRequestQuiet(page: Page) {
  let lastRequestAt = Date.now();
  page.on("request", () => {
    lastRequestAt = Date.now();
  });
  return async () => {
    await expect
      .poll(() => Date.now() - lastRequestAt, {
        timeout: PLUGIN_READY_TIMEOUT_MS,
        interval: 100,
      })
      .toBeGreaterThanOrEqual(REQUEST_QUIET_MS);
  };
}

async function waitForPluginRendered(
  page: Page,
  pluginId: string,
): Promise<void> {
  await page
    .locator(`[data-bb-plugin="${pluginId}"]`)
    .first()
    .waitFor({ state: "attached", timeout: PLUGIN_READY_TIMEOUT_MS });
}

async function waitForPluginEvaluated(
  page: Page,
  pluginId: string,
): Promise<void> {
  await page.waitForFunction(
    (id) => window.__renderInvariantsEvaluatedPlugins?.includes(id) === true,
    pluginId,
    { timeout: PLUGIN_READY_TIMEOUT_MS },
  );
}

function restoredClosedRootPanelWithDetailTab(
  pluginId: string,
  now: number,
): string {
  const tabId = `plugin-detail:${pluginId}:none`;
  return JSON.stringify({
    version: 1,
    secondary: {
      tabs: [
        {
          detailKey: pluginId,
          id: tabId,
          kind: "plugin-detail",
          title: pluginId,
        },
      ],
      activeTabId: tabId,
      isOpen: false,
    },
    lastUsedAt: now,
  });
}

describe("render invariants", () => {
  const context = useRenderFixture();

  async function openSignedIn(
    run: (args: {
      browserContext: BrowserContext;
      bundles: RunnableBundle[];
      priorityBundle: RunnableBundle;
    }) => Promise<void>,
  ): Promise<void> {
    const { serverUrl, harness } = context.fixture;
    const browserContext = await context.browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      const { localAuthorization } = harness.server;
      await signInBrowserContext(browserContext, serverUrl, localAuthorization);
      const bundles = await runnableBundles(serverUrl, localAuthorization);
      const priorityBundle = bundles.find(
        (bundle) => bundle.pluginId === PRIORITY_PLUGIN_ID,
      );
      expect(priorityBundle).toBeDefined();
      if (priorityBundle === undefined) return;
      await run({ browserContext, bundles, priorityBundle });
    } finally {
      await browserContext.close();
    }
  }

  it("first-run onboarding loads every plugin without the full plugin list, even when a priority bundle is slow", async () => {
    const { serverUrl, harness } = context.fixture;
    const settings = getAppSettings(harness.db);
    setAppSettings(harness.db, { ...settings, onboardingCompletedAt: null });
    try {
      await openSignedIn(
        async ({ browserContext, bundles, priorityBundle }) => {
          const page = await browserContext.newPage();
          const boot = watchPluginBoot(page);
          const requestQuiet = watchRequestQuiet(page);
          await delayBundle(page, priorityBundle);
          await page.goto(serverUrl);
          await page.waitForSelector('[data-testid="onboarding"]', {
            timeout: ONBOARDING_TIMEOUT_MS,
          });
          await waitForPluginEvaluated(page, priorityBundle.pluginId);
          await expect
            .poll(boot.requestedBundles, { timeout: 15_000 })
            .toEqual(bundles.map((bundle) => bundle.path));
          await requestQuiet();
          expect(boot.fullListRequests).toEqual([]);
        },
      );
    } finally {
      setAppSettings(harness.db, settings);
    }
  });

  it("boots every plugin from the served shell without the full plugin list, even when a priority bundle is slow", async () => {
    const { serverUrl } = context.fixture;
    await openSignedIn(async ({ browserContext, bundles, priorityBundle }) => {
      const page = await browserContext.newPage();
      const boot = watchPluginBoot(page);
      await delayBundle(page, priorityBundle);
      await page.goto(serverUrl);
      await waitForPluginEvaluated(page, priorityBundle.pluginId);
      await waitForPluginRendered(page, PRIORITY_PLUGIN_ID);
      await expect
        .poll(boot.requestedBundles, { timeout: 15_000 })
        .toEqual(bundles.map((bundle) => bundle.path));
      expect(boot.fullListRequests).toEqual([]);
    });
  });

  it("restores a closed plugin detail tab, names it from the shell summary while inactive, and loads the full list only when it opens", async () => {
    const { serverUrl } = context.fixture;
    await openSignedIn(async ({ browserContext, bundles, priorityBundle }) => {
      await browserContext.addInitScript(
        ([key, value]) => window.localStorage.setItem(key, value),
        [
          ROOT_PANEL_STORAGE_KEY,
          restoredClosedRootPanelWithDetailTab(PRIORITY_PLUGIN_ID, Date.now()),
        ] as const,
      );
      const page = await browserContext.newPage();
      const boot = watchPluginBoot(page);
      const requestQuiet = watchRequestQuiet(page);
      await delayBundle(page, priorityBundle);
      await page.goto(serverUrl);
      await waitForPluginEvaluated(page, priorityBundle.pluginId);
      await waitForPluginRendered(page, PRIORITY_PLUGIN_ID);
      await expect
        .poll(boot.requestedBundles, { timeout: 15_000 })
        .toEqual(bundles.map((bundle) => bundle.path));
      await requestQuiet();
      expect(boot.fullListRequests).toEqual([]);

      await page.getByRole("button", { name: "Show right panel" }).click();
      const restoredTab = page
        .locator('[aria-label="Right panel views"]')
        .getByText(priorityBundle.name, { exact: true });
      await restoredTab.waitFor({ timeout: PLUGIN_READY_TIMEOUT_MS });
      await requestQuiet();
      expect(boot.fullListRequests).toEqual([]);

      expect(priorityBundle.description.length).toBeGreaterThan(0);
      await restoredTab.click();
      await expect
        .poll(() => boot.fullListRequests.length, { timeout: 15_000 })
        .toBeGreaterThan(0);
      await page
        .getByText(priorityBundle.description, { exact: true })
        .waitFor({ timeout: PLUGIN_READY_TIMEOUT_MS });
    });
  });

  it("shows a saved answer separately from the error on the latest page and after reload", async () => {
    const { harness, pushTargetThreadId: threadId } = context.fixture;
    harness.db.transaction((tx) =>
      appendStoredThreadEventsInTransaction(tx, failedTurnEvents(threadId)),
    );
    const latest = await getThreadTimeline(harness.api, threadId, {
      includeNestedRows: false,
    });
    const reply = "The report contains three entries.";
    expect.soft(latest.rows.slice(-4)).toMatchObject([
      { kind: "turn", summaryCount: 1 },
      { kind: "conversation", role: "assistant", text: reply },
      { kind: "turn", summaryCount: 1 },
      { kind: "system", systemKind: "error" },
    ]);

    await context.inThread(threadId, async ({ page, settle }) => {
      const answer = page.getByText(reply, { exact: true });
      const error = page.getByText("Provider unavailable", { exact: true });
      const summaries = page.getByRole("button", { name: /^Worked for/ });
      for (const stage of ["initial", "reload", "expanded"]) {
        if (stage === "reload") await page.reload();
        if (stage === "expanded") {
          for (const summary of await summaries.all()) await summary.click();
        }
        await settle();
        expect.soft(await answer.isVisible(), stage).toBe(true);
        expect.soft(await error.isVisible(), stage).toBe(true);
        expect.soft(await summaries.count(), stage).toBe(2);
        expect
          .soft(
            await page.getByText(/Continue after reconnect/).isVisible(),
            stage,
          )
          .toBe(stage === "expanded");
      }
    });
  });

  it("a visible page with running threads animates only on the compositor and pauses what scrolls off screen", async () => {
    const { serverUrl, harness, sidebarThreadIds } = context.fixture;
    const running = sidebarThreadIds.slice(0, RUNNING_THREAD_COUNT);
    await Promise.all(
      running.map((threadId) =>
        sendTextMessage(harness.api, threadId, {
          text: `delay:${RUNNING_TURN_MS}`,
        }),
      ),
    );
    try {
      await Promise.all(
        running.map((threadId) =>
          waitForThreadStatus(
            harness.api,
            threadId,
            "active",
            RUNNING_STATUS_TIMEOUT_MS,
          ),
        ),
      );
      const browserContext = await context.browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      try {
        await signInBrowserContext(
          browserContext,
          serverUrl,
          harness.server.localAuthorization,
        );
        const page = await browserContext.newPage();
        await page.goto(`${serverUrl}/threads/${running[0]}`);
        for (const threadId of running) {
          await page
            .locator(`${SIDEBAR_ROW}[data-sidebar-thread-id="${threadId}"]`)
            .waitFor({ timeout: PLUGIN_READY_TIMEOUT_MS });
        }
        await page.waitForTimeout(MOTION_SETTLE_MS);
        expect(await page.evaluate(() => document.visibilityState)).toBe(
          "visible",
        );

        const visible = await runningMotions(page);
        expect(
          [
            ...new Set(
              visible.flatMap((motion) =>
                motion.sidebarThreadId === null ? [] : [motion.sidebarThreadId],
              ),
            ),
          ].sort(),
        ).toEqual([...running].sort());
        expect(redrawingMotions(visible)).toEqual([]);

        await scrollSidebarRowOutOfView(page, running[0]!);
        await expect
          .poll(
            async () =>
              (await runningMotions(page)).filter(
                (motion) => motion.sidebarThreadId !== null,
              ).length,
            { timeout: PLUGIN_READY_TIMEOUT_MS },
          )
          .toBe(0);
      } finally {
        await browserContext.close();
      }
    } finally {
      await Promise.all(
        running.map((threadId) => stopThread(harness.api, threadId)),
      );
    }
  });
});
