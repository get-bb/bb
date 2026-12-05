import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadPart } from "@bb-box/agents-protocol";
import type { AppDatabase } from "@bb-box/agents-runtime";
import { openNodeAppDatabase } from "@bb-box/agents-runtime/node";
import { describe, expect, it } from "vitest";
import { migrateAppDatabase } from "../src/app/schema.ts";
import {
  MAX_PARENTS,
  readersOfThread,
  type Role,
  type ThreadAccess,
  threadAccess,
} from "../src/app/access.ts";

// \`threadAccess\` and \`readersOfThread\` as they would be reading the chain a query a thread:
// the one-query versions must decide everything as these do. A row left over from when people
// were invited (a "collaborator") makes nobody more than a reader.

async function legacy_roleOf(
  db: AppDatabase,
  userId: string,
): Promise<Role | undefined> {
  if (
    await db.get(
      "SELECT 1 AS removed FROM agents_removed_people WHERE id = ?",
      userId,
    )
  ) {
    return undefined;
  }
  const row = await db.get<{ role: Role }>(
    "SELECT role FROM agents_people WHERE id = ?",
    userId,
  );
  return row?.role;
}

async function legacy_threadAccess(
  db: AppDatabase,
  userId: string,
  threadId: string,
): Promise<ThreadAccess | undefined> {
  type Row = {
    id: string;
    created_by: string | null;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
    part: ThreadPart | null;
  };
  const read = (id: string) =>
    db.get<Row>(
      `SELECT t.id, t.created_by, t.owner_id, t.private, t.parent_id, u.role AS part
         FROM agents_threads t
         LEFT JOIN agents_thread_users u ON u.thread_id = t.id AND u.user_id = ?
        WHERE t.id = ?`,
      userId,
      id,
    );
  const row = await read(threadId);
  if (row === undefined) return undefined;
  const role = await legacy_roleOf(db, userId);
  if (role === undefined) return undefined;
  const owns = row.owner_id === userId;
  // A thread another thread started is no more open than the thread that started it: under a
  // private thread it is private, whatever its own row says.
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = await read(parentId);
    if (parent === undefined) {
      parentId = null;
      break;
    }
    if (parent.private === 1) hidden = true;
    parentId = parent.parent_id;
  }
  if (parentId !== null) hidden = true;
  // Its creator alone writes; a private thread is theirs alone to read too.
  if (hidden && !owns) return undefined;
  return {
    id: row.id,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    private: hidden,
    role,
    part: owns ? "owner" : row.part === "watcher" ? "watcher" : null,
    writes: owns,
  };
}

async function legacy_readersOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<{ only: string[] | null } | undefined> {
  type Row = {
    owner_id: string | null;
    private: number;
    parent_id: string | null;
  };
  const read = (id: string) =>
    db.get<Row>(
      "SELECT owner_id, private, parent_id FROM agents_threads WHERE id = ?",
      id,
    );
  const row = await read(threadId);
  if (row === undefined) return undefined;
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = await read(parentId);
    if (parent === undefined) {
      parentId = null;
      break;
    }
    if (parent.private === 1) hidden = true;
    parentId = parent.parent_id;
  }
  if (parentId !== null) hidden = true;
  if (!hidden) return { only: null };
  return { only: row.owner_id === null ? [] : [row.owner_id] };
}

/** A small deterministic random number generator, so that a failure can be run again. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

async function database(): Promise<AppDatabase> {
  const { app } = openNodeAppDatabase(
    join(mkdtempSync(join(tmpdir(), "dc-chain-")), "app.sqlite"),
  );
  await migrateAppDatabase(app);
  return app;
}

const PEOPLE = ["sawyer", "maya", "jon", "priya"];
// "collaborator" is no part any more: a row left over from when people were invited.
const PARTS: (ThreadPart | "collaborator" | null)[] = [
  null,
  "owner",
  "collaborator",
  "watcher",
];

describe("the chain of a thread, in one query", () => {
  it("decides access and readers as reading it a thread at a time did", async () => {
    const db = await database();
    const next = random(42);
    const pick = <T>(list: readonly T[]): T =>
      list[Math.floor(next() * list.length)]!;
    let compared = 0;
    for (let world = 0; world < 40; world++) {
      await db.run("DELETE FROM agents_threads");
      await db.run("DELETE FROM agents_thread_users");
      await db.run("DELETE FROM agents_people");
      await db.run("DELETE FROM agents_removed_people");
      // Some are members, some were never said to be, and some were removed.
      for (const userId of PEOPLE) {
        const roll = next();
        if (roll < 0.7) {
          await db.run(
            "INSERT INTO agents_people (id, name, email, role, seen_at) VALUES (?, ?, ?, ?, 0)",
            userId,
            userId,
            `${userId}@example.com`,
            pick(["member", "owner"] satisfies Role[]),
          );
        }
        if (roll > 0.55 && roll < 0.8) {
          await db.run(
            "INSERT INTO agents_removed_people (id, removed_at) VALUES (?, 0)",
            userId,
          );
        }
      }
      const count = 3 + Math.floor(next() * 14);
      const ids = Array.from({ length: count }, (_, i) => `t${i}`);
      for (const id of ids) {
        // Parents may be missing, deep, or make a loop.
        const roll = next();
        const parent =
          roll < 0.25
            ? null
            : roll < 0.3
              ? "missing"
              : roll < 0.35
                ? id
                : pick(ids);
        await db.run(
          `INSERT INTO agents_threads (id, kind, title, status, private, created_by, parent_id,
             model, thinking, created_at, updated_at, owner_id)
           VALUES (?, 'thread', 'x', 'idle', ?, ?, ?, 'echo', 'off', 0, 0, ?)`,
          id,
          next() < 0.3 ? 1 : 0,
          next() < 0.2 ? null : pick(PEOPLE),
          parent,
          next() < 0.2 ? null : pick(PEOPLE),
        );
        for (const userId of PEOPLE) {
          const part = pick(PARTS);
          if (part !== null && next() < 0.5) {
            await db.run(
              "INSERT INTO agents_thread_users (thread_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 0, 0)",
              id,
              userId,
              part,
            );
          }
        }
      }
      // A straight chain deeper than is followed, too.
      for (let i = 0; i <= MAX_PARENTS + 2; i++) {
        await db.run(
          `INSERT INTO agents_threads (id, kind, title, status, private, created_by, parent_id,
             model, thinking, created_at, updated_at, owner_id)
           VALUES (?, 'thread', 'x', 'idle', ?, 'sawyer', ?, 'echo', 'off', 0, 0, ?)`,
          `deep${i}`,
          i === MAX_PARENTS + 1 && next() < 0.5 ? 1 : 0,
          i === MAX_PARENTS + 2 ? null : `deep${i + 1}`,
          pick(PEOPLE),
        );
      }
      const all = [
        ...ids,
        "missing",
        ...Array.from({ length: MAX_PARENTS + 3 }, (_, i) => `deep${i}`),
      ];
      for (const id of all) {
        const readers = await readersOfThread(db, id);
        expect(readers, `readers of ${id} in world ${world}`).toEqual(
          await legacy_readersOfThread(db, id),
        );
        for (const userId of PEOPLE) {
          const access: ThreadAccess | undefined = await threadAccess(
            db,
            userId,
            id,
          );
          expect(access, `${userId} on ${id} in world ${world}`).toEqual(
            await legacy_threadAccess(db, userId, id),
          );
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(1000);
  });
});
