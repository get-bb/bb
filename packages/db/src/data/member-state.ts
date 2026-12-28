import { and, eq, sql } from "drizzle-orm";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import { createMemberThreadSectionId } from "../ids.js";
import {
  memberThreadSections,
  memberThreadState,
  memberThreadTabs,
  memberUiPreferences,
} from "../schema.js";
import type {
  CreateThreadSectionResult,
  RenameThreadSectionResult,
  ThreadSectionMutationResult,
} from "./thread-sections.js";
import { createOrderKeyBetween } from "./order-keys.js";
import type { ReplaceThreadTabsResult } from "./thread-tabs.js";
import {
  listActiveVisiblePinnedThreadRoots,
  planPinnedThreadMove,
  type ReorderPinnedThreadResult,
} from "./threads.js";
import type { ReplaceUiPreferenceResult } from "./ui-preferences.js";

// What a person other than the owner changes for themselves. Reads go through
// that person's viewer connection, where the usual queries find these rows.

export interface MemberThreadStateInput {
  lastReadAt?: number | null;
  pinnedAt?: number | null;
  pinSortKey?: string | null;
  sectionId?: string | null;
}

export function setMemberThreadState(
  db: DbQueryConnection,
  args: { userId: string; threadId: string; set: MemberThreadStateInput },
): void {
  if (Object.keys(args.set).length === 0) return;
  db.insert(memberThreadState)
    .values({ userId: args.userId, threadId: args.threadId, ...args.set })
    .onConflictDoUpdate({
      target: [memberThreadState.userId, memberThreadState.threadId],
      set: args.set,
    })
    .run();
}

/** Pins on top. `view` is that person's viewer connection. */
export function pinMemberThread(
  db: DbConnection,
  view: DbConnection,
  args: { userId: string; threadId: string },
): void {
  const [first] = listActiveVisiblePinnedThreadRoots(view);
  if (first?.id === args.threadId) return;
  setMemberThreadState(db, {
    ...args,
    set: {
      pinnedAt: Date.now(),
      pinSortKey: createOrderKeyBetween({
        previousKey: null,
        nextKey: first?.pinSortKey ?? null,
      }),
    },
  });
}

export function reorderMemberPinnedThread(
  db: DbConnection,
  view: DbConnection,
  args: {
    userId: string;
    threadId: string;
    previousThreadId: string | null;
    nextThreadId: string | null;
  },
): ReorderPinnedThreadResult {
  const threads = listActiveVisiblePinnedThreadRoots(view);
  if (!threads.some((thread) => thread.id === args.threadId))
    return { kind: "not_pinned" };
  const move = planPinnedThreadMove(threads, args);
  if (move.kind === "unchanged") return { kind: "unchanged", threads };
  if (move.kind !== "move") return move;
  setMemberThreadState(db, {
    userId: args.userId,
    threadId: args.threadId,
    set: { pinSortKey: move.pinSortKey },
  });
  return { kind: "reordered", threads };
}

function memberSectionNamed(
  db: DbQueryConnection,
  args: { userId: string; name: string },
) {
  return db
    .select()
    .from(memberThreadSections)
    .where(
      and(
        eq(memberThreadSections.userId, args.userId),
        eq(memberThreadSections.name, args.name),
      ),
    )
    .get();
}

function memberSection(
  db: DbQueryConnection,
  args: { userId: string; id: string },
) {
  return db
    .select()
    .from(memberThreadSections)
    .where(
      and(
        eq(memberThreadSections.userId, args.userId),
        eq(memberThreadSections.id, args.id),
      ),
    )
    .get();
}

function toSection({
  userId: _userId,
  ...section
}: typeof memberThreadSections.$inferSelect) {
  return section;
}

