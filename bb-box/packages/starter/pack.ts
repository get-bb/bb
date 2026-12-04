/**
 * Packs a folder as a `.tgz` the way an install takes one (docs/installing-apps.md): the folder's
 * files at the top of the archive, plain ustar headers, folders and files only. The same folder
 * always packs to the same bytes: entries in order, one fixed time, no owner, and a file keeps
 * only whether it can be run.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

/** 2026-01-01, for every entry: the time a file was built says nothing about it. */
const time = Date.UTC(2026, 0, 1) / 1000;

const header = (name: string, size: number, mode: number, type: "0" | "5") => {
  if (Buffer.byteLength(name) > 100)
    throw new Error(`${name}: a name in the archive is at most 100 bytes.`);
  const block = Buffer.alloc(512);
  const octal = (value: number, at: number, length: number) =>
    block.write(`${value.toString(8).padStart(length - 1, "0")}\0`, at);
  block.write(name, 0);
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(time, 136, 12);
  block.write("        ", 148);
  block.write(type, 156);
  block.write("ustar\u000000", 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return block;
};

/** The folder at `dir`, packed. */
export const pack = (dir: string) => {
  const blocks: Buffer[] = [];
  const add = (relative: string) => {
    for (const name of readdirSync(join(dir, relative)).sort()) {
      const path = relative === "" ? name : `${relative}/${name}`;
      const stat = statSync(join(dir, path));
      if (stat.isDirectory()) {
        blocks.push(header(`${path}/`, 0, 0o755, "5"));
        add(path);
      } else if (stat.isFile()) {
        const body = readFileSync(join(dir, path));
        blocks.push(
          header(path, body.length, stat.mode & 0o111 ? 0o755 : 0o644, "0"),
          body,
          Buffer.alloc((512 - (body.length % 512)) % 512),
        );
      }
    }
  };
  add("");
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks), { level: 9 });
};
