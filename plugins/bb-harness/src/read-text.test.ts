import { constants } from "node:buffer";
import { appendFile, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "@get-bb/plugin/testing/host";
import { afterAll, beforeAll, expect, it } from "vitest";
import host from "../host.js";
import { MachineHost, MAX_READ_CHARS } from "./machine-contract.js";

const machine = startHost(host);
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "bb-text-page-"));
});

afterAll(async () => {
  await machine.stop();
  await rm(directory, { recursive: true, force: true });
});

it("reads the last page even when the file cannot fit in a JS string", async () => {
  const path = join(directory, "events.log");
  const offset = constants.MAX_STRING_LENGTH + 1;
  const tail = "終わり\n";
  await writeFile(path, "");
  await truncate(path, offset);
  await appendFile(path, tail);

  const result = await machine.service(MachineHost).read({ path, offset });
  expect(result).toEqual({
    status: "read",
    path,
    content: tail,
    chars: offset + tail.length,
    bytes: offset + Buffer.byteLength(tail),
    truncated: false,
  });
});

it("pages by UTF-16 position across a split UTF-8 character", async () => {
  const path = join(directory, "unicode.txt");
  const bom = "\uFEFF";
  const padding = "x".repeat(64 * 1024 - Buffer.byteLength(bom) - 1);
  const text = bom + padding + "🌱" + "文".repeat(MAX_READ_CHARS);
  await writeFile(path, text);
  for (const offset of [
    0,
    text.indexOf("🌱"),
    MAX_READ_CHARS,
    text.length + 1,
  ]) {
    expect(await machine.service(MachineHost).read({ path, offset })).toEqual({
      status: "read",
      path,
      content: text.slice(offset, offset + MAX_READ_CHARS),
      chars: text.length,
      bytes: Buffer.byteLength(text),
      truncated: offset + MAX_READ_CHARS < text.length,
    });
  }
});
