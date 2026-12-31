import { constants } from "node:buffer";
import fs from "node:fs";
import { appendFile, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startHost } from "@get-bb/plugin/testing/host";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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

it.skipIf(process.platform === "win32")(
  "reads the last page even when the file cannot fit in a JS string",
  async () => {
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
      bytes: offset + Buffer.byteLength(tail),
      truncated: false,
    });
  },
);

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
      bytes: Buffer.byteLength(text),
      truncated: offset + MAX_READ_CHARS < text.length,
    });
  }
});

it("reads as much of a large file as of a small one for the same page", async () => {
  const readsFor = async (size: number, offset: number) => {
    const path = join(directory, `sparse-${size}`);
    await writeFile(path, "");
    await truncate(path, size);
    const read = vi.spyOn(fs, "read");
    try {
      const result = await machine.service(MachineHost).read({ path, offset });
      expect(result).toMatchObject({ truncated: true, bytes: size });
      return read.mock.calls.length;
    } finally {
      read.mockRestore();
    }
  };
  for (const offset of [0, MAX_READ_CHARS]) {
    const small = await readsFor(4 * 1024 * 1024, offset);
    expect(small).toBeLessThan(10);
    expect(await readsFor(400 * 1024 * 1024, offset)).toBe(small);
  }
});

it.skipIf(process.platform === "win32")(
  "returns the first page of a file that never ends",
  async () => {
    const result = await machine
      .service(MachineHost)
      .read({ path: "/dev/zero", offset: 0 });
    expect(result).toMatchObject({ status: "read", truncated: true });
  },
);

it.skipIf(process.platform === "win32")(
  "stops reading when the caller gives up",
  async () => {
    const read = vi.spyOn(fs, "read");
    try {
      await machine
        .service(MachineHost)
        .read(
          { path: "/dev/zero", offset: Number.MAX_SAFE_INTEGER - 1 },
          { signal: AbortSignal.timeout(100) },
        )
        .catch(() => undefined);
      await delay(50);
      const reads = read.mock.calls.length;
      expect(reads).toBeGreaterThan(0);
      await delay(100);
      expect(read.mock.calls.length).toBe(reads);
    } finally {
      read.mockRestore();
    }
  },
);
