import { getAppSettings, setAppSettings } from "@bb/db";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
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
});
