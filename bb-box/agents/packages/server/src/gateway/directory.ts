import {
  DEFAULT_THINKING,
  DEFAULT_SERVER_SETTINGS,
  NO_VIEWER,
  pullRequestsOverAt,
  type ThreadPart,
  type ThreadViewer,
  type ServerSettings,
  type ThreadFacts,
  type ThinkingLevel,
  type ThreadKind,
  type ThreadStatus,
  type ThreadSummary,
} from "@bb-box/agents-protocol";
import { notifyThread } from "../app/push.ts";
import { agentRefusal, isMember, readersOfThread } from "../app/access.ts";
import type { Platform } from "../platform.ts";
import { tell } from "../rpc.ts";
import { SERVER_STORE } from "../store/ids.ts";
import type { ThreadDirectory } from "../thread/actor.ts";

export type ThreadRow = {
  id: string;
  kind: string;
  title: string;
  status: string;
  private: number;
  created_by: string | null;
  parent_id: string | null;
  place: string | null;
  model: string;
  thinking: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  /** What the thread last said of itself, as JSON. Null until it has. */
  facts: string | null;
  owner_id: string | null;
  settled_at: number | null;
  settled_by: string | null;
  /** When its owner brought it back, which holds until a person writes in it. */
  unsettled_at: number | null;
  auto_settle_disabled_at: number | null;
  last_person_message_at: number | null;
};

/** One person's row for a thread, as it is read beside the thread. Null where they have none. */
export type ViewerRow = {
  v_user: string | null;
  v_role: string | null;
  v_inbox_at: number | null;
  v_pinned_at: number | null;
  v_pin_order_key: string | null;
  v_active_order_key: string | null;
  v_snoozed_until: number | null;
  v_snoozed_at: number | null;
  v_last_snooze_wake_at: number | null;
  v_settled_at: number | null;
  v_unsettled_at: number | null;
  v_visited_at: number | null;
};

/** A person's row, read from `agents_thread_users u` joined to the thread. */
export const VIEWER_COLUMNS = `u.user_id AS v_user, u.role AS v_role, u.inbox_at AS v_inbox_at,
  u.pinned_at AS v_pinned_at, u.pin_order_key AS v_pin_order_key,
  u.active_order_key AS v_active_order_key, u.snoozed_until AS v_snoozed_until,
  u.snoozed_at AS v_snoozed_at, u.last_snooze_wake_at AS v_last_snooze_wake_at,
  u.settled_at AS v_settled_at, u.unsettled_at AS v_unsettled_at, u.visited_at AS v_visited_at`;

export const viewerOf = (row: ViewerRow): ThreadViewer =>
  row.v_user === null || row.v_user === undefined
    ? NO_VIEWER
    : {
        role: row.v_role as ThreadPart | null,
        inboxAt: row.v_inbox_at,
        pinnedAt: row.v_pinned_at,
        pinOrderKey: row.v_pin_order_key,
        activeOrderKey: row.v_active_order_key,
        snoozedUntil: row.v_snoozed_until,
        snoozedAt: row.v_snoozed_at,
        lastSnoozeWakeAt: row.v_last_snooze_wake_at,
        settledAt: row.v_settled_at,
        unsettledAt: row.v_unsettled_at,
        visitedAt: row.v_visited_at,
      };

export const THREAD_COLUMNS = `t.id, t.kind, t.title, t.status, t.private, t.created_by,
  t.parent_id, t.place, t.model, t.thinking, t.created_at, t.updated_at, t.archived_at, t.facts,
  t.owner_id, t.settled_at, t.settled_by, t.unsettled_at, t.auto_settle_disabled_at, t.last_person_message_at`;

type SharedSummary = Omit<
  ThreadSummary,
  "unread" | "pinnedAt" | "lastReadAt" | "viewer"
>;

/** A row of the directory as a list shows it, without what is one person's own. */
export const sharedSummary = (row: ThreadRow): SharedSummary => {
  const facts =
    row.facts === null || row.facts === undefined
      ? undefined
      : readFacts(row.facts);
  return {
    id: row.id,
    title: row.title,
    kind: row.kind as ThreadKind,
    status: row.status as ThreadStatus,
    private: row.private === 1,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    settledAt: row.settled_at,
    settledBy: row.settled_by as "owner" | "auto" | null,
    autoSettleDisabledAt: row.auto_settle_disabled_at,
    parentId: row.parent_id,
    place: row.place,
    model: row.model,
    thinking: (row.thinking as ThinkingLevel) ?? DEFAULT_THINKING,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    ...(facts === undefined ? {} : { facts }),
  };
};

