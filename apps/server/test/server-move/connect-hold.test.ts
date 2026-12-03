import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getServerDataDir, setServerDataDir } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import {
  readServerConnectHoldFile,
  removeServerConnectHoldFile,
  SERVER_CONNECT_HOLD_FILE_NAME,
  writeServerConnectHoldFile,
} from "@bb/server-archive";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginStartOptions } from "../../src/services/plugins/plugin-service.js";
import {
  CONNECT_HOLD_DETAIL,
  createConnectHold,
  holdConnectForCopiedDataDir,
} from "../../src/services/server-move/connect-hold.js";
import { startServerPlugins } from "../../src/start-server.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

async function makeDataDir(): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-connect-hold-"));
  tempDirs.push(dataDir);
  return dataDir;
}

async function writeHold(dataDir: string): Promise<void> {
  await writeServerConnectHoldFile(dataDir, {
    version: 1,
    reason: "manual-import",
    createdAt: 1,
  });
}

describe("bb connect hold", () => {
  it("holds the builtin connect and bb account plugins while server-connect-hold.json exists, even when it can't be read", async () => {
    const dataDir = await makeDataDir();
    const logger = { warn: vi.fn() };
    const hold = createConnectHold({ dataDir, logger });

    expect(hold).toMatchObject({
      sources: ["builtin:connect", "builtin:bb-account"],
      detail: CONNECT_HOLD_DETAIL,
    });
    expect(await hold.isActive()).toBe(false);

    await writeHold(dataDir);
    expect(await hold.isActive()).toBe(true);

    await writeFile(join(dataDir, SERVER_CONNECT_HOLD_FILE_NAME), "not json");
    expect(await hold.isActive()).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);

    await removeServerConnectHoldFile(dataDir);
    expect(await hold.isActive()).toBe(false);
  });

  it("starts the server's plugins with the data directory's connect hold, then settles registrations and update checks", async () => {
    const dataDir = await makeDataDir();
    await writeHold(dataDir);
    const logger = { error: vi.fn(), warn: vi.fn() };
    const events: string[] = [];
    const starts: Array<PluginStartOptions | undefined> = [];

    await startServerPlugins({
      dataDir,
      logger,
      pluginService: {
        start: async (options) => {
          starts.push(options);
          events.push("start");
        },
        startPeriodicUpdateChecks: () => {
          events.push("update-checks");
        },
      },
      providerRegistry: {
        markRegistrationsSettled: () => {
          events.push("registrations-settled");
        },
      },
    });

    expect(events).toEqual(["start", "registrations-settled", "update-checks"]);
    const hold = starts[0]?.hold;
    expect(hold).toMatchObject({
      sources: ["builtin:connect", "builtin:bb-account"],
      detail: CONNECT_HOLD_DETAIL,
    });
    expect(await hold?.isActive()).toBe(true);
    await removeServerConnectHoldFile(dataDir);
    expect(await hold?.isActive()).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("copied data directory hold", () => {
  it("records a data directory once, then holds bb connect and bb account when the database starts from another one", async () => {
    const original = await realpath(await makeDataDir());
    const copy = await realpath(await makeDataDir());
    const db = createMigratedConnection();
    const logger = { warn: vi.fn() };
    try {
      await holdConnectForCopiedDataDir({
        dataDir: original,
        db,
        logger,
        now: 1,
      });
      await holdConnectForCopiedDataDir({
        dataDir: original,
        db,
        logger,
        now: 2,
      });
      expect(getServerDataDir(db)).toBe(original);
      expect(await readServerConnectHoldFile(original)).toBeNull();

      await holdConnectForCopiedDataDir({ dataDir: copy, db, logger, now: 3 });
      expect(await readServerConnectHoldFile(copy)).toEqual({
        version: 1,
        reason: "copied-data-dir",
        sourceDataDir: original,
        createdAt: 3,
      });
      expect(
        await createConnectHold({ dataDir: copy, logger }).isActive(),
      ).toBe(true);
      expect(getServerDataDir(db)).toBe(copy);

      await removeServerConnectHoldFile(copy);
      await holdConnectForCopiedDataDir({ dataDir: copy, db, logger, now: 4 });
      expect(await readServerConnectHoldFile(copy)).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("treats a symlinked path to the recorded data directory as the same directory", async ({
    skip,
  }) => {
    skip(process.platform === "win32", "symlinks need extra rights on Windows");
    const dataDir = await makeDataDir();
    const parent = await makeDataDir();
    const link = join(parent, "linked");
    await symlink(dataDir, link);
    const db = createMigratedConnection();
    try {
      await holdConnectForCopiedDataDir({
        dataDir,
        db,
        logger: { warn: vi.fn() },
        now: 1,
      });
      await holdConnectForCopiedDataDir({
        dataDir: link,
        db,
        logger: { warn: vi.fn() },
        now: 2,
      });
      expect(await readServerConnectHoldFile(dataDir)).toBeNull();
    } finally {
      db.$client.close();
    }
  });

  it("keeps an existing import hold and its reason when the copied database moves too", async () => {
    const dataDir = await makeDataDir();
    await writeHold(dataDir);
    const db = createMigratedConnection();
    try {
      setServerDataDir(db, "/home/old/.bb");
      await holdConnectForCopiedDataDir({
        dataDir,
        db,
        logger: { warn: vi.fn() },
        now: 5,
      });
      expect(await readServerConnectHoldFile(dataDir)).toEqual({
        version: 1,
        reason: "manual-import",
        createdAt: 1,
      });
      expect(getServerDataDir(db)).toBe(await realpath(dataDir));
    } finally {
      db.$client.close();
    }
  });
});
