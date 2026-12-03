import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createFakePluginHost } from "../fake-plugin-host.js";

const TEMP_DIR_ENV_KEYS = ["TMPDIR", "TEMP", "TMP"] as const;
const savedEnv = TEMP_DIR_ENV_KEYS.map((key) => [key, process.env[key]]);
let tempRoot = "";

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "bb-fake-host-storage-test-"));
  for (const key of TEMP_DIR_ENV_KEYS) process.env[key] = tempRoot;
});

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key!];
    else process.env[key!] = value;
  }
  rmSync(tempRoot, { recursive: true, force: true });
});

it("creates no temp dir until the plugin opens storage", async () => {
  const host = createFakePluginHost();
  await host.bb.storage.kv.set("key", "value");
  expect(readdirSync(tempRoot)).toEqual([]);
  await host.harness.dispose();
});

it.each([
  [
    "database()",
    (bb: ReturnType<typeof createFakePluginHost>["bb"]) =>
      bb.storage.database().name,
  ],
  [
    "experimental_directory()",
    (bb: ReturnType<typeof createFakePluginHost>["bb"]) =>
      bb.storage.experimental_directory(),
  ],
])(
  "removes the temp dir %s created when the host is disposed",
  async (_, open) => {
    const host = createFakePluginHost();
    const storageRoot = dirname(open(host.bb));
    expect(dirname(storageRoot)).toBe(tempRoot);
    expect(existsSync(storageRoot)).toBe(true);
    await host.harness.dispose();
    expect(readdirSync(tempRoot)).toEqual([]);
  },
);
