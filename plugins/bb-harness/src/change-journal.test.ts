import {
  mkdir,
  mkdtemp,
  readdir,
  lstat,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChangeJournal, type ChangeJournal } from "./change-journal.js";
import { createFileQueue } from "./file-queue.js";

let directory: string;
let file: string;

function journal(
  options: { crashBeforeReplacing?: boolean; keep?: number } = {},
): ChangeJournal {
  return createChangeJournal({
    directory: join(directory, "changes"),
    ...(options.keep === undefined ? {} : { bounds: { keep: options.keep } }),
    ...(options.crashBeforeReplacing === true
      ? {
          beforeFileIsReplaced: () => {
            throw new Error("the worker went away");
          },
        }
      : {}),
  });
}

describe("a file change owned by its id on the machine", () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-change-journal-"));
    file = join(directory, "notes.txt");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")(
    "a change through a symbolic link changes the file it leads to and keeps the link",
    async () => {
      const link = join(directory, "link.txt");
      const direct = join(directory, "links");
      await writeFile(file, "one two\n", { encoding: "utf8", mode: 0o755 });
      await symlink("notes.txt", link);
      await symlink(directory, direct);

      const changes = journal();
      const outcomes = await Promise.all([
        changes.edit({ id: "a", path: link, oldText: "one", newText: "ONE" }),
        changes.edit({ id: "b", path: file, oldText: "two", newText: "TWO" }),
        changes.edit({
          id: "c",
          path: join(direct, "link.txt"),
          oldText: "\n",
          newText: "!\n",
        }),
      ]);
      expect(outcomes.map((outcome) => outcome.status)).toEqual([
        "applied",
        "applied",
        "applied",
      ]);
      expect(await readFile(file, "utf8")).toBe("ONE TWO!\n");
      expect(await readlink(link)).toBe("notes.txt");
      expect((await lstat(file)).mode & 0o777).toBe(0o755);

      const dangling = join(directory, "later.txt");
      await symlink("made.txt", dangling);
      expect(
        await changes.write({ id: "d", path: dangling, content: "new\n" }),
      ).toMatchObject({ status: "applied", created: true });
      expect(await readlink(dangling)).toBe("made.txt");
      expect(await readFile(join(directory, "made.txt"), "utf8")).toBe("new\n");
    },
  );

  it("a write is made once, and asking again returns the first result without touching the file", async () => {
    const first = await journal().write({
      id: "change-0001",
      path: file,
      content: "one\n",
    });
    expect(first).toMatchObject({
      status: "applied",
      path: file,
      created: true,
      bytes: 4,
    });
    await writeFile(file, "changed by someone else\n", "utf8");
    const again = await journal().write({
      id: "change-0001",
      path: file,
      content: "one\n",
    });
    expect(again).toEqual({ ...first, status: "repeated" });
    expect(await readFile(file, "utf8")).toBe("changed by someone else\n");
  });

  it("an edit whose new text contains the old text is applied once, however often it is asked for", async () => {
    await writeFile(file, "alpha beta gamma\n", "utf8");
    const edit = {
      id: "change-0002",
      path: file,
      oldText: "beta",
      newText: "beta beta",
    };
    const first = await journal().edit(edit);
    expect(first).toMatchObject({ status: "applied", created: false });
    expect(await journal().edit(edit)).toEqual({
      ...first,
      status: "repeated",
    });
    expect(await journal().edit(edit)).toEqual({
      ...first,
      status: "repeated",
    });
    expect(await readFile(file, "utf8")).toBe("alpha beta beta gamma\n");
    expect(await journal().edit({ ...edit, id: "change-0003" })).toMatchObject({
      status: "failed",
    });
  });

  it("an edit cut off before the file was replaced is applied by the repeat, and one cut off after it is not applied again", async () => {
    await writeFile(file, "alpha beta gamma\n", "utf8");
    const edit = {
      id: "change-0004",
      path: file,
      oldText: "beta",
      newText: "beta beta",
    };
    expect(
      await journal({ crashBeforeReplacing: true }).edit(edit),
    ).toMatchObject({ status: "failed", error: "the worker went away" });
    expect(await readFile(file, "utf8")).toBe("alpha beta gamma\n");
    expect(await journal().edit(edit)).toMatchObject({ status: "repeated" });
    expect(await readFile(file, "utf8")).toBe("alpha beta beta gamma\n");

    await writeFile(file, "one two three\n", "utf8");
    const second = {
      id: "change-0005",
      path: file,
      oldText: "two",
      newText: "two two",
    };
    await journal({ crashBeforeReplacing: true }).edit(second);
    await writeFile(file, "one two two three\n", "utf8");
    expect(await journal().edit(second)).toMatchObject({
      status: "repeated",
      diff: expect.stringContaining("+one two two three"),
    });
    expect(await readFile(file, "utf8")).toBe("one two two three\n");
  });

  it("the repeat of a change that was cut off leaves alone a file something else changed meanwhile", async () => {
    await writeFile(file, "alpha beta gamma\n", "utf8");
    const edit = {
      id: "change-0006",
      path: file,
      oldText: "beta",
      newText: "BETA",
    };
    await journal({ crashBeforeReplacing: true }).edit(edit);
    await writeFile(file, "alpha beta gamma delta\n", "utf8");
    expect(await journal().edit(edit)).toEqual({
      status: "failed",
      error: `${file} was changed by something else after this change began, so it was not applied again`,
    });
    expect(await readFile(file, "utf8")).toBe("alpha beta gamma delta\n");
  });

  it("says why an edit cannot be made instead of throwing", async () => {
    const changes = journal();
    expect(
      await changes.edit({
        id: "change-0007",
        path: file,
        oldText: "a",
        newText: "b",
      }),
    ).toEqual({ status: "failed", error: `${file} does not exist` });
    await writeFile(file, "a a\n", "utf8");
    expect(
      await changes.edit({
        id: "change-0008",
        path: file,
        oldText: "z",
        newText: "b",
      }),
    ).toEqual({
      status: "failed",
      error: `The text to replace was not found in ${file}`,
    });
    expect(
      await changes.edit({
        id: "change-0009",
        path: file,
        oldText: "a",
        newText: "b",
      }),
    ).toEqual({
      status: "failed",
      error: `The text to replace occurs more than once in ${file}: give more of the lines around it`,
    });
    expect(await readFile(file, "utf8")).toBe("a a\n");
  });

  it("changes to one file asked for together all land, and leave no temporary file", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `<${index}>`);
    await writeFile(file, `${names.join("\n")}\n`, "utf8");
    const changes = journal();
    const outcomes = await Promise.all(
      names.map((name, index) =>
        changes.edit({
          id: `together-${index}`,
          path: index % 2 === 0 ? file : `${directory}/./notes.txt`,
          oldText: name,
          newText: `changed ${index}`,
        }),
      ),
    );
    expect(outcomes.map((outcome) => outcome.status)).toEqual(
      names.map(() => "applied"),
    );
    expect(await readFile(file, "utf8")).toBe(
      `${names.map((_, index) => `changed ${index}`).join("\n")}\n`,
    );
    expect((await readdir(directory)).sort()).toEqual(["changes", "notes.txt"]);
  });

  it("a change that fails does not hold up or fail the next one to the same file", async () => {
    await writeFile(file, "alpha beta\n", "utf8");
    const changes = journal();
    const [refused, made] = await Promise.all([
      changes.edit({
        id: "change-0020",
        path: file,
        oldText: "nowhere",
        newText: "x",
      }),
      changes.edit({
        id: "change-0021",
        path: file,
        oldText: "beta",
        newText: "BETA",
      }),
    ]);
    expect(refused).toMatchObject({ status: "failed" });
    expect(made).toMatchObject({ status: "applied" });
    expect(await readFile(file, "utf8")).toBe("alpha BETA\n");
  });

  it("a file that cannot be replaced fails the change and leaves no temporary file", async () => {
    const outcome = await createChangeJournal({
      directory: join(directory, "changes"),
      files: createFileQueue(),
      beforeFileIsReplaced: async () => {
        await rm(file, { force: true });
        await mkdir(join(file, "inside"), { recursive: true });
      },
    }).write({ id: "change-0022", path: file, content: "text\n" });
    expect(outcome).toMatchObject({ status: "failed" });
    expect((await readdir(directory)).sort()).toEqual(["changes", "notes.txt"]);
  });

  it("forgets the oldest changes past its bound", async () => {
    const changes = journal({ keep: 2 });
    for (const index of [1, 2, 3, 4]) {
      await changes.write({
        id: `change-001${index}`,
        path: file,
        content: `${index}\n`,
      });
      await new Promise((done) => {
        setTimeout(done, 15);
      });
    }
    await changes.sweep();
    expect((await readdir(join(directory, "changes"))).sort()).toEqual([
      "change-0013.json",
      "change-0014.json",
    ]);
  });
});
