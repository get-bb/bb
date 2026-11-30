import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as cacache from "cacache";
import { afterEach, expect, it, vi } from "vitest";
import {
  compilerCacheMaxAge,
  schedulePrune,
} from "../../react-compiler-cache-prune.js";

const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const script = fileURLToPath(
  new URL("../../react-compiler-cache-prune.ts", import.meta.url),
);

afterEach(() => vi.useRealTimers());

async function temporaryCache() {
  const temporary = resolve(workspace, ".tmp");
  await mkdir(temporary, { recursive: true });
  return mkdtemp(resolve(temporary, "react-compiler-prune-test-"));
}

it("removes expired entries and their unreferenced content, keeping content a recent entry uses or a writer just stored", async () => {
  const directory = await temporaryCache();
  const now = Date.now();
  const expired = now - compilerCacheMaxAge - 60_000;
  try {
    vi.useFakeTimers({ toFake: ["Date"], now: expired });
    await cacache.put(directory, "expired", "expired output");
    await cacache.put(directory, "expired-shared", "shared output");
    vi.useRealTimers();
    await cacache.put(directory, "recent-shared", "shared output");
    await cacache.put(directory, "recent", "recent output");
    async function contentPath(key: string) {
      const info = await cacache.get.info(directory, key);
      if (!info) throw new Error(`Missing ${key}`);
      return info.path;
    }
    const expiredContent = await contentPath("expired");
    await cacache.put(directory, "unindexed", "unindexed output");
    const unindexedContent = await contentPath("unindexed");
    const bucket = createHash("sha256").update("unindexed").digest("hex");
    await rm(
      resolve(
        directory,
        "index-v5",
        bucket.slice(0, 2),
        bucket.slice(2, 4),
        bucket.slice(4),
      ),
    );
    for (const path of [expiredContent, await contentPath("expired-shared")])
      await utimes(path, expired / 1000, expired / 1000);

    await promisify(execFile)(process.execPath, [script, directory]);

    await expect(cacache.get(directory, "expired")).rejects.toThrow();
    await expect(cacache.get(directory, "expired-shared")).rejects.toThrow();
    await expect(stat(expiredContent)).rejects.toThrow();
    await expect(stat(unindexedContent)).resolves.toBeDefined();
    expect(
      (await cacache.get(directory, "recent-shared")).data.toString(),
    ).toBe("shared output");
    expect((await cacache.get(directory, "recent")).data.toString()).toBe(
      "recent output",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);

it("schedules at most one prune a day", async () => {
  const directory = await temporaryCache();
  const now = Date.now();
  try {
    expect(await schedulePrune(directory, now)).toBe(true);
    expect(await schedulePrune(directory, now + 60 * 60 * 1000)).toBe(false);
    expect(await schedulePrune(directory, now + 25 * 60 * 60 * 1000)).toBe(
      true,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
