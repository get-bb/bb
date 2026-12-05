/**
 * Pictures of the starter's page in the shell, for a person to look at beside the shell's own
 * Settings: not a test. It starts the platform from source with the built starter as `notes`,
 * signs up three people, and writes PNG files into the folder given, in Chromium: the list with
 * notes of different lengths and writers, empty, a note being edited, the question before one is
 * deleted, and a refusal said in place; each in light, in dark and at a phone's width. And
 * Settings, in the same, to set beside them; and the kit's other pieces, as the guide shows them
 * (a list with a detail, a form with a few kinds of field, a table of figures, a notice).
 *
 *   BB_BOX_TEST_PORT=21000 node test/shots.ts <folder>
 *
 * Run `pnpm build` first: the platform serves the built shell, and the starter is `dist/starter`.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  BrowserContextOptions,
  FrameLocator,
  Page,
} from "playwright-core";
import { launch } from "../../../platform/test/browsers.ts";
import {
  cleanUp,
  frameCall,
  Person,
  startPlatform,
  tempDir,
} from "../../../platform/test/platform.ts";
import { built } from "./helpers.ts";

const out = process.argv[2] ?? "/tmp/starter-shots";
mkdirSync(out, { recursive: true });
const wide = { viewport: { width: 1280, height: 860 } };
const phone = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};
const looks = [
  ["light", wide],
  ["dark", { ...wide, colorScheme: "dark" as const }],
  ["phone", phone],
  ["phone-dark", { ...phone, colorScheme: "dark" as const }],
] as const;

const apps = tempDir("starter-shots");
cpSync(built("starter"), join(apps, "notes"), { recursive: true });
// The kit's pieces on a page of their own: the starter renamed, with this page.
const kit = join(apps, "kit");
cpSync(built("starter"), kit, { recursive: true });
const edit = (file: string, change: (text: string) => string) =>
  writeFileSync(join(kit, file), change(readFileSync(join(kit, file), "utf8")));
edit("app.json", (text) =>
  JSON.stringify({ ...JSON.parse(text), id: "kit", name: "Kit" }),
);
edit("api.json", (text) =>
  JSON.stringify({ ...JSON.parse(text), name: "app.local.kit" }),
);
edit("public/app.js", () =>
  [
    'import { connect } from "./vendor/app-kit-frontend.js";',
    'import { when } from "./vendor/bb-box.js";',
    "const bb = await connect();",
    "bb.onTheme((theme) => (document.documentElement.dataset.theme = theme));",
    'document.getElementById("at").replaceChildren("Changed ", when(Date.now() - 3 * 60 * 1000));',
  ].join("\n"),
);
edit("public/index.html", (text) =>
  text.replace(
    /<main[\s\S]*<\/main>/,
    `<main class="bb-sheet"><div class="bb-page">
  <header class="bb-head"><h1>The kit</h1><p class="bb-muted">What bb-box.css draws, as the guide shows it.</p></header>
  <p class="bb-notice" role="status">Reconnecting. Changes will show once the connection is back.</p>
  <section class="bb-section">
    <div class="bb-head"><h2>A list with a detail</h2><p class="bb-muted">Rows that open a page of their own.</p></div>
    <div class="bb-stack"><h3>Rooms</h3>
    <ul class="bb-group" aria-label="Rooms">
      <li><button class="bb-row"><span class="bb-row-text"><span class="bb-row-title">Kitchen</span><span class="bb-small">3 people</span></span></button></li>
      <li><button class="bb-row"><span class="bb-row-text"><span class="bb-row-title">Workshop</span><span class="bb-small" id="at"></span></span></button></li>
    </ul></div>
  </section>
  <section class="bb-section">
    <div class="bb-head"><h2>A form</h2></div>
    <form class="bb-stack">
      <div class="bb-field"><label for="title">Title</label><input id="title" name="title" value="Fix the door" /></div>
      <div class="bb-field"><label for="room">Room</label><span class="bb-small">Where it happens.</span><select id="room" name="room"><option>Kitchen</option><option>Workshop</option></select></div>
      <div class="bb-field"><label for="more">Notes</label><textarea id="more" name="more" placeholder="Anything else"></textarea></div>
      <label class="bb-check"><input type="checkbox" name="private" checked /> Only me</label>
      <div class="bb-actions"><p class="bb-refusal" role="alert">A title needs some words.</p><button type="button" class="bb-quiet">Cancel</button><button type="button">Save a draft</button><button type="button" class="bb-primary">Save</button></div>
    </form>
  </section>
  <section class="bb-section">
    <div class="bb-head"><h2>A table of figures</h2></div>
    <div class="bb-group"><table class="bb-table">
      <tr><th>Month</th><th class="bb-number">Spent</th><th class="bb-number">Left</th></tr>
      <tr><td>October</td><td class="bb-number">1,240.00</td><td class="bb-number">760.00</td></tr>
      <tr><td>November</td><td class="bb-number">980.50</td><td class="bb-number">1,019.50</td></tr>
    </table></div>
  </section>
  <section class="bb-section">
    <div class="bb-head"><h2>Empty and failed</h2></div>
    <ul class="bb-group" aria-label="Nothing"><li class="bb-empty">No rooms yet.</li></ul>
    <ul class="bb-group" aria-label="Failed"><li class="bb-row"><p class="bb-row-text bb-refusal">The platform cannot be reached right now.</p><div class="bb-row-end"><button type="button">Try again</button></div></li></ul>
    <div class="bb-actions"><button type="button" class="bb-danger">Delete the room</button></div>
  </section>
</div></main>`,
  ),
);
const platform = await startPlatform({ apps });
const browser = await launch("chromium");
try {
  await platform.waitFor(/\[notes\] ready/);
  const ada = new Person(platform.url);
  await ada.signUp("Ada Lovelace", "ada@example.com", {
    setup: platform.setupToken!,
  });
  const invite = async (name: string, email: string) => {
    const person = new Person(platform.url);
    const { body } = await ada.call("POST", "/shell/invitations");
    await person.signUp(name, email, { invitation: body.token });
    return person;
  };
  const bea = await invite("Bea Hopper", "bea@example.com");
  const grace = await invite("Grace Ito", "grace@example.com");
  const workspace = (await ada.call("GET", "/shell/me")).body.workspace.id;
  const add = async (who: Person, text: string) =>
    (
      await frameCall(
        platform.url,
        await who.frameToken("notes"),
        `/api/w/${workspace}/app.local.notes/add`,
        { text },
      )
    ).body.note as { id: string };

  const open = async (who: Person, options: BrowserContextOptions) => {
    const context = await browser.newContext(options);
    await context.addCookies(
      [...who.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const page = await context.newPage();
    await page.goto(`${platform.url}/a/notes`);
    const frame = page.frameLocator("iframe.app-frame");
    await frame.locator("#notes:not(:has(.bb-loading))").waitFor();
    await page.waitForTimeout(400);
    return { page, frame };
  };
  const shot = (page: Page, name: string) =>
    page.screenshot({ path: `${out}/starter-${name}.png` });

  for (const [look, options] of looks) {
    const { page } = await open(bea, options);
    await shot(page, `empty-${look}`);
    await page.context().close();
  }

  // Notes of every length, by three people, over some weeks.
  const hour = 60 * 60 * 1000;
  const day = 24 * hour;
  const now = Date.now();
  const seeded: Array<[Person, string, number, number?]> = [
    [
      ada,
      "Wi-Fi for guests: bbx-guest, the password is on the fridge.",
      now - 40 * day,
    ],
    [
      bea,
      "Reading list from the retro: https://example.com/notes/2026/retro/what-we-said-we-would-read-and-never-did-again",
      now - 3 * day,
    ],
    [
      grace,
      "The printer on the second floor jams if you feed it the thick paper. Use the tray on the left, not the one in front, and if it still jams, open the side panel and pull the green lever before you call anyone. It is not broken, only fussy.",
      now - 26 * hour,
    ],
    [
      bea,
      "For the offsite:\n- oat milk\n- coffee beans, the dark ones\n- 40 paper cups\n- name badges",
      now - 2 * hour - 5 * 60 * 1000,
      now - 90 * 60 * 1000,
    ],
    [
      ada,
      "The heating engineer comes Thursday between 9 and 11. Someone needs to be in.",
      now - 20 * 1000,
    ],
  ];
  const db = new DatabaseSync(join(platform.dataDir, "apps/notes/notes.db"));
  const backdate = db.prepare(
    "UPDATE notes SET created_at = ?, edited_at = ? WHERE id = ?",
  );
  for (const [who, text, at, edited] of seeded) {
    const note = await add(who, text);
    backdate.run(at, edited ?? null, note.id);
  }
  db.close();

  /** The note whose words begin so. */
  const row = (frame: FrameLocator, words: string) =>
    frame.locator("li.bb-row").filter({ hasText: words });

  for (const [look, options] of looks) {
    const { page, frame } = await open(bea, options);
    await shot(page, `list-${look}`);

    await row(frame, "For the offsite")
      .getByRole("button", { name: "Edit" })
      .click();
    await frame.getByLabel("Note", { exact: true }).waitFor();
    await frame.getByLabel("Note", { exact: true }).press("End");
    await frame
      .getByLabel("Note", { exact: true })
      .pressSequentially("\n- a long extension lead");
    await page.waitForTimeout(200);
    await shot(page, `editing-${look}`);

    await frame.getByLabel("Note", { exact: true }).fill("  ");
    await frame.getByRole("button", { name: "Save" }).click();
    await frame.getByText("A note needs some words.").waitFor();
    await page.waitForTimeout(200);
    await shot(page, `refusal-${look}`);
    await frame.getByRole("button", { name: "Cancel" }).click();

    await row(frame, "Reading list")
      .getByRole("button", { name: "Delete" })
      .click();
    await frame.getByRole("alertdialog").waitFor();
    await page.waitForTimeout(300);
    await shot(page, `delete-${look}`);
    await frame.getByRole("button", { name: "Cancel" }).click();
    await page.context().close();

    // The shell's own page, to set beside these.
    const settings = await browser.newContext(options);
    await settings.addCookies(
      [...bea.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const shell = await settings.newPage();
    await shell.goto(`${platform.url}/settings/tokens`);
    await shell.getByRole("button", { name: "New token" }).waitFor();
    await shell.waitForTimeout(400);
    await shot(shell, `settings-${look}`);
    await settings.close();

    // Tall enough for every piece: the frame scrolls inside the shell, not the window.
    const sheet = await browser.newContext({
      ...options,
      viewport: { width: options.viewport.width, height: 1500 },
    });
    await sheet.addCookies(
      [...ada.cookies].map(([name, value]) => ({
        name,
        value,
        url: platform.url,
      })),
    );
    const pieces = await sheet.newPage();
    await pieces.goto(`${platform.url}/a/kit`);
    await pieces
      .frameLocator("iframe.app-frame")
      .getByText("Changed 3 minutes ago")
      .waitFor();
    await pieces.waitForTimeout(400);
    await pieces.screenshot({ path: `${out}/starter-kit-${look}.png` });
    await sheet.close();
  }
} finally {
  await browser.close();
  await cleanUp();
}
