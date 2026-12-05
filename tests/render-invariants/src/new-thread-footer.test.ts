import { resolve } from "node:path";
import { getAppSettings, setAppSettings } from "@bb/db";
import { chromium, type Browser } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { createProjectFixture } from "../../integration/helpers/fixtures.js";
import { createIntegrationHarness } from "../../integration/helpers/harness.js";
import { signInBrowserContext } from "./render-session.js";

const PROJECT_NAME = "Very long example project name for the composer";
const executionOptionsFixtureSchema = z.looseObject({
  models: z.array(z.looseObject({})),
});

it("keeps new thread footer controls separate at phone widths", async () => {
  const harness = await createIntegrationHarness({
    staticDir: resolve("../../apps/app/dist-profiling"),
    builtinPlugins: ["composer", "environment-project-checkout", "git"],
  });
  let browser: Browser | undefined;
  try {
    setAppSettings(harness.db, {
      ...getAppSettings(harness.db),
      onboardingCompletedAt: new Date(0).toISOString(),
    });
    const project = await createProjectFixture(harness, { name: PROJECT_NAME });
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 320, height: 720 },
      hasTouch: true,
      isMobile: true,
    });
    await signInBrowserContext(
      context,
      harness.serverUrl,
      harness.server.localAuthorization,
    );
    const page = await context.newPage();
    await page.route(
      `**/projects/${project.id}/default-execution-options*`,
      (route) =>
        route.fulfill({
          json: {
            providerId: "fake",
            model: "fake-model",
            serviceTier: "standard",
            reasoningLevel: "medium",
            permissionMode: "full",
          },
        }),
    );
    await page.route("**/api/v1/system/execution-options*", async (route) => {
      const response = await route.fetch();
      const options = executionOptionsFixtureSchema.parse(
        await response.json(),
      );
      await route.fulfill({
        response,
        json: {
          ...options,
          models: options.models.map((model) => ({
            ...model,
            sessionOptions: [
              {
                id: "preset",
                label: "Preset",
                category: "mode",
                type: "select",
                value: "default",
                values: [
                  { id: "default", label: "Default" },
                  { id: "alternate", label: "Alternate" },
                ],
              },
            ],
          })),
        },
      });
    });
    await page.goto(`${harness.serverUrl}/projects/${project.id}`);
    const footer = page.locator("[data-new-thread-footer]");
    const projectPicker = footer.getByRole("button", { name: /^Project:/ });
    const environment = footer.getByRole("button", { name: "Environment" });
    const branch = footer.getByRole("combobox", { name: "Branch" });
    const options = footer.getByRole("button", { name: "Agent options" });
    const permission = footer.getByRole("button", { name: /Permission mode/ });
    await Promise.all(
      [projectPicker, environment, branch, options, permission].map((control) =>
        control.waitFor({ state: "attached", timeout: 15_000 }),
      ),
    );
    const problems: string[] = [];
    for (const width of [320, 375, 414]) {
      await page.setViewportSize({ width, height: 720 });
      const boxes = await footer.evaluate((element) => {
        const rect = (node: Element) => {
          const { left, right, top, bottom } = node.getBoundingClientRect();
          return { left, right, top, bottom };
        };
        return Array.from(element.querySelectorAll("button"), (button) => ({
          name: button.getAttribute("aria-label"),
          ...rect(button),
          icons: Array.from(button.querySelectorAll("svg"), rect),
        }));
      });
      expect(boxes).toHaveLength(5);
      if (width === 414 && new Set(boxes.map((box) => box.top)).size > 1) {
        problems.push(`${width}px: footer wraps although its controls fit`);
      }
      for (const [index, box] of boxes.entries()) {
        if (box.left >= box.right || box.left < 0 || box.right > width) {
          problems.push(`${width}px: ${box.name} does not fit the viewport`);
        }
        if (
          box.icons.some(
            (icon) => icon.left < box.left || icon.right > box.right,
          )
        ) {
          problems.push(`${width}px: ${box.name} icons overflow their trigger`);
        }
        for (const next of boxes.slice(index + 1)) {
          if (
            box.left < next.right &&
            box.right > next.left &&
            box.top < next.bottom &&
            box.bottom > next.top
          ) {
            problems.push(`${width}px: ${box.name} overlaps ${next.name}`);
          }
        }
      }
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(problems).toEqual([]);
  } finally {
    try {
      await browser?.close();
    } finally {
      await harness.cleanup();
    }
  }
});
