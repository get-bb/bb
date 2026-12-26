import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import host from "../host.js";
import { createChangeJournal, type ChangeJournal } from "./change-journal.js";
import { createFilePuts, type FilePuts, type PutChunk } from "./file-put.js";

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

function piece(id: string, path: string, content: string): PutChunk {
  const bytes = Buffer.from(content, "utf8");
  return {
    id,
    path,
    offset: 0,
    data: bytes.toString("base64"),
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

interface Stores {
  changes: ChangeJournal;
  puts: FilePuts;
}

async function whileReplacing<First, Second>(
  first: (stores: Stores) => Promise<First>,
  second: (stores: Stores) => Promise<Second>,
): Promise<[First, Second]> {
  const others: Stores = {
    changes: createChangeJournal({ directory: join(directory, "changes-2") }),
    puts: createFilePuts({ directory: join(directory, "puts-2") }),
  };
  let started: Promise<Second> | undefined;
  const beforeFileIsReplaced = async (): Promise<void> => {
    started = second(others);
    expect(
      await others.changes.write({
        id: "change-elsewhere",
        path: join(directory, "elsewhere.txt"),
        content: "elsewhere\n",
      }),
    ).toMatchObject({ status: "applied" });
  };
  const outcome = await first({
    changes: createChangeJournal({
      directory: join(directory, "changes"),
      beforeFileIsReplaced,
    }),
    puts: createFilePuts({
      directory: join(directory, "puts"),
      beforeFileIsReplaced,
    }),
  });
  if (started === undefined) {
    throw new Error("The first change never came to replacing its file");
  }
  return [outcome, await started];
}

describe("a file change owned by its id on the machine", () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-change-journal-"));
    file = join(directory, "notes.txt");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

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

  describe("two changes to one file at once", () => {
    const first = { id: "change-first", oldText: "one", newText: "ONE" };
    const second = { id: "change-second", oldText: "three", newText: "THREE" };

    beforeEach(async () => {
      await writeFile(file, "one\ntwo\nthree\n", "utf8");
    });

    it("keeps both edits, while a change to another file goes ahead", async () => {
      const outcomes = await whileReplacing(
        ({ changes }) => changes.edit({ ...first, path: file }),
        ({ changes }) => changes.edit({ ...second, path: file }),
      );
      expect(outcomes).toMatchObject([
        { status: "applied" },
        { status: "applied" },
      ]);
      expect(await readFile(file, "utf8")).toBe("ONE\ntwo\nTHREE\n");
    });

    it("makes a write after the edit it came in during", async () => {
      const outcomes = await whileReplacing(
        ({ changes }) => changes.edit({ ...first, path: file }),
        ({ changes }) =>
          changes.write({ id: "change-second", path: file, content: "new\n" }),
      );
      expect(outcomes).toMatchObject([
        { status: "applied" },
        { status: "applied", diff: expect.stringContaining("-ONE") },
      ]);
      expect(await readFile(file, "utf8")).toBe("new\n");
    });

    it("places a put after the edit it came in during", async () => {
      const outcomes = await whileReplacing(
        ({ changes }) => changes.edit({ ...first, path: file }),
        ({ puts }) => puts.put(piece("put-second", file, "put\n")),
      );
      expect(outcomes).toMatchObject([
        { status: "applied" },
        { status: "applied" },
      ]);
      expect(await readFile(file, "utf8")).toBe("put\n");
    });

    it("edits the file a put was placing, not the one before it", async () => {
      const outcomes = await whileReplacing(
        ({ puts }) => puts.put(piece("put-first", file, "zero\nthree\n")),
        ({ changes }) => changes.edit({ ...second, path: file }),
      );
      expect(outcomes).toMatchObject([
        { status: "applied" },
        { status: "applied" },
      ]);
      expect(await readFile(file, "utf8")).toBe("zero\nTHREE\n");
    });

    it("goes on with the next change after one that failed", async () => {
      let next: Promise<unknown> | undefined;
      const failing = createChangeJournal({
        directory: join(directory, "changes"),
        beforeFileIsReplaced: () => {
          next = journal().edit({ ...second, path: file });
          throw new Error("the worker went away");
        },
      });
      expect(await failing.edit({ ...first, path: file })).toEqual({
        status: "failed",
        error: "the worker went away",
      });
      expect(await next).toMatchObject({ status: "applied" });
      expect(await readFile(file, "utf8")).toBe("one\ntwo\nTHREE\n");
    });

    it.skipIf(process.platform === "win32")(
      "keeps both edits when one names the file through a link",
      async () => {
        const link = join(directory, "link.txt");
        await symlink("notes.txt", link);
        const outcomes = await whileReplacing(
          ({ changes }) => changes.edit({ ...first, path: link }),
          ({ changes }) => changes.edit({ ...second, path: file }),
        );
        expect(outcomes).toMatchObject([
          { status: "applied", path: link },
          { status: "applied", path: file },
        ]);
        expect(await readFile(file, "utf8")).toBe("ONE\ntwo\nTHREE\n");
      },
    );

    it.skipIf(process.platform === "win32")(
      "edits a new file that another change is making under a linked directory",
      async () => {
        await mkdir(join(directory, "real"));
        await symlink("real", join(directory, "linked"));
        const outcomes = await whileReplacing(
          ({ changes }) =>
            changes.write({
              id: "change-first",
              path: join(directory, "linked", "new", "a.txt"),
              content: "three\n",
            }),
          ({ changes }) =>
            changes.edit({
              ...second,
              path: join(directory, "real", "new", "a.txt"),
            }),
        );
        expect(outcomes).toMatchObject([
          { status: "applied", created: true },
          { status: "applied" },
        ]);
        expect(
          await readFile(join(directory, "real", "new", "a.txt"), "utf8"),
        ).toBe("THREE\n");
      },
    );
  });

  it("keeps every change the daemon hands over at once, from two data directories, to one file and to new files beside it", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line-${index};`);
    await writeFile(file, `${lines.join("\n")}\n`, "utf8");
    const { handlers } = host as unknown as {
      handlers: Record<
        "edit" | "write" | "putFile",
        (input: object, context: object) => Promise<{ status: string }>
      >;
    };
    const context = (index: number) => ({
      experimental_paths: { dataDir: join(directory, `data-${index % 2}`) },
    });
    const outcomes = await Promise.all([
      ...lines.map((line, index) =>
        handlers.edit(
          {
            id: `change-edit-${index}`,
            path: file,
            oldText: line,
            newText: `changed-${index};`,
          },
          context(index),
        ),
      ),
      handlers.write(
        {
          id: "change-new-a",
          path: join(directory, "new", "a.txt"),
          content: "a",
        },
        context(0),
      ),
      handlers.putFile(
        piece("put-new-b", join(directory, "new", "b.txt"), "b"),
        context(1),
      ),
    ]);
    expect(outcomes.filter((outcome) => outcome.status !== "applied")).toEqual(
      [],
    );
    expect(await readFile(file, "utf8")).toBe(
      `${lines.map((_, index) => `changed-${index};`).join("\n")}\n`,
    );
    expect((await readdir(join(directory, "new"))).sort()).toEqual([
      "a.txt",
      "b.txt",
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "changes the file a link names and keeps the link",
    async () => {
      const link = join(directory, "link.txt");
      await writeFile(file, "old\n", "utf8");
      await symlink("notes.txt", link);
      const changes = journal();
      expect(
        await changes.write({ id: "change-0020", path: link, content: "a\n" }),
      ).toMatchObject({ status: "applied", path: link, created: false });
      expect(await readFile(file, "utf8")).toBe("a\n");
      await chmod(file, 0o664);
      expect(
        await changes.edit({
          id: "change-0021",
          path: link,
          oldText: "a",
          newText: "b",
        }),
      ).toMatchObject({ status: "applied", path: link });
      expect(await readFile(file, "utf8")).toBe("b\n");
      expect((await stat(file)).mode & 0o777).toBe(0o664);
      const puts = createFilePuts({ directory: join(directory, "puts") });
      expect(await puts.put(piece("put-0000020", link, "c\n"))).toMatchObject({
        status: "applied",
        path: link,
      });
      expect(await readFile(file, "utf8")).toBe("c\n");
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32").each([
    ["a file", "missing"],
    ["another file, out of a directory", "missing/../notes.txt"],
    ["a directory itself", "missing/."],
    ["a directory", "missing/"],
    ["itself, out of a directory", "missing/../link.txt"],
  ])(
    "refuses a change through a link to %s that is not there",
    async (_name, names) => {
      const link = join(directory, "link.txt");
      await writeFile(file, "keep\n", "utf8");
      await symlink(names, link);
      const changes = journal();
      const puts = createFilePuts({ directory: join(directory, "puts") });
      const outcomes = [
        await changes.write({ id: "change-0030", path: link, content: "a" }),
        await changes.edit({
          id: "change-0031",
          path: link,
          oldText: "keep",
          newText: "lost",
        }),
        await puts.put(piece("put-0000030", link, "a")),
      ];
      for (const outcome of outcomes) {
        expect(outcome).toEqual({
          status: "failed",
          error: `${link} is a link to a file that does not exist`,
        });
      }
      expect(await readlink(link)).toBe(names);
      expect(await readFile(file, "utf8")).toBe("keep\n");
      expect((await readdir(directory)).sort()).toEqual([
        "link.txt",
        "notes.txt",
        "puts",
      ]);
    },
  );

  it.each(["missing/", "missing/.", "missing/x/.."])(
    "refuses to make a file at %s, which names a directory",
    async (name) => {
      const path = `${directory}/${name}`;
      const puts = createFilePuts({ directory: join(directory, "puts") });
      const refused = {
        status: "failed",
        error: `${path} names a directory, not a file`,
      };
      expect(
        await journal().write({ id: "change-0033", path, content: "a" }),
      ).toEqual(refused);
      expect(await puts.put(piece("put-0000033", path, "a"))).toEqual(refused);
      expect(await readdir(directory)).toEqual(["puts"]);
    },
  );

  it("makes a file at a path that goes through . in a directory that is not there", async () => {
    const path = `${directory}/missing/./x`;
    const puts = createFilePuts({ directory: join(directory, "puts") });
    expect(
      await journal().write({ id: "change-0034", path, content: "a" }),
    ).toMatchObject({ status: "applied", created: true });
    expect(await puts.put(piece("put-0000034", path, "b"))).toMatchObject({
      status: "applied",
      created: false,
    });
    expect(await readFile(join(directory, "missing", "x"), "utf8")).toBe("b");
  });

  it("the repeat of a write that was made returns its result whatever its path is now", async () => {
    const write = { id: "change-0032", path: file, content: "one\n" };
    const first = await journal().write(write);
    await rm(file);
    await mkdir(file);
    expect(await journal().write(write)).toEqual({
      ...first,
      status: "repeated",
    });
    if (process.platform !== "win32") {
      await rm(file, { recursive: true });
      await symlink("missing", file);
      expect(await journal().write(write)).toEqual({
        ...first,
        status: "repeated",
      });
    }
  });

  it.skipIf(process.platform === "win32")(
    "refuses a named pipe instead of waiting for what it gives",
    async () => {
      const pipe = join(directory, "pipe");
      execFileSync("mkfifo", [pipe]);
      const changes = journal();
      const puts = createFilePuts({ directory: join(directory, "puts") });
      const refused = {
        status: "failed",
        error: expect.stringContaining("pipe is not a regular file"),
      };
      expect(await puts.put(piece("put-0000025", pipe, "a"))).toEqual(refused);
      expect(
        await changes.write({ id: "change-0025", path: pipe, content: "a" }),
      ).toEqual(refused);
      expect(
        await changes.edit({
          id: "change-0026",
          path: pipe,
          oldText: "a",
          newText: "b",
        }),
      ).toEqual(refused);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves a file as it is when its directory takes no new file",
    async () => {
      const locked = join(directory, "locked");
      const link = join(directory, "link.txt");
      await mkdir(locked);
      await writeFile(join(locked, "a.txt"), "one\n");
      await symlink(join("locked", "a.txt"), link);
      await chmod(locked, 0o555);
      try {
        expect(
          await journal().edit({
            id: "change-0023",
            path: link,
            oldText: "one",
            newText: "two",
          }),
        ).toEqual({
          status: "failed",
          error: expect.stringContaining("EACCES"),
        });
        expect(await readFile(join(locked, "a.txt"), "utf8")).toBe("one\n");
        expect(await readdir(locked)).toEqual(["a.txt"]);
        expect((await lstat(link)).isSymbolicLink()).toBe(true);
      } finally {
        await chmod(locked, 0o755);
      }
    },
  );

  it("leaves nothing behind when the file cannot be replaced", async () => {
    const taken = join(directory, "taken");
    const puts = createFilePuts({
      directory: join(directory, "puts"),
      beforeFileIsReplaced: () => mkdir(taken),
    });
    expect(await puts.put(piece("put-0000021", taken, "a"))).toMatchObject({
      status: "failed",
    });
    expect((await readdir(directory)).sort()).toEqual(["puts", "taken"]);
  });
});