/** The facts as they were stored. What cannot be read is left out: the thread says them again. */
function readFacts(stored: string): ThreadFacts | undefined {
  try {
    return JSON.parse(stored) as ThreadFacts;
  } catch {
    return undefined;
  }
}

/**
 * Tell the open pages what a list now shows of a thread. A private thread, and one under a
 * private thread, is told only to its creator. A thread whose readers cannot
 * be found (it is gone) is told to nobody: never to every member by default.
 */
export async function announceThread(
  platform: Platform,
  row: ThreadRow,
  /** Who may be told, where the caller asked `readersOfThread` already. */
  known?: { readers: Awaited<ReturnType<typeof readersOfThread>> },
): Promise<void> {
  const readers =
    known !== undefined
      ? known.readers
      : await readersOfThread(platform.db, row.id);
  if (readers === undefined) {
    platform.onReport?.(
      new Error(`Thread ${row.id} has no readers to be told of it; nobody is.`),
    );
    return;
  }
  await tell(
    platform.stores.get(SERVER_STORE),
    "/thread",
    { thread: sharedSummary(row), only: readers.only },
    platform.onReport,
  );
}

/**
 * Say that who may read a thread changed, so that nobody is told who is in that thread who may
 * no longer know.
 */
export async function announceReaders(platform: Platform): Promise<void> {
  await tell(
    platform.stores.get(SERVER_STORE),
    "/readers",
    {},
    platform.onReport,
  );
}

/** Tell one person's open pages what their own row for a thread now is. */
export async function announceViewer(
  platform: Platform,
  threadId: string,
  userId: string,
): Promise<void> {
  const row = await platform.db.get<ViewerRow>(
    `SELECT ${VIEWER_COLUMNS} FROM agents_threads t
       LEFT JOIN agents_thread_users u ON u.thread_id = t.id AND u.user_id = ?
      WHERE t.id = ?`,
    userId,
    threadId,
  );
  if (row === undefined) return;
  await tell(
    platform.stores.get(SERVER_STORE),
    "/thread-viewer",
    { threadId, userId, viewer: viewerOf(row) },
    platform.onReport,
  );
}

/** What the server has chosen for all its threads. */
export async function serverSettings(
  platform: Platform,
): Promise<ServerSettings> {
  const row = await platform.db.get<{
    auto_settle_after_days: number | null;
    auto_settle_on_merge: number;
  }>(
    "SELECT auto_settle_after_days, auto_settle_on_merge FROM agents_server_settings",
  );
  if (row === undefined) return DEFAULT_SERVER_SETTINGS;
  return {
    autoSettleAfterDays: row.auto_settle_after_days,
    autoSettleOnMerge: row.auto_settle_on_merge === 1,
  };
}

const DAY_MS = 24 * 60 * 60_000;

/**
 * When a thread would settle by itself, as far as the directory knows: so long after a person
 * last wrote in it or its last run ended, whichever is later. Null when it never will as things
 * stand: it is settled or archived, it or the server is set never to, another thread started
 * it, or its owner brought it back and nobody has written since. Whether it is at rest is the
 * thread's own to say.
 */
export async function settleTime(
  platform: Platform,
  row: ThreadRow,
): Promise<number | null> {
  if (row.archived_at !== null || row.settled_at !== null) return null;
  if (row.auto_settle_disabled_at !== null || row.parent_id !== null)
    return null;
  const wrote = row.last_person_message_at ?? 0;
  if (row.unsettled_at !== null && row.unsettled_at >= wrote) return null;
  const { autoSettleAfterDays, autoSettleOnMerge } =
    await serverSettings(platform);
  const facts = sharedSummary(row).facts;
  // Its pull requests are all merged or closed, each after the last thing a person wrote here:
  // the work is over, and the thread is due at once. A person writing again, or bringing the
  // thread back, puts that off until something new is merged.
  const merged = autoSettleOnMerge
    ? pullRequestsOverAt(facts?.pullRequests, wrote)
    : null;
  if (
    merged !== null &&
    (row.unsettled_at === null || merged > row.unsettled_at)
  )
    return merged;
  if (autoSettleAfterDays === null) return null;
  // A deployment may say how long that is outright, which is how it is tested without waiting.
  const after = platform.config.autoSettleMs ?? autoSettleAfterDays * DAY_MS;
  const ended = facts?.latestRun?.endedAt ?? 0;
  return Math.max(row.created_at, wrote, ended) + after;
}

/**
 * Whether a thread has sub-threads still at work (or waiting on a person), however deep and not
 * archived. A thread is not settled by itself under them: their reports are still to come.
 */
