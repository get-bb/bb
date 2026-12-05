/**
 * Apps in Settings (docs/installing-apps.md, step 2, piece 10), in Chromium: the owner uploads
 * an app and sees it in the list and the rail; uploads a new version; makes the first live
 * again; is refused, with the sentence and what was printed; removes an app with the apps that
 * depend on it, asked again when that list changed; deletes a removed app's data; removes an
 * app that came with bb box and installs it again; sees what another session changed without a
 * reload. A member sees no Apps section.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, describe, expect, test } from "vitest";
import { appArchive } from "./archives.ts";
import { agentToken, checkoutStarter, gitClient, starterApp } from "./git.ts";
import { engines } from "./engines.ts";
import { appsDir, cleanUp, fixture, type Person, withTwo } from "./platform.ts";

afterAll(cleanUp);

const notes = (
  version: string,
  more: Partial<Parameters<typeof appArchive>[0]> = {},
) =>
  appArchive({
    id: "notes",
    name: "Notes",
    version,
    api: { name: "test.bb.notes", operations: ["hello"] },
    ...more,
  });

const rail = (page: Page) => page.getByRole("navigation", { name: "Apps" });

describe.runIf(engines.includes("chromium"))("Apps in Settings", () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await browser?.close();
  });

  const pageOf = async (person: Person, url: string) => {
    browser ??= await chromium.launch();
    const context = await browser.newContext();
    await context.addCookies(
      [...person.cookies].map(([name, value]) => ({
        name,
        value,
        url,
      })),
    );
    return context.newPage();
  };

  test("the owner installs, replaces, goes back, is refused, removes with dependents, deletes data and installs again", async () => {
    const { platform, ada, bea } = await withTwo({
      apps: appsDir(fixture("apps", "drawn")),
      shortDeadlines: true,
    });
    const page = await pageOf(ada, platform.url);
    await page.goto(`${platform.url}/settings/apps`);
    // A mark on the shell's page: a reload would lose it.
    await page.evaluate(() => {
      (window as unknown as { mark: number }).mark = 1;
    });
    const apps = page.getByRole("region", { name: "Apps" });
    const row = (id: string) => apps.locator(`[data-app-row="${id}"]`);
    const installed = apps.getByRole("region", { name: "Installed" });
    const removed = apps.getByRole("region", { name: "Removed" });
    const upload = (archive: Uint8Array, name: string) =>
      apps.getByLabel("App archive").setInputFiles({
        name,
        mimeType: "application/gzip",
        buffer: Buffer.from(archive),
      });
    const answered = (text: string) =>
      apps.getByRole("status").filter({ hasText: text }).waitFor();

    await installed
      .locator('[data-app-row="drawn"]')
      .getByText("Version 1, came with bb box")
      .waitFor();

    // Uploaded: listed, and in the rail.
    await upload(notes("1"), "notes-1.tgz");
    await answered("Notes version 1 is live.");
    await row("notes").getByText("Version 1, installed by you on").waitFor();
    await rail(page)
      .getByRole("link", { name: "Notes", exact: true })
      .waitFor();

    // A new version: live. The same files again: already live.
    await upload(notes("2"), "notes-2.tgz");
    await answered("Notes version 2 is live.");
    await row("notes").getByText("Version 2, installed by you on").waitFor();
    await upload(notes("2"), "notes-2.tgz");
    await answered("Notes version 2 is already live with these files.");

    // The first made live again, from its versions.
    await row("notes")
      .getByRole("button", { name: "More actions for Notes" })
      .click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    const versions = page.locator('[data-app-versions="notes"]');
    const version = (n: number) =>
      versions.locator(`[data-version-row="${n}"]`);
    await version(2).getByText("Live", { exact: true }).waitFor();
    await version(1)
      .getByRole("button", { name: "Make version 1 live" })
      .click();
    await version(1).getByText("Live", { exact: true }).waitFor();
    expect(await version(2).getByText("Live", { exact: true }).count()).toBe(0);
    await versions.getByRole("button", { name: "Close" }).last().click();
    await row("notes").getByText("Version 1, installed by you on").waitFor();
    expect(
      (await ada.call("GET", "/shell/apps/installed")).body.apps.find(
        (app: { id: string }) => app.id === "notes",
      ).live,
    ).toBe(1);

    // Refused: the sentence, and what it printed behind a disclosure. The page says it waits.
    await upload(notes("3", { backend: "silent" }), "notes-3.tgz");
    await apps.getByText("Installing notes-3.tgz.").waitFor();
    const sentence =
      "Notes version 3 did not go live: It did not answer GET /bb/health within 10 s. Version 1 is live again. It printed:";
    await apps
      .getByRole("alert")
      .filter({ hasText: sentence })
      .waitFor({ timeout: 30_000 });
    const printed = apps.getByRole("button", { name: "What it printed" });
    await printed.click();
    await apps
      .getByText("silent: the database is not where it should be")
      .waitFor();
    // Listed among the versions, refused, with the same words.
    await row("notes")
      .getByRole("button", { name: "More actions for Notes" })
      .click();
    await page.getByRole("menuitem", { name: "Versions" }).click();
    await version(3).getByText("Refused", { exact: true }).waitFor();
    await version(3).getByText(sentence).waitFor();
    expect(
      await version(3)
        .getByRole("button", { name: /^Make version/ })
        .count(),
    ).toBe(0);
    await page.keyboard.press("Escape");
    await versions.waitFor({ state: "detached" });

    // Board uses notes, and wall uses board: installed by another session, seen without a reload.
    expect(
      (
        await ada.call(
          "POST",
          "/shell/apps",
          appArchive({
            id: "board",
            name: "Board",
            api: { name: "test.bb.board" },
            uses: ["test.bb.notes"],
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await ada.call(
          "POST",
          "/shell/apps",
          appArchive({ id: "wall", name: "Wall", uses: ["test.bb.board"] }),
        )
      ).status,
    ).toBe(200);
    await row("board").waitFor();
    await row("wall").waitFor();

    // Removing notes names both; wall is removed elsewhere before the click: asked again.
    await row("notes")
      .getByRole("button", { name: "More actions for Notes" })
      .click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog
      .getByText("Board and Wall depend on it and are removed with it.", {
        exact: false,
      })
      .waitFor();
    expect(
      (await ada.call("DELETE", "/shell/apps/wall", { with: [] })).status,
    ).toBe(200);
    await dialog.getByRole("button", { name: "Remove 3 apps" }).click();
    await dialog
      .getByText("The apps removed with it changed meanwhile.", {
        exact: false,
      })
      .waitFor();
    await dialog
      .getByText("Board depends on it and is removed with it.", {
        exact: false,
      })
      .waitFor();
    await dialog.getByRole("button", { name: "Remove 2 apps" }).click();
    await dialog.waitFor({ state: "detached" });
    await rail(page)
      .getByRole("link", { name: "Notes", exact: true })
      .waitFor({ state: "detached" });
    expect(await installed.locator('[data-app-row="notes"]').count()).toBe(0);
    expect(await installed.locator('[data-app-row="board"]').count()).toBe(0);
    // Their data is kept, and they are listed for it.
    await removed
      .locator('[data-app-row="notes"]')
      .getByText("Its data is kept.")
      .waitFor();
    await removed.locator('[data-app-row="board"]').waitFor();
    expect(existsSync(join(platform.dataDir, "apps/notes/starts.txt"))).toBe(
      true,
    );

    // Its data deleted, for good: gone from the list; board's is its own.
    await row("notes")
      .getByRole("button", { name: "Delete the data of Notes" })
      .click();
    await dialog
      .getByText("cannot be brought back", { exact: false })
      .waitFor();
    await dialog.getByRole("button", { name: "Delete data" }).click();
    await dialog.waitFor({ state: "detached" });
    await row("notes").waitFor({ state: "detached" });
    expect(existsSync(join(platform.dataDir, "apps/notes"))).toBe(false);
    expect(existsSync(join(platform.dataDir, "apps/board"))).toBe(true);

    // An app that came with bb box: removed, then installed again from the list.
    await row("drawn")
      .getByRole("button", { name: "More actions for Drawn" })
      .click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await dialog
      .getByText("It stops and leaves the rail. Its data is kept", {
        exact: false,
      })
      .waitFor();
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await removed
      .locator('[data-app-row="drawn"]')
      .getByText("Came with bb box.", { exact: false })
      .waitFor();
    await rail(page)
      .getByRole("link", { name: "Drawn" })
      .waitFor({ state: "detached" });
    await row("drawn")
      .getByRole("button", { name: "Install Drawn again" })
      .click();
    await installed
      .locator('[data-app-row="drawn"]')
      .getByText("Version 1, came with bb box")
      .waitFor();
    await rail(page).getByRole("link", { name: "Drawn" }).waitFor();
    expect(
      await page.evaluate(() => (window as unknown as { mark?: number }).mark),
    ).toBe(1);

    // A member: no Apps section, and the new route refuses her.
    const member = await pageOf(bea, platform.url);
    await member.goto(`${platform.url}/settings/members`);
    await member.getByRole("region", { name: "People" }).waitFor();
    expect(await member.getByRole("region", { name: "Apps" }).count()).toBe(0);
    expect(await member.getByText("Upload an app").count()).toBe(0);
    const refused = await bea.call("DELETE", "/shell/apps/board/data");
    expect(refused.status).toBe(403);
    expect(existsSync(join(platform.dataDir, "apps/board"))).toBe(true);
  });

  test("a pushed version says so, with its commit; a removed app installs again from its repository, and deleting its data says the repository goes too", async () => {
    const { platform, ada, workspace } = await withTwo({
      apps: appsDir(fixture("apps", "everywhere")),
    });
    await platform.waitFor(/\[everywhere\] ready on/);
    const token = await agentToken(platform, ada, workspace);
    const git = gitClient();
    const dir = starterApp(checkoutStarter, "jot", "Jot");
    await git.ok(dir, ["init", "-q"]);
    await git.ok(dir, ["add", "-A"]);
    await git.ok(dir, ["commit", "-q", "-m", "Jot"]);
    await git.ok(dir, [
      ...git.auth(token),
      "push",
      `${platform.url}/git/jot.git`,
      "HEAD:main",
    ]);
    const commit = (
      await git.ok(dir, ["rev-parse", "--short=7", "HEAD"])
    ).trim();

    const page = await pageOf(ada, platform.url);
    await page.goto(`${platform.url}/settings/apps`);
    const apps = page.getByRole("region", { name: "Apps" });
    const row = (id: string) => apps.locator(`[data-app-row="${id}"]`);
    const removed = apps.getByRole("region", { name: "Removed" });
    await row("jot")
      .getByText(/^Version 1, pushed by you on .+, commit [0-9a-f]{7}$/)
      .waitFor();
    expect(await row("jot").textContent()).toContain(`commit ${commit}`);

    // Removed: its repository is kept, and Install installs the tip of main.
    expect(
      (await ada.call("DELETE", "/shell/apps/jot", { with: [] })).status,
    ).toBe(200);
    await removed
      .locator('[data-app-row="jot"]')
      .getByText("Its repository is kept.", { exact: false })
      .waitFor();
    await row("jot").getByRole("button", { name: "Install Jot again" }).click();
    await row("jot")
      .getByText(/^Version 2, pushed by you on .+, commit [0-9a-f]{7}$/)
      .waitFor();

    // Removed again, its data deleted: the dialog says the repository goes with it.
    expect(
      (await ada.call("DELETE", "/shell/apps/jot", { with: [] })).status,
    ).toBe(200);
    await row("jot")
      .getByRole("button", { name: "Delete the data of Jot" })
      .click();
    const dialog = page.getByRole("alertdialog");
    await dialog
      .getByText("and its repository with every commit pushed to it", {
        exact: false,
      })
      .waitFor();
    await dialog.getByRole("button", { name: "Delete data" }).click();
    await dialog.waitFor({ state: "detached" });
    await row("jot").waitFor({ state: "detached" });
    expect(existsSync(join(platform.dataDir, "git/jot.git"))).toBe(false);
  });
});
