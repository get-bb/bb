import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAppSettings, setAppSettings } from "@bb/db";
import {
  chromium,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProjectFixture } from "../../integration/helpers/fixtures.js";
import {
  createIntegrationHarness,
  type IntegrationHarness,
} from "../../integration/helpers/harness.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const PROFILING_APP_DIST = resolve(repoRoot, "apps/app/dist-profiling");
const SETTLE_TIMEOUT_MS = 30_000;

const DESKTOP: BrowserContextOptions = {
  viewport: { width: 1440, height: 900 },
};
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};
const WIDTHS = [
  ["1440", DESKTOP],
  ["390", PHONE],
] as const;

interface Box {
  top: number;
  height: number;
}

interface Hold {
  release(): void;
}

function holdResponses(
  page: Page,
  pattern: RegExp,
  rewrite?: (body: unknown) => unknown,
): Promise<Hold> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolveRelease) => {
    release = resolveRelease;
  });
  return page
    .route(pattern, async (route) => {
      const response = await route.fetch();
      await released;
      if (rewrite === undefined) {
        await route.fulfill({ response });
        return;
      }
      await route.fulfill({
        response,
        json: rewrite(await response.json()),
      });
    })
    .then(() => ({ release }));
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (box === null) throw new Error(`${selector} is not rendered`);
  return { top: box.y, height: box.height };
}

async function boxesOf(page: Page, selectors: readonly string[]) {
  return Promise.all(selectors.map((selector) => boxOf(page, selector)));
}

async function animatedWithin(page: Page, root: string): Promise<string[]> {
  return page.$$eval(`${root}, ${root} *`, (nodes) =>
    nodes
      .map((node) => getComputedStyle(node).animationName)
      .filter((name) => name !== "none"),
  );
}

function withSecondMachine(body: unknown): unknown {
  if (!Array.isArray(body) || body.length === 0) return body;
  const [first] = body;
  return [
    ...body,
    { ...first, id: `${String(first.id)}-second`, name: "second-machine" },
  ];
}

function withProviderUpdate(body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  return {
    ...body,
    codex: {
      displayName: "Codex",
      executableName: "codex",
      executablePath: "/usr/local/bin/codex",
      installed: true,
      installSource: "npm",
      currentVersion: "0.1.0",
      latestVersion: "0.2.0",
      minimumSupportedVersion: null,
      npmPackageName: "@openai/codex",
      npmGlobalPackageVersion: "0.1.0",
      installAction: {
        kind: "update",
        label: "Update",
        command: "npm i -g @openai/codex",
      },
      needsUpdate: true,
      versionUnsupported: false,
    },
  };
}

