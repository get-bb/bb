/**
 * Unpacking an app's archive (platform/src/unpack.ts): only files and folders come out, each
 * refusal is one sentence naming the entry, the folder that holds app.json is found, and it is
 * read as it arrives, with no limit of size.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import { unpack } from "../src/unpack.ts";
import { tar, type TarEntry, tgz } from "./archives.ts";
import { cleanUp, tempDir } from "./platform.ts";

afterEach(cleanUp);

const into = () => join(tempDir("unpack"), "out");
/** An archive as an upload gives it: in pieces. */
const arriving = async function* (archive: Uint8Array, piece = 1000) {
  for (let at = 0; at < archive.length; at += piece)
    yield archive.subarray(at, at + piece);
};
const app = { name: "app.json", data: '{"id":"x"}' };

/** The sentence unpacking these entries is refused with, or undefined. */
const refusalOf = async (archive: Uint8Array | AsyncIterable<Uint8Array>) => {
  try {
    await unpack(
      archive instanceof Uint8Array ? arriving(archive) : archive,
      into(),
    );
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
};
const refusedFor = (...entries: TarEntry[]) =>
  refusalOf(tgz([app, ...entries]));

describe("unpacking an app's archive", () => {
  test("files and folders come out; an executable stays executable; the folder holding app.json is found", async () => {
    const out = into();
    const { folder, stripped } = await unpack(
      arriving(
        tgz([
          { name: "package/", type: "5" },
          { name: "package/app.json", data: '{"id":"x"}' },
          { name: "package/bin/", type: "5" },
          { name: "package/bin/run", data: "#!/bin/sh\n", mode: 0o755 },
          { name: "notes.md", prefix: "package/docs", data: "long" },
        ]),
        7,
      ),
      out,
    );
    expect(stripped).toBe("package");
    expect(folder).toBe(join(out, "package"));
    expect(readFileSync(join(folder, "app.json"), "utf8")).toBe('{"id":"x"}');
    expect(statSync(join(folder, "bin/run")).mode & 0o777).toBe(0o755);
    expect(statSync(join(folder, "app.json")).mode & 0o777).toBe(0o644);
    expect(readFileSync(join(folder, "docs/notes.md"), "utf8")).toBe("long");
  });

  test("an archive with the app at its top, ./ or not, is unpacked where it is", async () => {
    const out = into();
    const { folder } = await unpack(
      arriving(
        tgz([
          { name: "./", type: "5" },
          { name: "./app.json", data: "{}" },
          { name: "lib/x.js", data: "x" },
        ]),
      ),
      out,
    );
    expect(folder).toBe(out);
    expect(existsSync(join(out, "app.json"))).toBe(true);
    expect(existsSync(join(out, "lib/x.js"))).toBe(true);
  });

  test("long names from a GNU header and a pax header are read", async () => {
    const out = into();
    const long = `${"d".repeat(120)}/file.txt`;
    const pax = `path=${"p".repeat(110)}/more.txt\n`;
    const record = (body: string) => {
      let length = body.length + 3;
      while (`${length} ${body}`.length !== length) length++;
      return `${length} ${body}`;
    };
    await unpack(
      arriving(
        tgz([
          app,
          { name: "././@LongLink", type: "L", data: `${long}\0` },
          { name: "cut", data: "gnu" },
          { name: "PaxHeader", type: "x", data: record(pax) },
          { name: "cut2", data: "pax" },
        ]),
      ),
      out,
    );
    expect(readFileSync(join(out, long), "utf8")).toBe("gnu");
    expect(readFileSync(join(out, `${"p".repeat(110)}/more.txt`), "utf8")).toBe(
      "pax",
    );
  });

  test("there is no limit of size: an archive larger than memory would like is written as it arrives", async () => {
    // A file of 300 MB of zeros: gzip members one after another unpack as one stream, so the
    // archive is a header, 300 members of a megabyte of zeros each, and the end.
    const header = tar([{ name: "app.json", data: "{}" }]).subarray(0, 1024);
    const big = tar([{ name: "big.bin", data: Buffer.alloc(0) }]).subarray(
      0,
      512,
    );
    // The size in the header says 300 MB: written again, with its checksum.
    const sized = Buffer.from(big);
    sized.write(`${(300 * 1024 * 1024).toString(8).padStart(11, "0")}\0`, 124);
    sized.write("        ", 148);
    let sum = 0;
    for (const byte of sized) sum += byte;
    sized.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    const megabyte = gzipSync(Buffer.alloc(1024 * 1024));
    const archive = async function* () {
      yield gzipSync(Buffer.concat([header, sized]));
      for (let i = 0; i < 300; i++) yield megabyte;
      yield gzipSync(Buffer.alloc(1024));
    };
    const out = into();
    const before = process.memoryUsage().rss;
    await unpack(archive(), out);
    expect(statSync(join(out, "big.bin")).size).toBe(300 * 1024 * 1024);
    // Read and written a piece at a time: nowhere near the 300 MB in memory.
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * 1024 * 1024);
  });

  test("each thing that is not a file or a folder is refused, by its name", async () => {
    expect(
      await refusedFor({ name: "link", type: "2", link: "/etc/passwd" }),
    ).toBe(
      '"link" in the archive is a link: an app\'s folder may hold only files and folders.',
    );
    expect(
      await refusedFor({ name: "hard", type: "1", link: "app.json" }),
    ).toBe(
      '"hard" in the archive is a link: an app\'s folder may hold only files and folders.',
    );
    for (const type of ["3", "4", "6"]) {
      expect(await refusedFor({ name: "dev", type }), type).toBe(
        '"dev" in the archive is not a file or a folder (a device, a pipe, or another kind of entry).',
      );
    }
  });

  test("an absolute path, a path with .., and a name with a control character are refused", async () => {
    expect(await refusedFor({ name: "/etc/cron.d/x", data: "x" })).toBe(
      '"/etc/cron.d/x" in the archive is an absolute path.',
    );
    expect(await refusedFor({ name: "lib/../../x", data: "x" })).toBe(
      '"lib/../../x" in the archive leads out of its folder with "..".',
    );
    expect(await refusedFor({ name: "..", type: "5" })).toBe(
      '".." in the archive leads out of its folder with "..".',
    );
    expect(await refusedFor({ name: "a\\b", data: "x" })).toBe(
      '"a\\\\b" in the archive has a control character or a "\\" in its name.',
    );
    expect(await refusedFor({ name: "a\u0007b", data: "x" })).toBe(
      '"a\\u0007b" in the archive has a control character or a "\\" in its name.',
    );
  });

  test("a file named twice, or a file in the place of a folder, is refused", async () => {
    expect(
      await refusedFor({ name: "a.txt", data: "1" }, { name: "a.txt" }),
    ).toBe('"a.txt" appears twice in the archive.');
    expect(
      await refusedFor({ name: "lib", data: "1" }, { name: "lib/x.js" }),
    ).toBe(
      '"lib/x.js" in the archive is inside, or in the place of, a file of the same name.',
    );
  });

  test("what is not a .tgz, or is cut short, or damaged, or stops arriving, is refused", async () => {
    expect(await refusalOf(Buffer.from("not an archive"))).toBe(
      "The file is not a tar archive packed with gzip (.tgz).",
    );
    expect(await refusalOf(gzipSync(Buffer.from("not a tar either")))).toBe(
      "The archive ends in the middle of a header.",
    );
    expect(await refusalOf(gzipSync(Buffer.alloc(1024, 1)))).toBe(
      "The file is not a tar archive packed with gzip (.tgz).",
    );
    const whole = tar([app, { name: "big.bin", data: "x".repeat(3000) }]);
    expect(await refusalOf(gzipSync(whole.subarray(0, 1024 + 512)))).toBe(
      'The archive ends in the middle of "big.bin".',
    );
    const damaged = Buffer.from(whole);
    damaged[1024 + 3] = 0x41;
    expect(await refusalOf(gzipSync(damaged))).toBe(
      'The archive is damaged after "app.json".',
    );
    // A gzip stream cut off part way.
    const packed = gzipSync(whole);
    expect(await refusalOf(packed.subarray(0, packed.length - 20))).toBe(
      "The file is not a tar archive packed with gzip (.tgz).",
    );
    // The upload itself fails part way (the connection dropped, or the body stopped arriving).
    const dropped = async function* () {
      yield packed.subarray(0, 100);
      throw new Error("aborted");
    };
    expect(await refusalOf(dropped())).toBe(
      "The upload stopped before the whole archive had arrived. Nothing was installed.",
    );
  });
});
