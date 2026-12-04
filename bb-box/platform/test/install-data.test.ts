/**
 * Deleting a removed app's data (docs/installing-apps.md, "Removing"): removal keeps the app's
 * own data folder, and the list says so; only the owner deletes it, only once the app is
 * removed, and an app installed again after that starts with none.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { appArchive } from "./archives.ts";
import { cleanUp, Person, withTwo } from "./platform.ts";

afterEach(cleanUp);

const notes = (version: string) =>
  appArchive({
    id: "notes",
    name: "Notes",
    version,
    api: { name: "test.bb.notes", operations: ["hello"] },
  });
const board = appArchive({
  id: "board",
  name: "Board",
  api: { name: "test.bb.board" },
  uses: ["test.bb.notes"],
});

const install = (person: Person, archive: Uint8Array) =>
  person.call("POST", "/shell/apps", archive);
const listed = async (person: Person, id: string) =>
  (await person.call("GET", "/shell/apps/installed")).body.apps.find(
    (app: { id: string }) => app.id === id,
  );

describe("a removed app's data", () => {
  test("is kept and listed; deleted only by the owner, only once removed; gone for good", async () => {
    const { platform, ada, bea } = await withTwo();
    const data = (id: string) => join(platform.dataDir, "apps", id);
    expect((await install(ada, notes("1"))).status).toBe(200);
    expect((await install(ada, board)).status).toBe(200);
    expect(await listed(ada, "notes")).toMatchObject({
      live: 1,
      dataKept: true,
    });

    // Installed: refused, and nothing deleted.
    const installed = await ada.call("DELETE", "/shell/apps/notes/data");
    expect(installed.status).toBe(409);
    expect(installed.body.error).toEqual({
      name: "Conflict",
      message: "Notes is installed: remove it first, then delete its data.",
      from: "platform",
    });
    expect(existsSync(join(data("notes"), "starts.txt"))).toBe(true);

    // Removed with board: both are listed, for their data, with nothing to make live.
    expect(
      (await ada.call("DELETE", "/shell/apps/notes", { with: ["board"] }))
        .status,
    ).toBe(200);
    // Still called by its name, though the files that said it are deleted.
    expect(await listed(ada, "notes")).toMatchObject({
      name: "Notes",
      live: null,
      comesWithBbBox: false,
      dataKept: true,
      versions: [{ n: 1, state: "gone" }],
    });
    expect(await listed(ada, "board")).toMatchObject({
      live: null,
      dataKept: true,
    });

    // Only the owner, from the shell's own page.
    for (const answer of [
      await bea.call("DELETE", "/shell/apps/notes/data"),
      await ada.from("null").call("DELETE", "/shell/apps/notes/data"),
    ]) {
      expect(answer.status).toBe(403);
    }
    expect(
      (await bea.call("DELETE", "/shell/apps/notes/data")).body.error.message,
    ).toBe("Only the owner can do this.");
    expect(existsSync(data("notes"))).toBe(true);

    const deleted = await ada.call("DELETE", "/shell/apps/notes/data");
    expect(deleted.body).toEqual({
      app: "notes",
      version: null,
      message: "The data of Notes is deleted.",
    });
    expect(existsSync(data("notes"))).toBe(false);
    // Board's is its own, and kept.
    expect(existsSync(data("board"))).toBe(true);
    // Nothing of notes is left to list.
    expect(await listed(ada, "notes")).toBeUndefined();
    expect(
      (await ada.call("DELETE", "/shell/apps/notes/data")).body.error,
    ).toMatchObject({
      name: "NotFound",
      message: "There is no data of Notes kept here.",
    });
    // Not an app's id: never a folder outside `<data>/apps`.
    expect(
      (await ada.call("DELETE", "/shell/apps/Notes/data")).body.error.name,
    ).toBe("NotFound");

    // Installed again, it starts with no data: its first start is the only one written.
    expect((await install(ada, notes("1"))).body.version).toBe(2);
    expect(readFileSync(join(data("notes"), "starts.txt"), "utf8")).toBe("1\n");
  });
});
