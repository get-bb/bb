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
import { createTestGitRepo } from "../../integration/helpers/seed.js";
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

const TAILSCALE = {
  providerId: "tailscale",
  kind: "private-overlay",
  displayName: "Tailscale",
} as const;

type HostRow = Record<string, unknown> & {
  id: string;
  lifecycle: Record<string, unknown>;
};

function hostRows(body: unknown): HostRow[] {
  if (!Array.isArray(body) || body.length === 0) {
    throw new Error("expected a non-empty host list");
  }
  return body as HostRow[];
}

function withExtraHosts(
  extra: (base: HostRow) => HostRow[],
): (body: unknown) => unknown {
  return (body) => {
    const rows = hostRows(body);
    const [base] = rows;
    return base === undefined ? rows : [...rows, ...extra(base)];
  };
}

const THREE_MACHINES_TWO_ROUTED = withExtraHosts((base) => [
  { ...base, id: `${base.id}-studio`, name: "studio", route: TAILSCALE },
  { ...base, id: `${base.id}-homelab`, name: "homelab", route: TAILSCALE },
]);

const ONE_SANDBOX = withExtraHosts((base) => [
  { ...base, id: `${base.id}-sandbox`, name: "sandbox", type: "ephemeral" },
]);

const SECOND_MACHINE = withExtraHosts((base) => [
  { ...base, id: `${base.id}-mac`, name: "Dev Mac" },
]);

const CREATING_MACHINE = withExtraHosts((base) => [
  {
    ...base,
    id: `${base.id}-creating`,
    name: "Creating machine",
    lifecycle: { ...base.lifecycle, phase: "creating" },
  },
]);

const HOST_LIST = /\/api\/v1\/hosts(\?[^/]*)?$/u;

