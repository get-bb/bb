/**
 * Builds on the Apps page (docs/installing-apps.md, step 3, "Builds"), in Chromium: an upload
 * that is built says so while it builds, with the last lines its build printed; a version's
 * build output is under Versions; an upload whose build fails shows the end of what it printed
 * at once.
 */
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, describe, expect, test } from "vitest";
import { builtArchive, failingBuild, slowBuild } from "./built.ts";
import { engines } from "./engines.ts";
import { cleanUp, type Person, withTwo } from "./platform.ts";

afterAll(cleanUp);

describe.runIf(engines.includes("chromium"))("builds on the Apps page", () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await browser?.close();
  });

  const pageOf = async (person: Person, url: string): Promise<Page> => {
    browser ??= await chromium.launch();
    const context = await browser.newContext();
    await context.addCookies(
      [...person.cookies].map(([name, value]) => ({ name, value, url })),
    );
    return context.newPage();
  };

  test("an upload says it builds and shows the build's last lines; a version's build output is under Versions; a failed build shows the end of its output", async () => {
    const { platform, ada } = await withTwo();
    const page = await pageOf(ada, platform.url);
    await page.goto(`${platform.url}/settings/apps`);
    const apps = page.getByRole("region", { name: "Apps" });
    const upload = (archive: Uint8Array, name: string) =>
      apps.getByLabel("App archive").setInputFiles({
        name,
        mimeType: "application/gzip",
        buffer: Buffer.from(archive),
      });

    await upload(builtArchive({ build: slowBuild }), "shouter-1.tgz");
    const building = apps.locator("[data-upload-building]");
    await building
      .getByText(
        "Building Shouter version 1 from shouter-1.tgz. It goes live once it is built and starts.",
      )
      .waitFor();
    await building.getByText("$ npm install").waitFor();
    await building
      .getByText("made the page and the catalog of version 1")
      .waitFor();
    await apps
      .getByRole("status")
      .filter({ hasText: "Shouter version 1 is live." })
      .waitFor({ timeout: 60_000 });
    expect(await building.count()).toBe(0);

    // Under Versions: what its build printed, behind a disclosure.
    const row = apps.locator('[data-app-row="shouter"]');
    await row.getByRole("button", { name: "More actions for Shouter" }).click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    const versions = page.locator('[data-app-versions="shouter"]');
    const version = (n: number) =>
      versions.locator(`[data-version-row="${n}"]`);
    await version(1)
      .getByRole("button", { name: "What its build printed" })
      .click();
    await version(1)
      .getByText(/added 2 packages/)
      .waitFor();
    await version(1)
      .getByText("made the page and the catalog of version 1")
      .waitFor();
    await page.keyboard.press("Escape");
    await versions.waitFor({ state: "detached" });

    // A build that fails: the sentence, and the end of what it printed, shown at once.
    await upload(
      builtArchive({ version: "2", ...failingBuild }),
      "shouter-2.tgz",
    );
    const sentence =
      'Shouter version 2 was not built: "node fail.mjs" exited with code 3. Version 1 is still live. It printed:';
    await apps
      .getByRole("alert")
      .filter({ hasText: sentence })
      .waitFor({ timeout: 60_000 });
    const end = apps.locator(".apps-printed pre").filter({
      hasText: "the disk is on fire",
    });
    await end.waitFor();
    expect(await end.isVisible()).toBe(true);
    expect(await end.textContent()).toContain("line 50\nthe disk is on fire");
    expect(await end.textContent()).not.toContain("line 10\n");

    // Listed refused among the versions, with what its build printed.
    await row.getByRole("button", { name: "More actions for Shouter" }).click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    await version(2).getByText("Refused", { exact: true }).waitFor();
    await version(2)
      .getByText(
        'Shouter version 2 was not built: "node fail.mjs" exited with code 3. Version 1 is still live.',
        { exact: true },
      )
      .waitFor();
    // Its build output alone says what it printed: no second disclosure with the same lines.
    expect(
      await version(2).getByRole("button", { name: "What it printed" }).count(),
    ).toBe(0);
    await version(2)
      .getByRole("button", { name: "What its build printed" })
      .click();
    await version(2)
      .getByText(/line 1\n/)
      .waitFor();
  });
});
