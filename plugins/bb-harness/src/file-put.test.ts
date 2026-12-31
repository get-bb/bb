import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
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
import { createChangeJournal } from "./change-journal.js";
import { createFilePuts, type PutChunk } from "./file-put.js";
import { createFileQueue } from "./file-queue.js";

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

  it("an edit asked for while the file is being put is made to the file that was put", async () => {
    const files = createFileQueue();
    const puts = createFilePuts({ directory: join(directory, "puts"), files });
    const changes = createChangeJournal({
      directory: join(directory, "changes"),
      files,
    });
    const target = join(directory, "notes.txt");
    await writeFile(target, "old text\n");
    const [put, edit] = await Promise.all([
      puts.put(
        chunks("put-0000009", target, Buffer.from("new text\n"), 100)[0]!,
      ),
      changes.edit({
        id: "change-0001",
        path: target,
        oldText: "new",
        newText: "newer",
      }),
    ]);
    expect(put).toMatchObject({ status: "applied" });
    expect(edit).toMatchObject({ status: "applied" });
    expect(await readFile(target, "utf8")).toBe("newer text\n");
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
