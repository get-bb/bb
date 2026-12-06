import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createScriptSpool, type ScriptSpool } from "./script-spool.js";

describe("the output a background script has printed so far", () => {
  let directory: string;
  let spool: ScriptSpool;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "bb-script-spool-"));
    spool = createScriptSpool(join(directory, "spool"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("is read in pages by byte offset, each page saying where the next one starts and how much there is", async () => {
    await spool.append("j_1", "first line\n", 1_000);
    await spool.append("j_1", "second line\n", 1_000);
    const first = await spool.read("j_1", 0, 11);
    expect(first).toEqual({
      text: "first line\n",
      offset: 0,
      nextOffset: 11,
      size: 23,
    });
    const second = await spool.read("j_1", first.nextOffset, 1_000);
    expect(second).toMatchObject({ text: "second line\n", nextOffset: 23 });
    expect(await spool.read("j_1", 23, 1_000)).toMatchObject({
      text: "",
      nextOffset: 23,
      size: 23,
    });
    expect(await spool.read("j_none", 0, 10)).toEqual({
      text: "",
      offset: 0,
      nextOffset: 0,
      size: 0,
    });
  });

  it("never splits a character between two pages, and starts a page at a character when the offset is inside one", async () => {
    await spool.append("j_1", "añ€😀z", 1_000);
    const pages: string[] = [];
    let offset = 0;
    for (;;) {
      const page = await spool.read("j_1", offset, 4);
      if (page.nextOffset === offset) {
        break;
      }
      pages.push(page.text);
      offset = page.nextOffset;
    }
    expect(pages.join("")).toBe("añ€😀z");
    expect(pages.every((page) => !page.includes("\uFFFD"))).toBe(true);
    expect(await spool.read("j_1", 2, 100)).toMatchObject({
      text: "€😀z",
      offset: 3,
    });
  });

  it("keeps only what there is room for, cut at a character, and says how many bytes it kept", async () => {
    expect(await spool.append("j_1", "ab€", 4)).toBe(2);
    expect(await spool.append("j_1", "more", 0)).toBe(0);
    expect((await spool.read("j_1", 0, 100)).text).toBe("ab");
  });

  it("is cut back to a length, so that a script run again from its start does not print twice", async () => {
    await spool.append("j_1", "kept\nlost\n", 1_000);
    await spool.cut("j_1", 5);
    await spool.cut("j_1", 50);
    await spool.cut("j_none", 0);
    expect((await spool.read("j_1", 0, 100)).text).toBe("kept\n");
    await spool.remove("j_1");
    await spool.remove("j_1");
    expect((await spool.read("j_1", 0, 100)).size).toBe(0);
  });
});
