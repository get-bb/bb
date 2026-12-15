import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChangeJournal, type ChangeOutcome } from "./change-journal.js";
import { createFilePuts, type PutChunk, type PutOutcome } from "./file-put.js";

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function chunks(
  id: string,
  path: string,
  bytes: Uint8Array,
  size: number,
): PutChunk[] {
  const out: PutChunk[] = [];
  for (let offset = 0; offset === 0 || offset < bytes.length; offset += size) {
    out.push({
      id,
      path,
      offset,
      data: Buffer.from(bytes.subarray(offset, offset + size)).toString(
        "base64",
      ),
      size: bytes.length,
      sha256: sha(bytes),
    });
  }
  return out;
}

describe("putting a file on a machine in pieces", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-file-put-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("writes the file once the last piece is in, creating directories, and keeps nothing of the pieces", async () => {
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const bytes = randomBytes(10_000);
    const target = join(directory, "a", "b", "file.bin");
    const pieces = chunks("put-0000001", target, bytes, 4_096);
    expect(await puts.put(pieces[0]!)).toEqual({
      status: "received",
      next: 4_096,
    });
    expect(await puts.put(pieces[1]!)).toEqual({
      status: "received",
      next: 8_192,
    });
    expect(await puts.put(pieces[2]!)).toEqual({
      status: "applied",
      path: target,
      created: true,
      bytes: 10_000,
      diff: "",
    });
    expect(sha(await readFile(target))).toBe(sha(bytes));
    expect(await readdir(join(directory, "puts"))).toEqual([
      "put-0000001.json",
    ]);
  });

  it("does not write twice: a piece sent again after the file was placed answers repeated and leaves the file as it is now", async () => {
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const bytes = randomBytes(100);
    const target = join(directory, "file.bin");
    const [piece] = chunks("put-0000002", target, bytes, 4_096);
    expect(await puts.put(piece!)).toMatchObject({ status: "applied" });
    await writeFile(target, "changed by someone after");
    expect(await puts.put(piece!)).toMatchObject({
      status: "repeated",
      created: true,
    });
    expect(await readFile(target, "utf8")).toBe("changed by someone after");
  });

  it("carries on from pieces sent again after a restart, and refuses a put of another file under the same id", async () => {
    const bytes = randomBytes(9_000);
    const target = join(directory, "again.bin");
    const pieces = chunks("put-0000003", target, bytes, 4_096);
    await createFilePuts({ directory: join(directory, "puts") }).put(
      pieces[0]!,
    );
    const restarted = createFilePuts({ directory: join(directory, "puts") });
    for (const piece of pieces.slice(0, 2)) {
      expect(await restarted.put(piece)).toMatchObject({ status: "received" });
    }
    expect(await restarted.put(pieces[2]!)).toMatchObject({
      status: "applied",
    });
    expect(sha(await readFile(target))).toBe(sha(bytes));
    const other = chunks("put-0000003", target, randomBytes(10), 4_096)[0]!;
    expect(await restarted.put(other)).toMatchObject({ status: "failed" });
  });

  it("places a file whose placing was cut off, and keeps the mode of the file it replaces", async () => {
    const target = join(directory, "tool.sh");
    await writeFile(target, "old");
    await chmod(target, 0o755);
    let cut = true;
    const bytes = Buffer.from("#!/bin/sh\necho new\n");
    const [piece] = chunks("put-0000004", target, bytes, 4_096);
    const first = createFilePuts({
      directory: join(directory, "puts"),
      beforeFileIsReplaced: () => {
        if (cut) {
          throw new Error("the machine went down");
        }
      },
    });
    expect(await first.put(piece!)).toMatchObject({ status: "failed" });
    expect(await readFile(target, "utf8")).toBe("old");
    cut = false;
    expect(await first.put(piece!)).toMatchObject({
      status: "applied",
      created: false,
    });
    expect(await readFile(target, "utf8")).toBe("#!/bin/sh\necho new\n");
    if (process.platform !== "win32") {
      expect((await stat(target)).mode & 0o777).toBe(0o755);
    }
  });

  it("does not place a file again over a change made after it, when its first piece is sent again while it is placed", async () => {
    const target = join(directory, "notes.txt");
    const pieces = chunks("put-0000007", target, Buffer.from("one\ntwo\n"), 4);
    const changes = createChangeJournal({
      directory: join(directory, "changes"),
    });
    const elsewhere = (id: string) =>
      changes.write({ id, path: join(directory, "elsewhere"), content: id });
    let edited: Promise<ChangeOutcome> | undefined;
    let again: Promise<PutOutcome> | undefined;
    const puts = createFilePuts({
      directory: join(directory, "puts"),
      beforeFileIsReplaced: async () => {
        edited = changes.edit({
          id: "change-0001",
          path: target,
          oldText: "two",
          newText: "TWO",
        });
        await elsewhere("change-0002");
        again = puts.put(pieces[0]!);
        await elsewhere("change-0003");
      },
    });
    await puts.put(pieces[0]!);
    expect(await puts.put(pieces[1]!)).toMatchObject({ status: "applied" });
    expect(await edited).toMatchObject({ status: "applied" });
    expect(await again).toMatchObject({ status: "repeated" });
    expect(await readFile(target, "utf8")).toBe("one\nTWO\n");
  });

  it("the repeat of a put that was cut off after the file was replaced leaves alone a change made since", async () => {
    const target = join(directory, "notes.txt");
    const bytes = Buffer.from("one two\n");
    const cutOff = createFilePuts({
      directory: join(directory, "puts"),
      beforeFileIsReplaced: () => {
        throw new Error("the machine went down");
      },
    });
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const [first] = chunks("put-0000008", target, bytes, 4_096);
    await cutOff.put(first!);
    await writeFile(target, bytes);
    expect(await puts.put(first!)).toMatchObject({
      status: "repeated",
      created: true,
    });
    expect(await readdir(join(directory, "puts"))).toEqual([
      "put-0000008.json",
    ]);

    await writeFile(target, "old\n");
    const [second] = chunks("put-0000009", target, bytes, 4_096);
    await cutOff.put(second!);
    await writeFile(target, "one TWO\n");
    expect(await puts.put(second!)).toEqual({
      status: "failed",
      error: `${target} was changed by something else after this change began, so it was not applied again`,
    });
    expect(await readFile(target, "utf8")).toBe("one TWO\n");
  });

  it("says it replaced a file that something else made while the pieces came in", async () => {
    const target = join(directory, "notes.txt");
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const pieces = chunks("put-0000010", target, Buffer.from("put\n"), 2);
    await puts.put(pieces[0]!);
    await writeFile(target, "made meanwhile\n");
    expect(await puts.put(pieces[1]!)).toMatchObject({
      status: "applied",
      created: false,
    });
    expect(await readFile(target, "utf8")).toBe("put\n");
  });

  it("still says it created a file that the version before this one put there", async () => {
    const target = join(directory, "notes.txt");
    const [only] = chunks("put-0000011", target, Buffer.from("put\n"), 4_096);
    await mkdir(join(directory, "puts"));
    await writeFile(
      join(directory, "puts", "put-0000011.json"),
      JSON.stringify({
        state: "done",
        path: target,
        size: only!.size,
        sha256: only!.sha256,
        created: true,
        at: Date.now(),
      }),
    );
    const puts = createFilePuts({ directory: join(directory, "puts") });
    expect(await puts.put(only!)).toMatchObject({
      status: "repeated",
      created: true,
    });
  });

  it("writes nothing when the bytes that arrived are not the file that was sent", async () => {
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const target = join(directory, "bad.bin");
    const [piece] = chunks("put-0000005", target, randomBytes(50), 4_096);
    expect(
      await puts.put({
        ...piece!,
        data: Buffer.from(randomBytes(50)).toString("base64"),
      }),
    ).toMatchObject({ status: "failed" });
    await expect(stat(target)).rejects.toThrow();
  });

  it("puts an empty file", async () => {
    const puts = createFilePuts({ directory: join(directory, "puts") });
    const target = join(directory, "empty");
    const [piece] = chunks("put-0000006", target, new Uint8Array(), 4_096);
    expect(await puts.put(piece!)).toMatchObject({
      status: "applied",
      bytes: 0,
    });
    expect((await stat(target)).size).toBe(0);
  });
});
