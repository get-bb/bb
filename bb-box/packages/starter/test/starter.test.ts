/**
 * The starter as an agent gets it, in an empty folder outside the repository with nothing
 * installed, started by the platform from the folder `BB_BOX_APPS` names: one copy as the build
 * left it (`notes`), and one unpacked from `starter.tgz` and renamed by hand (`jots`).
 *
 * Its operations answer through the router, with the rules of who may edit and delete which note
 * said by the errors its api.json declares; every change is published on its topic; its data
 * outlives its backend and a new version, and a version that changed the tables cannot be gone
 * back from. Its page, in each engine the run uses (Chromium unless `BB_BOX_ENGINES` says more),
 * is used by two people at once with the keyboard: one adds, edits and deletes, the other sees
 * each arrive; the dialog asks first; a refusal is said where it happened.
 *
 * One platform for the whole file, so that it holds one block of ports while the platform's and
 * the apps' suites run beside it.
 */
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FrameLocator, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, launch } from "../../../platform/test/browsers.ts";
import { isOpen, openEvents } from "../../../platform/test/events.ts";
import {
  cleanUp,
  frameCall,
  type Person,
  type Running,
  tempDir,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { pack } from "../pack.ts";
import {
  appsFolder,
  backendPid,
  built,
  copyStarter,
  filesOf,
  rename,
  unpackStarter,
} from "./helpers.ts";

afterAll(cleanUp);

test("the kit needs nothing but Node: its files import only Node's own modules", () => {
  for (const file of [
    "kit/app-kit.js",
    "kit/app-kit-frontend.js",
    "kit/bb-box.js",
  ]) {
    const text = readFileSync(built(file), "utf8");
    const imported = [...text.matchAll(/^import .* from "([^"]+)";$/gm)].map(
      (match) => match[1]!,
    );
    expect(imported.filter((name) => !isBuiltin(name))).toEqual([]);
    if (!file.endsWith("kit/app-kit.js")) expect(imported).toEqual([]);
  }
  // The starter carries the very files the kit is.
  for (const [kit, inStarter] of [
    ["kit/app-kit.js", "starter/vendor/app-kit.js"],
    ["kit/app-kit-frontend.js", "starter/public/vendor/app-kit-frontend.js"],
    ["kit/bb-box.css", "starter/public/vendor/bb-box.css"],
    ["kit/bb-box.js", "starter/public/vendor/bb-box.js"],
    ["kit/inter.woff2", "starter/public/vendor/inter.woff2"],
    ["kit/inter-license.txt", "starter/public/vendor/inter-license.txt"],
  ] as const) {
    expect(readFileSync(built(inStarter))).toEqual(readFileSync(built(kit)));
  }
  // The page has no styles of its own: the kit's are enough.
  const page = readFileSync(built("starter/public/index.html"), "utf8");
  expect(page).not.toMatch(/<style|style="/);
  expect(readFileSync(built("starter/public/app.js"), "utf8")).not.toMatch(
    /confirm\(|\.style\b/,
  );
});

test("times in words, as a person says them", async () => {
  const { inWords } = (await import(
    String(new URL("../kit/bb-box.js", import.meta.url))
  )) as { inWords: (at: number, now?: number) => string };
  const now = new Date(2026, 11, 4, 15, 30).getTime();
  const ago = (ms: number) => inWords(now - ms, now);
  const minute = 60 * 1000;
  expect(ago(0)).toBe("just now");
  expect(ago(-5000)).toBe("just now");
  expect(ago(59 * 1000)).toBe("just now");
  expect(ago(minute)).toBe("1 minute ago");
  expect(ago(59 * minute)).toBe("59 minutes ago");
  expect(ago(60 * minute)).toBe("1 hour ago");
  expect(ago(23 * 60 * minute)).toBe("23 hours ago");
  expect(inWords(new Date(2026, 11, 3, 9, 0).getTime(), now)).toBe("yesterday");
  const date = (at: Date, year: boolean) =>
    at.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      ...(year ? { year: "numeric" } : {}),
    });
  const earlier = new Date(2026, 11, 1, 9, 0);
  expect(inWords(earlier.getTime(), now)).toBe(date(earlier, false));
  const lastYear = new Date(2025, 6, 14, 9, 0);
  expect(inWords(lastYear.getTime(), now)).toBe(date(lastYear, true));
});

