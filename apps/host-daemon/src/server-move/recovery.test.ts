import fs, { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  readServerImportFile,
  SERVER_CONNECT_HOLD_FILE_NAME,
  SERVER_IMPORT_BACKUP_DIR_NAME,
} from "@bb/server-archive";
import { describe, expect, it, vi } from "vitest";
import { incomingMoveDir, readIncomingMoveState } from "./move-state.js";
import {
  createFixture,
  exists,
  MOVE_ID,
  prepareCommand,
  registerServerMoveFixtureCleanup,
  writeFileWithDirs,
} from "./test-fixture.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

registerServerMoveFixtureCleanup();

async function prepareWithBackups() {
  const fixture = await createFixture();
  const { dataDir } = fixture;
  const backupDir = join(dataDir, SERVER_IMPORT_BACKUP_DIR_NAME);
  const originals = [
    {
      path: "config.json",
      bytes: JSON.stringify({ serverUrl: "https://bb.example.test" }),
    },
    { path: "attachments/project/a.txt", bytes: "local bytes" },
  ];
  for (const file of originals) {
    await writeFileWithDirs(join(dataDir, file.path), file.bytes);
  }
  await fixture.service.prepare(await prepareCommand(fixture));
  expect(
    await readFile(join(dataDir, "attachments/project/a.txt"), "utf8"),
  ).toBe("attachment");

  const abort = () =>
    fixture
      .createService()
      .abort({ type: "server_move.abort", moveId: MOVE_ID });
  const checkOriginals = async () => {
    for (const file of originals) {
      expect(await readFile(join(dataDir, file.path), "utf8")).toBe(file.bytes);
    }
  };
  const retry = async () => {
    await expect(abort()).resolves.toEqual({ ok: true });
    await checkOriginals();
    expect(await exists(join(dataDir, "bb.db"))).toBe(false);
    expect(await exists(join(dataDir, "plugins", "tasks"))).toBe(false);
    expect(await exists(backupDir)).toBe(false);
    expect(await exists(join(dataDir, "server-move-incoming"))).toBe(false);
    expect(await readServerImportFile(dataDir)).toBeNull();
  };
  return { dataDir, backupDir, originals, abort, checkOriginals, retry };
}

describe("prepared server move recovery", () => {
  it("keeps the deletion plan until SQLite sidecars have been removed", async () => {
    const { dataDir, abort, retry } = await prepareWithBackups();
    const prepared = await readIncomingMoveState(dataDir, MOVE_ID);
    const wal = join(dataDir, "bb.db-wal");
    await mkdir(wal);
    await expect(abort()).rejects.toThrow();
    expect(await exists(join(dataDir, "bb.db"))).toBe(false);
    expect(await readIncomingMoveState(dataDir, MOVE_ID)).toEqual(prepared);
    await rm(wal, { recursive: true });
    await retry();
  });

  it.each([
    { failure: "checkpoint", restored: 0 },
    { failure: "first backup", restored: 0 },
    { failure: "second backup", restored: 1 },
  ])(
    "resumes after a failed $failure rename",
    async ({ failure, restored }) => {
      const { dataDir, backupDir, originals, abort, retry } =
        await prepareWithBackups();
      const prepared = await readIncomingMoveState(dataDir, MOVE_ID);
      const statePath = join(incomingMoveDir(dataDir, MOVE_ID), "state.json");
      const failCheckpoint = failure === "checkpoint";
      let moved = 0;
      vi.mocked(rename).mockImplementation(async (from, to) => {
        const restoring = originals.some(
          (file) => from === join(backupDir, file.path),
        );
        if (
          failCheckpoint ? to === statePath : restoring && moved === restored
        ) {
          throw new Error("simulated rename failure");
        }
        await fs.rename(from, to);
        if (restoring) moved++;
      });
      try {
        await expect(abort()).rejects.toThrow("simulated rename failure");
      } finally {
        vi.mocked(rename).mockReset();
      }

      expect(await exists(join(dataDir, "bb.db"))).toBe(false);
      expect(await readIncomingMoveState(dataDir, MOVE_ID)).toEqual(
        failCheckpoint
          ? prepared
          : {
              ...prepared,
              importedEntries: [],
              pendingServer: null,
              preparedAt: null,
            },
      );
      expect(moved).toBe(restored);
      for (const file of originals) {
        const backup = join(backupDir, file.path);
        const local = join(dataDir, file.path);
        const pending = await exists(backup);
        expect(await exists(local)).toBe(!pending);
        expect(await readFile(pending ? backup : local, "utf8")).toBe(
          file.bytes,
        );
      }
      await retry();
    },
  );

  it("keeps restored local files when abort retries after a later cleanup failure", async () => {
    const { dataDir, abort, checkOriginals, retry } =
      await prepareWithBackups();
    const hold = join(dataDir, SERVER_CONNECT_HOLD_FILE_NAME);
    await mkdir(hold);
    await expect(abort()).rejects.toThrow();
    await checkOriginals();
    await rm(hold, { recursive: true });
    await retry();
  });
});
