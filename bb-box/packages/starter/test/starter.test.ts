/**
 * The starter as an agent gets it, in an empty folder outside the repository with nothing
 * installed, started by the platform from the folder `BB_BOX_APPS` names: one copy as the build
 * left it (`notes`), and one unpacked from `starter.tgz` and renamed by hand (`jots`). Its
 * operations answer through the router for a signed-in member, and its page works in the shell's
 * sandboxed frame, in each engine the run uses (Chromium unless `BB_BOX_ENGINES` says more).
 *
 * One platform for the whole file, so that it holds one block of ports while the platform's and
 * the apps' suites run beside it.
 */
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, launch } from "../../../platform/test/browsers.ts";
import {
  cleanUp,
  frameCall,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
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
  for (const file of ["kit/app-kit.js", "kit/app-kit-frontend.js"]) {
    const text = readFileSync(built(file), "utf8");
    const imported = [...text.matchAll(/^import .* from "([^"]+)";$/gm)].map(
      (match) => match[1]!,
    );
    expect(imported.filter((name) => !isBuiltin(name))).toEqual([]);
    if (file.endsWith("frontend.js")) expect(imported).toEqual([]);
  }
  // The starter carries the very files the kit is.
  for (const [kit, inStarter] of [
    ["kit/app-kit.js", "starter/vendor/app-kit.js"],
    ["kit/app-kit-frontend.js", "starter/public/vendor/app-kit-frontend.js"],
    ["kit/bb-box.css", "starter/public/vendor/bb-box.css"],
  ] as const) {
    expect(readFileSync(built(inStarter))).toEqual(readFileSync(built(kit)));
  }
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
    app: string,
    operation: string,
    input: unknown,
  ) =>
    frameCall(
      platform.url,
      await who.frameToken(app),
      `/api/w/${workspace}/app.local.${app}/${operation}`,
      input,
    );

  test("a member lists and adds, a declared error is one, and the data outlives the backend", async () => {
    expect(await call(bea, "notes", "list", {})).toMatchObject({
      status: 200,
      body: { notes: [] },
    });
    const added = await call(bea, "notes", "add", { text: "  Buy milk " });
    expect(added.status).toBe(200);
    expect(added.body.note).toMatchObject({ text: "Buy milk", by: "Bea" });

    // The error api.json declares for `add`, as the app answered it.
    expect(await call(bea, "notes", "add", { text: "   " })).toMatchObject({
      status: 422,
      body: {
        error: {
          name: "Blank",
          message: "A note needs some words.",
          from: "app",
        },
      },
    });
    // An input that does not fit the schema never reaches the backend.
    expect(await call(bea, "notes", "add", { text: "" })).toMatchObject({
      status: 400,
      body: { error: { name: "InvalidInput", from: "platform" } },
    });

    // The backend is killed; the platform starts it again, and the note is still there.
    const pid = backendPid(platform, notesDir);
    process.kill(pid, "SIGKILL");
    await waitUntil(
      () => (platform.output().match(/\[notes\] ready/g) ?? []).length === 2,
      30_000,
    );
    expect(backendPid(platform, notesDir)).not.toBe(pid);
    const after = await call(bea, "notes", "list", {});
    expect(after.status).toBe(200);
    expect(after.body.notes).toEqual([added.body.note]);
    // Kept in the app's data folder, not its own.
    expect(
      JSON.parse(
        readFileSync(join(platform.dataDir, "apps/notes/notes.json"), "utf8"),
      ),
    ).toEqual([added.body.note]);
  });

  test("the copy unpacked from starter.tgz and renamed by hand runs beside it, on its own", async () => {
    const rail = await ada.call("GET", "/shell/apps");
    expect(JSON.stringify(rail.body)).toContain('"Jots"');
    const texts = async (app: string) =>
      (await call(bea, app, "list", {})).body.notes.map(
        (note: { text: string }) => note.text,
      );
    const before = await texts("notes");
    expect((await call(bea, "jots", "add", { text: "In jots" })).status).toBe(
      200,
    );
    expect(await texts("jots")).toEqual(["In jots"]);
    expect(await texts("notes")).toEqual(before);
    expect(
      (await call(bea, "jots", "add", { text: " " })).body.error.name,
    ).toBe("Blank");

    // Its page and the kit beside it are served at its own address.
    const page = await fetch(`${platform.url}/apps/jots/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('src="app.js"');
    const script = await fetch(`${platform.url}/apps/jots/app.js`);
    expect(await script.text()).toContain(`bb.api("app.local.jots")`);
    const kit = await fetch(
      `${platform.url}/apps/jots/vendor/app-kit-frontend.js`,
    );
    expect(kit.status).toBe(200);
    expect(kit.headers.get("content-type")).toMatch(/javascript/);
  });

  // The page shows what the backend answers, adds through it, says a declared error where it
  // happened, follows the shell's light or dark, and loads at a deep address too.
  test.for(engines)("the page, in %s", async (engine) => {
    const browser = await launch(engine);
    try {
      const context = await browser.newContext({ colorScheme: "dark" });
      await context.addCookies(
        [...ada.cookies].map(([name, value]) => ({
          name,
          value,
          url: platform.url,
        })),
      );
      const page = await context.newPage();
      // Nothing thrown in the shell or the frame.
      const thrown: string[] = [];
      page.on("pageerror", (error) => thrown.push(error.message));
      const before = (await call(ada, "notes", "list", {})).body.notes.length;
      const text = `Buy bread (${engine})`;
      await call(ada, "notes", "add", { text });

      await page.goto(`${platform.url}/`);
      await page
        .getByRole("navigation", { name: "Apps" })
        .getByRole("link", { name: "Notes", exact: true })
        .click();
      const frame = page.frameLocator("iframe.app-frame");
      await frame.getByText("Signed in as Ada.").waitFor();
      const notes = frame.getByRole("list", { name: "Notes" });
      await notes.getByText(text).waitFor();
      expect(await notes.getByRole("listitem").count()).toBe(before + 1);
      // Drawn dark, as the shell is.
      await expect
        .poll(() => frame.locator("html").getAttribute("data-theme"))
        .toBe("dark");

      await frame.getByLabel("New note").fill(`Call the plumber (${engine})`);
      await frame.getByRole("button", { name: "Add" }).click();
      await notes.getByText(`Call the plumber (${engine})`).waitFor();
      expect(await frame.getByLabel("New note").inputValue()).toBe("");
      expect(
        (await call(ada, "notes", "list", {})).body.notes.at(-1),
      ).toMatchObject({ text: `Call the plumber (${engine})`, by: "Ada" });

      // The declared error, said where it happened.
      await frame.getByLabel("New note").fill("   ");
      await frame.getByRole("button", { name: "Add" }).click();
      await frame
        .getByRole("alert")
        .getByText("A note needs some words.")
        .waitFor();

      // A deep address of the app loads the same files, and reads again.
      await page.goto(`${platform.url}/a/notes/some/deep/route`);
      await frame.getByText(`Call the plumber (${engine})`).waitFor();
      expect(thrown).toEqual([]);
      await context.close();
    } finally {
      await browser.close();
    }
  });
});