describe("under the platform", () => {
  let platform: Running;
  let ada: Person;
  let bea: Person;
  let workspace: string;
  let notesDir: string;

  beforeAll(async () => {
    const apps = appsFolder();
    notesDir = copyStarter(apps);
    const jots = unpackStarter(apps, "jots-folder");
    expect(filesOf(jots)).toEqual(filesOf(built("starter")));
    rename(jots, "jots", "Jots");
    ({ platform, ada, bea, workspace } = await withTwo({ apps }));
    await platform.waitFor(/\[notes\] ready/);
    await platform.waitFor(/\[jots\] ready/);
  });

  /** A call from `who`'s frame of `app`, to its own API. */
  const call = async (
    who: Person,
    operation: string,
    input: unknown,
    app = "notes",
  ) =>
    frameCall(
      platform.url,
      await who.frameToken(app),
      `/api/w/${workspace}/app.local.${app}/${operation}`,
      input,
    );
  const refusal = (name: string, message: string) => ({
    status: 422,
    body: { error: { name, message, from: "app" } },
  });

  test("a member adds and edits her own notes; another's she may neither edit nor delete, and is told why; the owner deletes any", async () => {
    expect(await call(bea, "list", {})).toMatchObject({
      status: 200,
      body: { notes: [] },
    });
    const before = Date.now();
    const first = (await call(bea, "add", { text: "  Buy milk\nand eggs " }))
      .body.note;
    expect(first).toEqual({
      id: expect.any(String),
      text: "Buy milk\nand eggs",
      author: { id: expect.any(String), name: "Bea" },
      createdAt: expect.any(Number),
    });
    expect(first.createdAt).toBeGreaterThanOrEqual(before);
    const adas = (await call(ada, "add", { text: "The owner's" })).body.note;
    // Newest first.
    expect(
      (await call(bea, "list", {})).body.notes.map(
        (note: { text: string }) => note.text,
      ),
    ).toEqual(["The owner's", "Buy milk\nand eggs"]);

    const edited = await call(bea, "edit", {
      id: first.id,
      text: "Buy oat milk",
    });
    expect(edited.status).toBe(200);
    expect(edited.body.note).toMatchObject({
      id: first.id,
      text: "Buy oat milk",
      createdAt: first.createdAt,
      editedAt: expect.any(Number),
    });

    // The errors api.json declares, as the app answered them.
    expect(await call(bea, "add", { text: " \n " })).toMatchObject(
      refusal("Blank", "A note needs some words."),
    );
    expect(await call(bea, "edit", { id: first.id, text: "" })).toMatchObject(
      refusal("Blank", "A note needs some words."),
    );
    expect(
      await call(bea, "edit", { id: adas.id, text: "Mine now" }),
    ).toMatchObject(
      refusal("NotYours", "Only whoever wrote a note can edit it."),
    );
    expect(await call(bea, "delete", { id: adas.id })).toMatchObject(
      refusal(
        "NotYours",
        "Only whoever wrote a note, or the workspace's owner, can delete it.",
      ),
    );
    // The owner may delete what she did not write, but not edit it.
    expect(
      await call(ada, "edit", { id: first.id, text: "Not hers" }),
    ).toMatchObject(
      refusal("NotYours", "Only whoever wrote a note can edit it."),
    );
    expect(await call(ada, "delete", { id: first.id })).toMatchObject({
      status: 200,
      body: { id: first.id },
    });
    expect(
      await call(bea, "edit", { id: first.id, text: "Too late" }),
    ).toMatchObject(refusal("Gone", "This note was deleted."));
    expect(await call(bea, "delete", { id: first.id })).toMatchObject(
      refusal("Gone", "This note was deleted."),
    );
    // An input that does not fit the schema never reaches the backend.
    expect(await call(bea, "add", { text: "x".repeat(10_001) })).toMatchObject({
      status: 400,
      body: { error: { name: "InvalidInput", from: "platform" } },
    });
    expect((await call(ada, "delete", { id: adas.id })).status).toBe(200);
    expect((await call(bea, "list", {})).body.notes).toEqual([]);
  });

  test("every change is published on the topic: a second caller sees an add, an edit and a delete arrive", async () => {
    const token = await ada.frameToken("notes");
    const events = await openEvents(platform.port, workspace, token);
    if (!isOpen(events)) throw new Error(JSON.stringify(events));
    try {
      const subscribed = await frameCall(
        platform.url,
        token,
        `/api/w/${workspace}/subscribe`,
        { connection: events.connection, topic: "app.local.notes/changes" },
      );
      expect(subscribed.status).toBe(200);
      const heard = () =>
        events.messages
          .filter((message) => message["topic"] === "app.local.notes/changes")
          .map((message) => message["event"]);

      const { note } = (await call(bea, "add", { text: "Live" })).body;
      await events.waitFor(() => heard().length === 1);
      expect(heard()[0]).toEqual({ type: "added", note });

      const edited = (await call(bea, "edit", { id: note.id, text: "Lively" }))
        .body.note;
      await events.waitFor(() => heard().length === 2);
      expect(heard()[1]).toEqual({ type: "edited", note: edited });

      expect((await call(bea, "delete", { id: note.id })).status).toBe(200);
      await events.waitFor(() => heard().length === 3);
      expect(heard()[2]).toEqual({ type: "deleted", id: note.id });

      // A refused change publishes nothing.
      await call(bea, "add", { text: " " });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(heard()).toHaveLength(3);
    } finally {
      events.close();
    }
  });

  test("the data outlives the backend: killed, it starts again with every note", async () => {
    const kept = (await call(bea, "add", { text: "Still here" })).body.note;
    const pid = backendPid(platform, notesDir);
    process.kill(pid, "SIGKILL");
    await waitUntil(
      () => (platform.output().match(/\[notes\] ready/g) ?? []).length === 2,
      30_000,
    );
    expect(backendPid(platform, notesDir)).not.toBe(pid);
    expect((await call(bea, "list", {})).body.notes).toEqual([kept]);
    // Kept in the app's data folder, not its own.
    const db = new DatabaseSync(join(platform.dataDir, "apps/notes/notes.db"), {
      readOnly: true,
    });
    try {
      expect(
        db
          .prepare("SELECT id, text FROM notes")
          .all()
          .map((row) => ({ ...row })),
      ).toEqual([{ id: kept.id, text: "Still here" }]);
    } finally {
      db.close();
    }
  });

  test("the copy unpacked from starter.tgz and renamed by hand runs beside it, on its own", async () => {
    const rail = await ada.call("GET", "/shell/apps");
    expect(JSON.stringify(rail.body)).toContain('"Jots"');
    const texts = async (app: string) =>
      (await call(bea, "list", {}, app)).body.notes.map(
        (note: { text: string }) => note.text,
      );
    const before = await texts("notes");
    expect((await call(bea, "add", { text: "In jots" }, "jots")).status).toBe(
      200,
    );
    expect(await texts("jots")).toEqual(["In jots"]);
    expect(await texts("notes")).toEqual(before);
    expect(
      (await call(bea, "add", { text: " " }, "jots")).body.error.name,
    ).toBe("Blank");

    // Its page and the kit beside it are served at its own address.
    const page = await fetch(`${platform.url}/apps/jots/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('src="app.js"');
    const script = await fetch(`${platform.url}/apps/jots/app.js`);
    expect(await script.text()).toContain(`bb.api("app.local.jots")`);
    for (const [file, type] of [
      ["vendor/app-kit-frontend.js", /javascript/],
      ["vendor/bb-box.js", /javascript/],
      ["vendor/bb-box.css", /css/],
      ["vendor/inter.woff2", /font\/woff2/],
    ] as const) {
      const kit = await fetch(`${platform.url}/apps/jots/${file}`);
      expect(kit.status).toBe(200);
      expect(kit.headers.get("content-type")).toMatch(type);
    }
  });

  /** Opens the app's page as `who`, and waits until its list has been read. */
  const openPage = async (
    browser: Awaited<ReturnType<typeof launch>>,
    who: Person,
    colorScheme: "light" | "dark",
    thrown: string[],
  ) => {
    const context = await browser.newContext({ colorScheme });
    await context.addCookies(
      [...who.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const page = await context.newPage();
    page.on("pageerror", (error) => thrown.push(error.message));
    await page.goto(`${platform.url}/`);
    await page
      .getByRole("navigation", { name: "Apps" })
      .getByRole("link", { name: "Notes", exact: true })
      .click();
    const frame = page.frameLocator("iframe.app-frame");
    await frame.locator("#notes:not(:has(.bb-loading))").waitFor();
    return { page, frame };
  };
  /** The row of the note with these words, in a page's list. */
  const rowOf = (frame: FrameLocator, words: string) =>
    frame
      .getByRole("list", { name: "Notes" })
      .getByRole("listitem")
      .filter({ hasText: words });
  /** What has the focus in the app's frame: its tag and its words or label. */
  const focused = (page: Page) =>
    page
      .frameLocator("iframe.app-frame")
      .locator("html")
      .evaluate(() => {
        const element = document.activeElement as HTMLElement;
        return `${element.tagName.toLowerCase()} ${element.getAttribute("aria-label") ?? element.textContent?.trim() ?? ""}`;
      });

  test.for(engines)(
    "two people with the page open, in %s: one adds, edits and deletes with the keyboard, and the other sees each arrive",
    async (engine) => {
      const browser = await launch(engine);
      const thrown: string[] = [];
      try {
        const adaNote = (
          await call(ada, "add", { text: `The owner's own (${engine})` })
        ).body.note;
        const beas = await openPage(browser, bea, "dark", thrown);
        const adas = await openPage(browser, ada, "light", thrown);
        // Drawn as the shell is, light or dark.
        await expect
          .poll(() => beas.frame.locator("html").getAttribute("data-theme"))
          .toBe("dark");
        await expect
          .poll(() => adas.frame.locator("html").getAttribute("data-theme"))
          .toBe("light");
        // A mark in Ada's frame: had it been loaded again, the mark would be gone.
        await adas.frame
          .locator("html")
          .evaluate(() => ((window as unknown as { mark: number }).mark = 1));

        // Bea writes a note of two lines and sends it with Ctrl+Enter.
        const field = beas.frame.getByLabel("New note");
        await field.click();
        await field.pressSequentially("Pick up the keys");
        await field.press("Enter");
        await field.pressSequentially(`from the front desk (${engine})`);
        await field.press("Control+Enter");
        const text = `Pick up the keys\nfrom the front desk (${engine})`;
        await rowOf(beas.frame, `from the front desk (${engine})`).waitFor();
        // The row by its note's id from here: its words change.
        const id = await rowOf(
          beas.frame,
          `from the front desk (${engine})`,
        ).getAttribute("data-note");
        const mine = beas.frame.locator(`li[data-note="${id}"]`);
        expect(await field.inputValue()).toBe("");
        expect(await focused(beas.page)).toBe("textarea New note");
        expect(await mine.locator(".bb-text").textContent()).toBe(text);
        await mine.getByText("You, just now").waitFor();
        // Ada sees it arrive, by Bea; she may delete it (she is the owner), not edit it.
        const hers = adas.frame.locator(`li[data-note="${id}"]`);
        await hers.getByText("Bea, just now").waitFor();
        expect(await hers.getByRole("button").allTextContents()).toEqual([
          "Delete",
        ]);
        // Bea may neither edit nor delete Ada's.
        const adasRow = rowOf(beas.frame, adaNote.text);
        await adasRow.waitFor();
        expect(await adasRow.getByRole("button").count()).toBe(0);

        // Bea edits it: Edit, the words with the caret at their end, Ctrl+Enter.
        await mine.getByRole("button", { name: "Edit" }).press("Enter");
        expect(await focused(beas.page)).toBe("textarea Note");
        await beas.page.keyboard.type(", by noon");
        await beas.page.keyboard.press("Control+Enter");
        await mine.getByText(/You, just now, edited/).waitFor();
        expect(await mine.locator(".bb-text").textContent()).toBe(
          `${text}, by noon`,
        );
        expect(await focused(beas.page)).toBe("button Edit");
        await hers.locator(".bb-text").getByText(`${text}, by noon`).waitFor();
        await hers.getByText("Bea, just now, edited").waitFor();

        // Escape drops a change; the focus goes back to Edit.
        await mine.getByRole("button", { name: "Edit" }).press("Enter");
        await beas.page.keyboard.type(" and the post");
        await beas.page.keyboard.press("Escape");
        expect(await mine.locator(".bb-text").textContent()).toBe(
          `${text}, by noon`,
        );
        expect(await focused(beas.page)).toBe("button Edit");

        // A refusal is said where it happened, in the row: a note emptied.
        await mine.getByRole("button", { name: "Edit" }).press("Enter");
        await beas.page.keyboard.press("ControlOrMeta+a");
        await beas.page.keyboard.press("Backspace");
        await beas.page.keyboard.press("Control+Enter");
        await mine
          .getByRole("alert")
          .getByText("A note needs some words.")
          .waitFor();
        expect(await focused(beas.page)).toBe("textarea Note");
        await beas.page.keyboard.press("Escape");

        // Delete asks first. Cancel has the focus; Escape closes it, and nothing is deleted.
        await mine.getByRole("button", { name: "Delete" }).press("Enter");
        const dialog = beas.frame.getByRole("alertdialog", {
          name: "Delete this note?",
        });
        await dialog.waitFor();
        await dialog
          .getByText(
            "\u201cPick up the keys\u201d is deleted for everyone. This cannot be undone.",
          )
          .waitFor();
        expect(await focused(beas.page)).toBe("button Cancel");
        await beas.page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        expect(await focused(beas.page)).toBe("button Delete");
        expect(await mine.count()).toBe(1);

        // Asked again, Delete: gone from both pages, and the focus moves on.
        await mine.getByRole("button", { name: "Delete" }).press("Enter");
        await dialog.getByRole("button", { name: "Delete" }).press("Enter");
        await dialog.waitFor({ state: "detached" });
        await mine.waitFor({ state: "detached" });
        await hers.waitFor({ state: "detached" });
        expect(await focused(beas.page)).toBe("textarea New note");

        // Bea is editing a note when Ada deletes it: Bea's words stay, and Save says why it
        // cannot keep them, in the row.
        const second = (
          await call(bea, "add", { text: `Second thoughts (${engine})` })
        ).body.note;
        const editing = beas.frame.locator(`li[data-note="${second.id}"]`);
        await editing.getByRole("button", { name: "Edit" }).click();
        await beas.page.keyboard.type(" and more");
        const doomed = rowOf(adas.frame, second.text);
        await doomed.getByRole("button", { name: "Delete" }).click();
        await adas.frame
          .getByRole("alertdialog")
          .getByRole("button", { name: "Delete" })
          .click();
        await doomed.waitFor({ state: "detached" });
        await beas.frame.getByRole("button", { name: "Save" }).click();
        await editing
          .getByRole("alert")
          .getByText("This note was deleted.")
          .waitFor();
        expect(
          await editing.getByLabel("Note", { exact: true }).inputValue(),
        ).toBe(`${second.text} and more`);
        await editing.getByRole("button", { name: "Cancel" }).click();
        await editing.waitFor({ state: "detached" });

        // Ada's page was never loaded again: every change arrived on the topic.
        expect(
          await adas.frame
            .locator("html")
            .evaluate(() => (window as unknown as { mark?: number }).mark),
        ).toBe(1);

        // A deep address of the app loads the same files, and reads the list again.
        await beas.page.goto(`${platform.url}/a/notes/some/deep/route`);
        await rowOf(beas.frame, adaNote.text).waitFor();
        expect(thrown).toEqual([]);
        await call(ada, "delete", { id: adaNote.id });
      } finally {
        await browser.close();
      }
    },
  );

  test.for(engines)(
    "the page's other states, in %s: a slow start, a list that could not be read, and its backend starting again",
    async (engine) => {
      const browser = await launch(engine);
      const thrown: string[] = [];
      try {
        const context = await browser.newContext();
        await context.addCookies(
          [...bea.cookies].map(([name, value]) => ({
            name,
            value,
            url: platform.url,
          })),
        );
        const page = await context.newPage();
        page.on("pageerror", (error) => thrown.push(error.message));
        // The first read is slow, then refused as when the platform cannot be reached.
        let answered = (): void => undefined;
        const answer = new Promise<void>((resolve) => (answered = resolve));
        await page.route("**/app.local.notes/list", async (route) => {
          await answer;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                name: "Unavailable",
                message: "The platform cannot be reached right now.",
                from: "platform",
              },
            }),
          });
        });
        await page.goto(`${platform.url}/a/notes`);
        const frame = page.frameLocator("iframe.app-frame");
        const list = frame.getByRole("list", { name: "Notes" });
        await list.getByText("Loading notes").waitFor();
        answered();
        await list
          .getByText("The platform cannot be reached right now.")
          .waitFor();
        await page.unroute("**/app.local.notes/list");
        await list.getByRole("button", { name: "Try again" }).click();
        await list.getByText("Still here").waitFor();
        expect(await list.getByText("Loading notes").count()).toBe(0);

        // Its backend stops and starts again: the page says so meanwhile, then says nothing.
        await frame.locator("html").evaluate(() => {
          const notice = document.getElementById("notice")!;
          const said: string[] = [];
          (window as unknown as { said: string[] }).said = said;
          new MutationObserver(() =>
            said.push(notice.textContent ?? ""),
          ).observe(notice, {
            childList: true,
            characterData: true,
            subtree: true,
          });
        });
        const starts = (platform.output().match(/\[notes\] ready/g) ?? [])
          .length;
        process.kill(backendPid(platform, notesDir), "SIGKILL");
        await waitUntil(
          () =>
            (platform.output().match(/\[notes\] ready/g) ?? []).length ===
            starts + 1,
          30_000,
        );
        await expect
          .poll(() =>
            frame
              .locator("html")
              .evaluate(() => (window as unknown as { said: string[] }).said),
          )
          .toEqual([
            "Notes is starting again. Changes will show once it is back.",
            "",
          ]);
        // And changes arrive again.
        await call(ada, "add", { text: `After the start (${engine})` });
        await list.getByText(`After the start (${engine})`).waitFor();
        expect(thrown).toEqual([]);
      } finally {
        await browser.close();
      }
    },
  );

  test("a new version keeps the notes; one whose tables changed cannot be gone back from", async () => {
    const before = (await call(bea, "list", {})).body.notes;
    expect(before.length).toBeGreaterThan(0);
    // Version 2: the starter with one more change to its tables, as an agent would add it.
    const work = tempDir("starter-v2");
    cpSync(notesDir, work, { recursive: true });
    const server = join(work, "server.js");
    const source = readFileSync(server, "utf8");
    const changed = source.replace(
      "    edited_at INTEGER\n  )`,\n];",
      "    edited_at INTEGER\n  )`,\n  `ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,\n];",
    );
    expect(changed).not.toBe(source);
    writeFileSync(server, changed);
    const installed = await ada.call("POST", "/shell/apps", pack(work));
    expect(installed.body).toMatchObject({ app: "notes", version: 2 });
    expect((await call(bea, "list", {})).body.notes).toEqual(before);
    const db = new DatabaseSync(join(platform.dataDir, "apps/notes/notes.db"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: 2,
      });
    } finally {
      db.close();
    }

    // Version 1 cannot read what version 2 made: it does not start, and version 2 stays live.
    const back = await ada.call("POST", "/shell/apps/notes/live", {
      version: 1,
    });
    expect(back.status).toBe(422);
    expect(back.body.error.name).toBe("NotLive");
    expect(back.body.error.message).toContain("Version 2 is live again.");
    expect(back.body.error.message).toContain(
      "These notes were written by a newer version of this app.",
    );
    expect((await call(bea, "list", {})).body.notes).toEqual(before);
  });
});