describe("settings geometry while data loads", () => {
  let harness: IntegrationHarness;
  let browser: Browser;

  beforeAll(async () => {
    if (!existsSync(resolve(PROFILING_APP_DIST, "index.html"))) {
      throw new Error(
        `${PROFILING_APP_DIST}/index.html is missing. Run: pnpm exec turbo run build:profiling --filter=@bb/app`,
      );
    }
    harness = await createIntegrationHarness({
      staticDir: PROFILING_APP_DIST,
      builtinPlugins: [
        "thread-list",
        "navigation",
        "composer",
        "plugin-api-docs",
      ],
    });
    setAppSettings(harness.db, {
      ...getAppSettings(harness.db),
      onboardingCompletedAt: new Date(0).toISOString(),
    });
    await createProjectFixture(harness, { name: "Geometry project" });
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await harness?.cleanup();
    }
  });

  async function inContext(
    options: BrowserContextOptions,
    run: (page: Page) => Promise<void>,
  ): Promise<void> {
    const context = await browser.newContext(options);
    try {
      await run(await context.newPage());
    } finally {
      await context.close();
    }
  }

  for (const [width, options] of WIDTHS) {
    it(`keeps two remembered machine rows in place while hosts reload at ${width}`, async () => {
      await inContext(options, async (page) => {
        await page.route(/\/api\/v1\/hosts\?/u, async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            json: withSecondMachine(await response.json()),
          });
        });
        await page.goto(`${harness.serverUrl}/settings/machines`);
        await expect
          .poll(() => page.locator("[data-machine-row]").count(), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .toBe(2);
        const settled = await boxesOf(page, [
          "[data-machine-row]",
          '[data-settings-anchor="How devices reach this server"]',
        ]);

        await page.unroute(/\/api\/v1\/hosts\?/u);
        const hold = await holdResponses(
          page,
          /\/api\/v1\/hosts\?/u,
          withSecondMachine,
        );
        await page.reload();
        await page.waitForSelector("[data-machine-row-skeleton]", {
          timeout: SETTLE_TIMEOUT_MS,
        });
        expect(await page.locator("[data-machine-row-skeleton]").count()).toBe(
          2,
        );
        expect(
          await animatedWithin(page, "[data-machine-row-skeleton]"),
        ).toEqual([]);
        const pending = await boxesOf(page, [
          "[data-machine-row-skeleton]",
          '[data-settings-anchor="How devices reach this server"]',
        ]);

        hold.release();
        await expect
          .poll(() => page.locator("[data-machine-row]").count(), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .toBe(2);
        const loaded = await boxesOf(page, [
          "[data-machine-row]",
          '[data-settings-anchor="How devices reach this server"]',
        ]);
        expect(pending).toEqual(settled);
        expect(loaded).toEqual(settled);
      });
    });

    it(`holds each AI service row's height on a first visit at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(
          page,
          /\/api\/v1\/system\/ai-services$/u,
        );
        await page.goto(`${harness.serverUrl}/settings/ai-services`);
        const voice = page.getByRole("button", { name: "Voice input" });
        await expect
          .poll(() => voice.textContent(), { timeout: SETTLE_TIMEOUT_MS })
          .toContain("Loading");
        expect(
          await animatedWithin(page, '[data-settings-anchor="Voice input"]'),
        ).toEqual([]);
        const rows = [
          '[data-settings-anchor="Thread titles"]',
          '[data-settings-anchor="Commit messages"]',
          '[data-settings-anchor="Voice input"]',
        ];
        const pending = await boxesOf(page, rows);

        hold.release();
        await expect
          .poll(() => voice.textContent(), { timeout: SETTLE_TIMEOUT_MS })
          .not.toContain("Loading");
        expect(await boxesOf(page, rows)).toEqual(pending);
      });
    });

    it(`shows project rows and holds their height while machines load at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(page, /\/api\/v1\/hosts\?/u);
        await page.goto(`${harness.serverUrl}/settings/projects`);
        await page.waitForSelector("[data-project-machine-summary-pending]", {
          timeout: SETTLE_TIMEOUT_MS,
        });
        expect(await page.getByText("Geometry project").count()).toBe(1);
        expect(await animatedWithin(page, "[data-project-row]")).toEqual([]);
        const pending = await boxOf(page, "[data-project-row]");

        hold.release();
        await expect
          .poll(
            () =>
              page.locator("[data-project-machine-summary-pending]").count(),
            { timeout: SETTLE_TIMEOUT_MS },
          )
          .toBe(0);
        expect(await boxOf(page, "[data-project-row]")).toEqual(pending);
      });
    });

    it(`keeps later update sections in place when a checking machine needs an update at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(
          page,
          /\/api\/v1\/hosts\/[^/]+\/provider-clis\/status/u,
          withProviderUpdate,
        );
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page.waitForSelector("[data-updates-summary]", {
          timeout: SETTLE_TIMEOUT_MS,
        });
        const domain = '[data-updates-domain="provider-clis"]';
        const pending = await boxOf(page, domain);

        hold.release();
        await page.waitForSelector('[aria-label="Bulk update actions"]', {
          timeout: SETTLE_TIMEOUT_MS,
        });
        expect(await boxOf(page, domain)).toEqual(pending);
      });
    });

    it(`shows provider CLIs as checking, not empty, while machines load at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(page, /\/api\/v1\/hosts\?/u);
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page.waitForSelector("[data-updates-summary]", {
          timeout: SETTLE_TIMEOUT_MS,
        });
        expect(await page.getByText("No machines available.").count()).toBe(0);
        const domain = '[data-updates-domain="provider-clis"]';
        const pending = await boxOf(page, domain);

        hold.release();
        await expect
          .poll(() => page.locator(domain).textContent(), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .not.toContain("Checking");
        expect(await boxOf(page, domain)).toEqual(pending);
      });
    });
  }

  it("keeps the pending plugin header static and in place while the plugin loads", async () => {
    await inContext(DESKTOP, async (page) => {
      const hold = await holdResponses(
        page,
        /\/plugin-app-assets\/[^/]+\/app\.js$/u,
      );
      await page.goto(
        `${harness.serverUrl}/plugins/plugin-api-docs/plugin-api`,
      );
      await page.waitForSelector("[data-plugin-panel-header-pending]", {
        timeout: SETTLE_TIMEOUT_MS,
      });
      expect(
        await animatedWithin(page, "[data-plugin-panel-header-pending]"),
      ).toEqual([]);
      const pending = await boxOf(page, "[data-pane-content]");

      hold.release();
      await expect
        .poll(
          () => page.locator("[data-plugin-panel-header-pending]").count(),
          { timeout: SETTLE_TIMEOUT_MS },
        )
        .toBe(0);
      expect((await boxOf(page, "[data-pane-content]")).top).toBe(pending.top);
    });
  });
});