export async function subthreadsAtWork(
  platform: Platform,
  threadId: string,
): Promise<boolean> {
  const row = await platform.db.get<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT id FROM agents_threads WHERE parent_id = ? AND archived_at IS NULL
       UNION
       SELECT c.id FROM agents_threads c JOIN below ON c.parent_id = below.id
        WHERE c.archived_at IS NULL
     )
     SELECT t.id FROM agents_threads t JOIN below ON t.id = below.id
      WHERE t.status IN ('working', 'waiting') LIMIT 1`,
    threadId,
  );
  return row !== undefined;
}

export async function threadRow(
  platform: Platform,
  threadId: string,
): Promise<ThreadRow | undefined> {
  return platform.db.get<ThreadRow>(
    `SELECT ${THREAD_COLUMNS} FROM agents_threads t WHERE t.id = ?`,
    threadId,
  );
}

/** The directory as a thread's own actor uses it: what it writes there, and what it asks. */
export function threadDirectory(platform: () => Platform): ThreadDirectory {
  return {
    async update(threadId, change) {
      const sets: string[] = [];
      const params: (string | number | null)[] = [];
      const set = (
        column: string,
        value: string | number | null | undefined,
      ) => {
        if (value === undefined) return;
        sets.push(`${column} = ?`);
        params.push(value);
      };
      set("title", change.title);
      set("status", change.status);
      set("model", change.model);
      set("thinking", change.thinking);
      set("updated_at", change.updatedAt);
      set(
        "facts",
        change.facts === undefined ? undefined : JSON.stringify(change.facts),
      );
      if (sets.length === 0) return;
      const { db } = platform();
      // Whoever just wrote in a thread has seen it as it now stands.
      const readBy =
        change.readBy !== undefined && change.updatedAt !== undefined
          ? change.readBy
          : undefined;
      // The thread's row and the reader's are written together, and what is told of them is
      // read together once both are written: a thread waits for this before it answers a
      // message.
      await Promise.all([
        db.run(
          `UPDATE agents_threads SET ${sets.join(", ")} WHERE id = ?`,
          ...params,
          threadId,
        ),
        readBy === undefined
          ? undefined
          : db.run(
              `INSERT INTO agents_thread_users (thread_id, user_id, visited_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (thread_id, user_id) DO UPDATE SET
                 visited_at = MAX(COALESCE(agents_thread_users.visited_at, 0), excluded.visited_at),
                 updated_at = excluded.updated_at`,
              threadId,
              readBy,
              change.updatedAt!,
              change.updatedAt!,
              change.updatedAt!,
            ),
      ]);
      await Promise.all([
        readBy === undefined
          ? undefined
          : announceViewer(platform(), threadId, readBy),
        (async () => {
          const [row, readers] = await Promise.all([
            threadRow(platform(), threadId),
            readersOfThread(db, threadId),
          ]);
          if (row !== undefined)
            await announceThread(platform(), row, { readers });
        })(),
      ]);
      // After the open tabs: the devices of the people it concerns, if what changed is news.
      if (change.facts !== undefined) {
        await notifyThread(
          platform(),
          threadId,
          change.factsWere,
          change.facts,
        );
      }
    },
    async member(userId) {
      return isMember(platform().db, userId);
    },
    async person(userId) {
      const row = await platform().db.get<{
        id: string;
        name: string;
        email: string;
        role: "owner" | "member";
        removed: number;
      }>(
        `SELECT id, name, email, role,
                EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = p.id) AS removed
           FROM agents_people p WHERE id = ?`,
        userId,
      );
      if (row === undefined) return undefined;
      const { removed, ...person } = row;
      return { ...person, member: removed === 0 };
    },
    async streaming(threadId, userId, open) {
      await (open
        ? platform().db.run(
            `INSERT INTO agents_thread_streams (thread_id, user_id, opened_at) VALUES (?, ?, ?)
             ON CONFLICT (thread_id, user_id) DO NOTHING`,
            threadId,
            userId,
            Date.now(),
          )
        : platform().db.run(
            "DELETE FROM agents_thread_streams WHERE thread_id = ? AND user_id = ?",
            threadId,
            userId,
          ));
    },
    async agentRefusal(caller, threadId) {
      return agentRefusal(platform().db, caller, threadId);
    },
    async exists(threadId) {
      return (
        (await platform().db.get(
          "SELECT 1 AS one FROM agents_threads WHERE id = ?",
          threadId,
        )) !== undefined
      );
    },
  };
}