async function trackTops(page: Page, selectors: readonly string[]) {
  await page.addInitScript((tracked: readonly string[]) => {
    const tops: Record<string, number[]> = {};
    Object.assign(window, { __tops: tops });
    const sample = () => {
      for (const selector of tracked) {
        const node = document.querySelector(selector);
        if (node === null) continue;
        const top = Math.round(node.getBoundingClientRect().top);
        const seen = (tops[selector] ??= []);
        if (seen.at(-1) !== top) seen.push(top);
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, selectors);
}

async function trackedTops(page: Page): Promise<Record<string, number[]>> {
  return page.evaluate(
    () => (window as unknown as { __tops: Record<string, number[]> }).__tops,
  );
}

async function numericStyle(page: Page, selector: string): Promise<string[]> {
  return page.$$eval(selector, (nodes) =>
    nodes.map((node) => getComputedStyle(node).fontVariantNumeric),
  );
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
    for (const name of ["geometry-one", "geometry-two", "geometry-three"]) {
      await createProjectFixture(harness, {
        name,
        path: await createTestGitRepo({
          repoDir: resolve(dirname(harness.repoDir), name),
        }),
      });
    }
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

  const MACHINES =
    'section:has([data-machines-loading]), section:has([aria-label="About the bb server"])';
  const ACCESS = '[data-settings-anchor="How devices reach this server"]';
  const MACHINE_FIXTURES = [
    [
      "three machines, two routed through Tailscale",
      THREE_MACHINES_TWO_ROUTED,
      3,
    ],
    ["one persistent machine and one sandbox", ONE_SANDBOX, 1],
  ] as const;

  for (const [width, options] of WIDTHS) {
    for (const [fixture, rewrite, rows] of MACHINE_FIXTURES) {
      it(`reveals machines top-down with ${fixture} at ${width}`, async () => {
        await inContext(options, async (page) => {
          await trackTops(page, [MACHINES, ACCESS]);
          const hold = await holdResponses(page, HOST_LIST, rewrite);
          await page.goto(`${harness.serverUrl}/settings/machines`);
          await page.getByText("Loading machines…").waitFor({
            timeout: SETTLE_TIMEOUT_MS,
          });
          expect(await page.locator(ACCESS).count()).toBe(0);
          expect(await page.locator("[data-machine-row]").count()).toBe(0);

          hold.release();
          await page.locator(ACCESS).waitFor({ timeout: SETTLE_TIMEOUT_MS });
          expect(await page.locator("[data-machine-row]").count()).toBe(rows);
          await page.waitForTimeout(500);
          const tops = await trackedTops(page);
          expect(tops[MACHINES]).toHaveLength(1);
          expect(tops[ACCESS]).toHaveLength(1);
        });
      });
    }

    it(`keeps a creating machine's place by waiting for the full host list at ${width}`, async () => {
      await inContext(options, async (page) => {
        await trackTops(page, [MACHINES, ACCESS]);
        await page.route(
          /\/api\/v1\/hosts\?includeCreating=false$/u,
          async (route) => {
            await route.fulfill({ response: await route.fetch() });
          },
        );
        const hold = await holdResponses(
          page,
          /\/api\/v1\/hosts\?includeCreating=true$/u,
          CREATING_MACHINE,
        );
        await page.goto(`${harness.serverUrl}/settings/machines`);
        await page.getByText("Loading machines…").waitFor({
          timeout: SETTLE_TIMEOUT_MS,
        });
        await page.waitForTimeout(500);
        expect(await page.locator("[data-machine-row]").count()).toBe(0);
        expect(await page.locator(ACCESS).count()).toBe(0);

        hold.release();
        await page.locator(ACCESS).waitFor({ timeout: SETTLE_TIMEOUT_MS });
        expect(await page.getByText("Creating machine").count()).toBe(1);
        await page.waitForTimeout(500);
        const tops = await trackedTops(page);
        expect(tops[MACHINES]).toHaveLength(1);
        expect(tops[ACCESS]).toHaveLength(1);
      });
    });

    it(`shows the next section once its deadline passes while machines still load at ${width}`, async () => {
      await inContext(options, async (page) => {
        page.on("console", (message) => {
          if (message.text().startsWith("TDR"))
            console.log(Date.now() % 100000, message.text());
        });
        const hold = await holdResponses(page, HOST_LIST);
        await page.goto(`${harness.serverUrl}/settings/machines`);
        await page.getByText("Loading machines…").waitFor({
          timeout: SETTLE_TIMEOUT_MS,
        });
        await page.locator(ACCESS).waitFor({ timeout: 6_000 });
        expect(await page.getByText("Loading machines…").count()).toBe(1);
        hold.release();
      });
    });

    it(`shows machine rows by the deadline when only a secondary input is slow at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(
          page,
          /\/api\/v1\/system\/machine-providers$/u,
        );
        await page.goto(`${harness.serverUrl}/settings/machines`);
        await page.locator("[data-machine-row]").first().waitFor({
          timeout: 8_000,
        });
        expect(await page.getByText("Loading machines…").count()).toBe(0);
        hold.release();
      });
    });

    it(`renders machine project counts and project thread counts with tabular digits at ${width}`, async () => {
      await inContext(options, async (page) => {
        await page.goto(`${harness.serverUrl}/settings/machines`);
        await page
          .locator("[data-machine-project-count]")
          .first()
          .waitFor({ timeout: SETTLE_TIMEOUT_MS });
        for (const style of await numericStyle(
          page,
          "[data-machine-project-count]",
        )) {
          expect(style).toContain("tabular-nums");
        }
        await page.goto(`${harness.serverUrl}/settings/projects`);
        await page
          .locator("[data-project-thread-count]")
          .first()
          .waitFor({ timeout: SETTLE_TIMEOUT_MS });
        const styles = await numericStyle(page, "[data-project-thread-count]");
        expect(styles).toHaveLength(3);
        for (const style of styles) expect(style).toContain("tabular-nums");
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

    it(`keeps each project's row and thread count in place while machines load at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(page, HOST_LIST);
        await page.goto(`${harness.serverUrl}/settings/projects`);
        await page.waitForSelector("[data-project-machine-summary-pending]", {
          timeout: SETTLE_TIMEOUT_MS,
        });
        expect(await page.locator("[data-project-row]").count()).toBe(3);
        expect(await animatedWithin(page, "[data-project-row]")).toEqual([]);
        const counts = () =>
          page.$$eval("[data-project-thread-count]", (nodes) =>
            nodes.map((node) => {
              const box = node.getBoundingClientRect();
              return [box.x, box.y];
            }),
          );
        const pendingRows = await boxesOf(page, ["[data-project-row]"]);
        const pendingCounts = await counts();

        hold.release();
        await expect
          .poll(
            () =>
              page.locator("[data-project-machine-summary-pending]").count(),
            { timeout: SETTLE_TIMEOUT_MS },
          )
          .toBe(0);
        expect(await boxesOf(page, ["[data-project-row]"])).toEqual(
          pendingRows,
        );
        expect(await counts()).toEqual(pendingCounts);
      });
    });

    it(`reveals update sections top-down when two machines need the same CLI update at ${width}`, async () => {
      await inContext(options, async (page) => {
        const status = withProviderUpdate(
          await (
            await fetch(
              `${harness.serverUrl}/api/v1/hosts/${harness.hostId}/provider-clis/status`,
            )
          ).json(),
        );
        await page.route(HOST_LIST, async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            json: SECOND_MACHINE(await response.json()),
          });
        });
        let release: () => void = () => undefined;
        const released = new Promise<void>((resolveRelease) => {
          release = resolveRelease;
        });
        await page.route(
          /\/provider-clis\/status(\?[^/]*)?$/u,
          async (route) => {
            await released;
            await route.fulfill({ json: status });
          },
        );
        const providerClis = '[data-updates-domain="provider-clis"]';
        const preferences = '[data-settings-anchor="Update preferences"]';
        await trackTops(page, [providerClis, preferences]);
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page
          .locator(providerClis)
          .waitFor({ timeout: SETTLE_TIMEOUT_MS });
        expect(await page.locator(providerClis).textContent()).toContain(
          "Checking",
        );
        expect(await page.locator(preferences).count()).toBe(0);

        release();
        await page.locator(preferences).waitFor({ timeout: SETTLE_TIMEOUT_MS });
        expect(
          await page.locator(`${providerClis} [data-updates-machine]`).count(),
        ).toBe(2);
        await page.waitForTimeout(500);
        const tops = await trackedTops(page);
        expect(tops[providerClis]).toHaveLength(1);
        expect(tops[preferences]).toHaveLength(1);
      });
    });

    it(`never shows a partly checked fleet when statuses arrive in reverse order at ${width}`, async () => {
      await inContext(options, async (page) => {
        const statusUrl = `${harness.serverUrl}/api/v1/hosts/${harness.hostId}/provider-clis/status`;
        const status = withProviderUpdate(
          await (await fetch(statusUrl)).json(),
        );
        await page.route(HOST_LIST, async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            json: SECOND_MACHINE(await response.json()),
          });
        });
        let releaseFirst: () => void = () => undefined;
        const firstReleased = new Promise<void>((resolveRelease) => {
          releaseFirst = resolveRelease;
        });
        await page.route(
          /\/provider-clis\/status(\?[^/]*)?$/u,
          async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname.includes(`/hosts/${harness.hostId}/`)) {
              await firstReleased;
            }
            await route.fulfill({ json: status });
          },
        );
        await page.addInitScript(() => {
          const seen: Record<string, number[]> = {};
          const texts: string[] = [];
          Object.assign(window, { __rows: seen, __texts: texts });
          const sample = () => {
            for (const node of document.querySelectorAll(
              "[data-updates-machine]",
            )) {
              const key = node.getAttribute("data-updates-machine") ?? "";
              const top = Math.round(node.getBoundingClientRect().top);
              const tops = (seen[key] ??= []);
              if (tops.at(-1) !== top) tops.push(top);
            }
            const text =
              document.querySelector('[data-updates-domain="provider-clis"]')
                ?.textContent ?? "";
            if (texts.at(-1) !== text) texts.push(text);
            requestAnimationFrame(sample);
          };
          requestAnimationFrame(sample);
        });
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page
          .locator('[data-updates-domain="provider-clis"]')
          .waitFor({ timeout: SETTLE_TIMEOUT_MS });
        await page.waitForTimeout(1_000);
        expect(await page.locator("[data-updates-machine]").count()).toBe(0);

        releaseFirst();
        await expect
          .poll(() => page.locator("[data-updates-machine]").count(), {
            timeout: SETTLE_TIMEOUT_MS,
          })
          .toBe(2);
        await page.waitForTimeout(500);
        const { rows, texts } = await page.evaluate(() => ({
          rows: (window as unknown as { __rows: Record<string, number[]> })
            .__rows,
          texts: (window as unknown as { __texts: string[] }).__texts,
        }));
        for (const tops of Object.values(rows)) expect(tops).toHaveLength(1);
        expect(texts.some((text) => text.includes("nothing to update"))).toBe(
          false,
        );
      });
    });

    it(`holds lower update sections until the automatic check finishes at ${width}`, async () => {
      await inContext(options, async (page) => {
        const cached = {};
        const refreshed = withProviderUpdate(cached);
        await page.route(
          /\/provider-clis\/status(\?[^/]*)?$/u,
          async (route) => {
            const refresh = new URL(route.request().url()).searchParams.has(
              "refresh",
            );
            if (refresh) await new Promise((wait) => setTimeout(wait, 1_500));
            await route.fulfill({ json: refresh ? refreshed : cached });
          },
        );
        const providerClis = '[data-updates-domain="provider-clis"]';
        const preferences = '[data-settings-anchor="Update preferences"]';
        await trackTops(page, [providerClis, preferences]);
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page.locator(preferences).waitFor({ timeout: SETTLE_TIMEOUT_MS });
        expect(
          await page.locator(`${providerClis} [data-updates-machine]`).count(),
        ).toBe(1);
        await page.waitForTimeout(500);
        const tops = await trackedTops(page);
        expect(tops[providerClis]).toHaveLength(1);
        expect(tops[preferences]).toHaveLength(1);
      });
    });

    it(`never calls the fleet empty while machines load at ${width}`, async () => {
      await inContext(options, async (page) => {
        const hold = await holdResponses(page, HOST_LIST);
        await page.goto(`${harness.serverUrl}/settings/updates`);
        await page.getByText("Server", { exact: true }).first().waitFor({
          timeout: SETTLE_TIMEOUT_MS,
        });
        await page.waitForTimeout(500);
        expect(await page.getByText("No machines available.").count()).toBe(0);
        expect(
          await page.locator('[data-updates-domain="provider-clis"]').count(),
        ).toBe(0);
        hold.release();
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