export function createMemberThreadSection(
  db: DbConnection,
  args: { userId: string; name: string },
): CreateThreadSectionResult {
  return db.transaction((tx) => {
    const existing = memberSectionNamed(tx, args);
    if (existing !== undefined)
      return { status: "duplicate", section: toSection(existing) };
    const now = Date.now();
    const section = tx
      .insert(memberThreadSections)
      .values({
        id: createMemberThreadSectionId(),
        userId: args.userId,
        name: args.name,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return { status: "created", section: toSection(section) };
  });
}

export function renameMemberThreadSection(
  db: DbConnection,
  args: { userId: string; id: string; name: string },
): RenameThreadSectionResult {
  return db.transaction((tx) => {
    if (memberSection(tx, args) === undefined) return { status: "not_found" };
    const duplicate = memberSectionNamed(tx, args);
    if (duplicate !== undefined && duplicate.id !== args.id)
      return { status: "duplicate", section: toSection(duplicate) };
    tx.update(memberThreadSections)
      .set({ name: args.name, updatedAt: Date.now() })
      .where(eq(memberThreadSections.id, args.id))
      .run();
    return {
      status: "renamed",
      result: { id: args.id, name: args.name, updatedThreadCount: 0 },
    };
  });
}

export function deleteMemberThreadSection(
  db: DbConnection,
  args: { userId: string; id: string },
): ThreadSectionMutationResult | null {
  return db.transaction((tx) => {
    const section = memberSection(tx, args);
    if (section === undefined) return null;
    const { count } = tx
      .select({ count: sql<number>`count(*)` })
      .from(memberThreadState)
      .where(eq(memberThreadState.sectionId, args.id))
      .get() ?? { count: 0 };
    tx.delete(memberThreadSections)
      .where(eq(memberThreadSections.id, args.id))
      .run();
    return { id: section.id, name: section.name, updatedThreadCount: count };
  });
}

export function replaceMemberThreadTabs(
  db: DbConnection,
  args: {
    userId: string;
    threadId: string;
    expectedRevision: number;
    tabsJson: string;
  },
): ReplaceThreadTabsResult {
  return db.transaction((tx) => {
    const current =
      tx
        .select({ revision: memberThreadTabs.revision })
        .from(memberThreadTabs)
        .where(
          and(
            eq(memberThreadTabs.userId, args.userId),
            eq(memberThreadTabs.threadId, args.threadId),
          ),
        )
        .get()?.revision ?? 0;
    if (current !== args.expectedRevision)
      return { outcome: "conflict", revision: current };
    const next = {
      revision: current + 1,
      tabsJson: args.tabsJson,
      updatedAt: Date.now(),
    };
    tx.insert(memberThreadTabs)
      .values({ userId: args.userId, threadId: args.threadId, ...next })
      .onConflictDoUpdate({
        target: [memberThreadTabs.userId, memberThreadTabs.threadId],
        set: next,
      })
      .run();
    return { outcome: "updated", revision: next.revision };
  });
}

/** Without an expected revision, the value is written whatever was there. */
export function replaceMemberUiPreference(
  db: DbConnection,
  args: {
    userId: string;
    key: string;
    valueJson: string;
    expectedRevision: number | null;
  },
): ReplaceUiPreferenceResult {
  return db.transaction((tx) => {
    const current =
      tx
        .select({ revision: memberUiPreferences.revision })
        .from(memberUiPreferences)
        .where(
          and(
            eq(memberUiPreferences.userId, args.userId),
            eq(memberUiPreferences.key, args.key),
          ),
        )
        .get()?.revision ?? 0;
    if (args.expectedRevision !== null && current !== args.expectedRevision)
      return { outcome: "conflict", revision: current };
    const next = {
      revision: current + 1,
      valueJson: args.valueJson,
      updatedAt: Date.now(),
    };
    tx.insert(memberUiPreferences)
      .values({ userId: args.userId, key: args.key, ...next })
      .onConflictDoUpdate({
        target: [memberUiPreferences.userId, memberUiPreferences.key],
        set: next,
      })
      .run();
    return { outcome: "updated", revision: next.revision };
  });
}
