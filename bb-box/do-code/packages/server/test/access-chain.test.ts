import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isPersonalWorkspace,
  personalWorkspaceId,
  type ThreadPart,
  type WorkspaceRole,
} from "@do-code/protocol";
import type { AppDatabase } from "@do-code/runtime";
import { openNodeAppDatabase } from "@do-code/runtime/node";
import { describe, expect, it } from "vitest";
import { migrateAppDatabase } from "../src/app/schema.ts";
import { MAX_PARENTS, readersOfThread, type ThreadAccess, threadAccess } from "../src/app/teams.ts";

// What \`threadAccess\` and \`readersOfThread\` were when they read the chain a query a thread:
// the one-query versions must decide everything as they did.

async function legacy_roleIn(
  db: AppDatabase,
  userId: string,
  workspaceId: string,
): Promise<WorkspaceRole | undefined> {
  if (isPersonalWorkspace(workspaceId)) {
    return workspaceId === personalWorkspaceId(userId) ? "owner" : undefined;
  }
  const row = await db.get<{ role: WorkspaceRole }>(
    "SELECT role FROM docode_members WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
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
    workspace_id: string;
    created_by: string | null;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
    part: ThreadPart | null;
  };
  const read = (id: string) =>
    db.get<Row>(
      `SELECT t.id, t.workspace_id, t.created_by, t.owner_id, t.private, t.parent_id, u.role AS part
         FROM docode_threads t
         LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
        WHERE t.id = ?`,
      userId,
      id,
    );
  const row = await read(threadId);
  if (row === undefined) return undefined;
  const role = await legacy_roleIn(db, userId, row.workspace_id);
  if (role === undefined) return undefined;
  let part: ThreadPart | null =
    row.owner_id === userId || isPersonalWorkspace(row.workspace_id) ? "owner" : row.part;
  // A thread another thread started keeps no people of its own, and is no more open than the
  // thread that started it: under a private thread it is private, whatever its own row says.
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  const writer = (one: ThreadPart | null) => one === "owner" || one === "collaborator";
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = await read(parentId);
    if (parent === undefined) {
      parentId = null;
      break;
    }
    // Whoever writes in a thread above writes here, however far up, and whatever else they are
    // in between: someone invited to the first thread who watches one under it is still invited.
    const theirs = parent.owner_id === userId ? "owner" : parent.part;
    if (!writer(part) && (part === null || writer(theirs))) part = theirs;
    if (parent.private === 1) hidden = true;
    parentId = parent.parent_id;
  }
  if (parentId !== null) hidden = true;
  // A shared thread is the workspace's: everyone in it writes there.
  const invited = writer(part);
  if (hidden && !invited) return undefined;
  const writes = invited || !hidden;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    private: hidden,
    role,
    part,
    writes,
  };
}

async function legacy_readersOfThread(
  db: AppDatabase,
  threadId: string,
): Promise<{ workspaceId: string; only: string[] | null } | undefined> {
  type Row = {
    workspace_id: string;
    owner_id: string | null;
    private: number;
    parent_id: string | null;
  };
  const read = (id: string) =>
    db.get<Row>(
      "SELECT workspace_id, owner_id, private, parent_id FROM docode_threads WHERE id = ?",
      id,
    );
  const row = await read(threadId);
  if (row === undefined) return undefined;
  const chain: { id: string; ownerId: string | null }[] = [{ id: threadId, ownerId: row.owner_id }];
  let hidden = row.private === 1;
  let parentId = row.parent_id;
  for (let level = 0; parentId !== null && level < MAX_PARENTS; level++) {
    const parent = await read(parentId);
    if (parent === undefined) {
      parentId = null;
      break;
    }
    chain.push({ id: parentId, ownerId: parent.owner_id });
    if (parent.private === 1) hidden = true;
    parentId = parent.parent_id;
  }
  if (parentId !== null) hidden = true;
  // A personal workspace has one person, who owns every thread in it.
  if (!hidden || isPersonalWorkspace(row.workspace_id)) {
    return { workspaceId: row.workspace_id, only: null };
  }
  const only = new Set<string>();
  for (const one of chain) {
    for (const userId of await legacy_writersOfThread(db, one.id, one.ownerId)) only.add(userId);
  }
  return { workspaceId: row.workspace_id, only: [...only] };
}

async function legacy_writersOfThread(
  db: AppDatabase,
  threadId: string,
  ownerId: string | null,
): Promise<string[]> {
  const rows = await db.all<{ user_id: string }>(
    "SELECT user_id FROM docode_thread_users WHERE thread_id = ? AND role IN ('owner', 'collaborator')",
    threadId,
  );
  return [...new Set([...(ownerId === null ? [] : [ownerId]), ...rows.map((row) => row.user_id)])];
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
  const { app } = openNodeAppDatabase(join(mkdtempSync(join(tmpdir(), "dc-chain-")), "app.sqlite"));
  await migrateAppDatabase(app);
  return app;
}

const PEOPLE = ["sawyer", "maya", "jon", "priya"];
const PARTS: (ThreadPart | null)[] = [null, "owner", "collaborator", "watcher"];

describe("the chain of a thread, in one query", () => {
  it("decides access and readers as reading it a thread at a time did", async () => {
    const db = await database();
    const next = random(42);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    let compared = 0;
    for (let world = 0; world < 40; world++) {
      await db.run("DELETE FROM docode_threads");
      await db.run("DELETE FROM docode_thread_users");
      await db.run("DELETE FROM docode_members");
      const workspaces = [
        "team_a",
        "team_b",
        personalWorkspaceId("sawyer"),
        personalWorkspaceId("maya"),
      ];
      for (const workspace of workspaces.slice(0, 2)) {
        for (const userId of PEOPLE) {
          if (next() < 0.6) {
            await db.run(
              "INSERT INTO docode_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, 0)",
              workspace,
              userId,
              pick(["member", "admin", "owner"] satisfies WorkspaceRole[]),
            );
          }
        }
      }
      const count = 3 + Math.floor(next() * 14);
      const ids = Array.from({ length: count }, (_, i) => `t${i}`);
      for (const id of ids) {
        // Parents may be missing, deep, or make a loop.
        const roll = next();
        const parent = roll < 0.25 ? null : roll < 0.3 ? "missing" : roll < 0.35 ? id : pick(ids);
        await db.run(
          `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, parent_id,
             model, thinking, created_at, updated_at, owner_id)
           VALUES (?, ?, 'thread', 'x', 'idle', ?, ?, ?, 'echo', 'off', 0, 0, ?)`,
          id,
          pick(workspaces),
          next() < 0.3 ? 1 : 0,
          next() < 0.2 ? null : pick(PEOPLE),
          parent,
          next() < 0.2 ? null : pick(PEOPLE),
        );
        for (const userId of PEOPLE) {
          const part = pick(PARTS);
          if (part !== null && next() < 0.5) {
            await db.run(
              "INSERT INTO docode_thread_users (thread_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, 0, 0)",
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
          `INSERT INTO docode_threads (id, workspace_id, kind, title, status, private, created_by, parent_id,
             model, thinking, created_at, updated_at, owner_id)
           VALUES (?, 'team_a', 'thread', 'x', 'idle', ?, 'sawyer', ?, 'echo', 'off', 0, 0, ?)`,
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
          const access: ThreadAccess | undefined = await threadAccess(db, userId, id);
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
