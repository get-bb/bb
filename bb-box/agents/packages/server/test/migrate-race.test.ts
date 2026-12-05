// Bringing the app's tables up to date when several callers ask at once: a server's start and its
// first requests (getAuth, the app realm) all call `migrateAppDatabase` on the same database.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppDatabase } from "@bb-box/agents-runtime";
import { openNodeAppDatabase } from "@bb-box/agents-runtime/node";
import { describe, expect, it } from "vitest";
import {
  migrateAppDatabase,
  readMeta,
  schemaVersion,
} from "../src/app/schema.ts";

/** The database, with each read's answer a few turns late, as a busy server's can be. */
function slowReads(db: AppDatabase): AppDatabase {
  const late = async <T>(value: T): Promise<T> => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    return value;
  };
  return {
    run: (sql, ...params) => db.run(sql, ...params),
    get: async (sql, ...params) => late(await db.get(sql, ...params)),
    all: async (sql, ...params) => late(await db.all(sql, ...params)),
    batch: (statements) => db.batch(statements),
  };
}

describe("migrating the app database from several callers at once", () => {
  it("ends at this build's version, where a later call has nothing to do", async () => {
    // The second caller starts some turns after the first, which decides who runs which migration.
    for (let stagger = 0; stagger < 40; stagger++) {
      const { app, database } = openNodeAppDatabase(
        join(mkdtempSync(join(tmpdir(), "dc-migrate-race-")), "app.sqlite"),
      );
      const db = slowReads(app);
      const first = migrateAppDatabase(db);
      for (let turn = 0; turn < stagger; turn++) await Promise.resolve();
      await Promise.all([first, migrateAppDatabase(db)]);
      expect(await readMeta(app, "schema_version")).toBe(
        String(schemaVersion()),
      );
      await migrateAppDatabase(db);
      database.close();
    }
  });
});
