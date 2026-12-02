import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_THINKING,
  DEFAULT_WORKSPACE_SETTINGS,
  isInteractionMode,
  NO_VIEWER,
  pullRequestsOverAt,
  type ThreadPart,
  type ThreadViewer,
  type WorkspaceSettings,
  type ThreadFacts,
  type ThreadPause,
  type ThinkingLevel,
  type ThreadKind,
  type ThreadStatus,
  type ThreadSummary,
} from "@do-code/protocol"
import { notifyThread } from "../app/push.ts"
import { agentRefusal, onPlace, readersOfThread } from "../app/teams.ts"
import type { Platform } from "../platform.ts"
import { tell } from "../rpc.ts"
import type { ThreadDirectory } from "../thread/actor.ts"

export type ThreadRow = {
  id: string
  workspace_id: string
  kind: string
  title: string
  status: string
  private: number
  created_by: string | null
  answering: string | null
  parent_id: string | null
  place: string | null
  model: string
  thinking: string
  created_at: number
  updated_at: number
  archived_at: number | null
  /** What the thread last said of itself, as JSON. Null until it has. */
  facts: string | null
  owner_id: string | null
  settled_at: number | null
  settled_by: string | null
  /** When its owner brought it back, which holds until a person writes in it. */
  unsettled_at: number | null
  auto_settle_disabled_at: number | null
  last_person_message_at: number | null
  interaction_mode: string | null
  /** The installed plugin that started it out of sight, if one did. */
  hidden_by?: string | null
  /** The place a session on a thread of a place is on, and the message it hangs under. */
  channel_id?: string | null
  channel_kind?: string | null
  channel_name?: string | null
  channel_message_id?: string | null
  /** A session on a place waiting for a payer (`ThreadPause`), as JSON. */
  paused?: string | null
}

/** One person's row for a thread, as it is read beside the thread. Null where they have none. */
export type ViewerRow = {
  v_user: string | null
  v_role: string | null
  v_inbox_at: number | null
  v_pinned_at: number | null
  v_pin_order_key: string | null
  v_active_order_key: string | null
  v_snoozed_until: number | null
  v_snoozed_at: number | null
  v_last_snooze_wake_at: number | null
  v_settled_at: number | null
  v_unsettled_at: number | null
  v_visited_at: number | null
}

/** A person's row, read from `docode_thread_users u` joined to the thread. */
export const VIEWER_COLUMNS = `u.user_id AS v_user, u.role AS v_role, u.inbox_at AS v_inbox_at,
  u.pinned_at AS v_pinned_at, u.pin_order_key AS v_pin_order_key,
  u.active_order_key AS v_active_order_key, u.snoozed_until AS v_snoozed_until,
  u.snoozed_at AS v_snoozed_at, u.last_snooze_wake_at AS v_last_snooze_wake_at,
  u.settled_at AS v_settled_at, u.unsettled_at AS v_unsettled_at, u.visited_at AS v_visited_at`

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
      }

export const THREAD_COLUMNS = `t.id, t.workspace_id, t.kind, t.title, t.status, t.private, t.created_by,
  t.answering, t.parent_id, t.place, t.model, t.thinking, t.created_at, t.updated_at, t.archived_at, t.facts,
  t.owner_id, t.settled_at, t.settled_by, t.unsettled_at, t.auto_settle_disabled_at, t.last_person_message_at,
  t.interaction_mode, t.hidden_by, t.channel_id, t.channel_kind, t.channel_name, t.channel_message_id,
  t.paused`

type SharedSummary = Omit<ThreadSummary, "unread" | "pinnedAt" | "lastReadAt" | "viewer">

/** A row of the directory as a list shows it, without what is one person's own. */
export const sharedSummary = (row: ThreadRow): SharedSummary => {
  const facts = row.facts === null || row.facts === undefined ? undefined : readFacts(row.facts)
  const paused = row.paused == null ? undefined : readPause(row.paused)
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    kind: row.kind as ThreadKind,
    status: row.status as ThreadStatus,
    private: row.private === 1,
    createdBy: row.created_by,
    ownerId: row.owner_id,
    settledAt: row.settled_at,
    settledBy: row.settled_by as "owner" | "auto" | null,
    autoSettleDisabledAt: row.auto_settle_disabled_at,
    answering: row.answering,
    parentId: row.parent_id,
    place: row.place,
    model: row.model,
    thinking: (row.thinking as ThinkingLevel) ?? DEFAULT_THINKING,
    interactionMode: isInteractionMode(row.interaction_mode)
      ? row.interaction_mode
      : DEFAULT_INTERACTION_MODE,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    ...(facts === undefined ? {} : { facts }),
    ...(row.hidden_by == null ? {} : { hiddenBy: row.hidden_by }),
    ...(paused === undefined ? {} : { paused }),
    ...(row.channel_id == null
      ? {}
      : {
          channel: {
            id: row.channel_id,
            kind: row.channel_kind === "direct" ? "direct" : "channel",
            name: row.channel_name ?? "",
            messageId: row.channel_message_id ?? "",
          },
        }),
  }
}

/** A pause as it was stored. One that cannot be read is no pause. */
function readPause(stored: string): ThreadPause | undefined {
  try {
    return JSON.parse(stored) as ThreadPause
  } catch {
    return undefined
  }
}

/** The facts as they were stored. What cannot be read is left out: the thread says them again. */
function readFacts(stored: string): ThreadFacts | undefined {
  try {
    return JSON.parse(stored) as ThreadFacts
  } catch {
    return undefined
  }
}

/**
 * Tell the open tabs of a thread's workspace what a list now shows of it. A private thread, and
 * one under a private thread, is told only to its owner and its collaborators.
 */
export async function announceThread(
  platform: Platform,
  row: ThreadRow,
  /** Who may be told, where the caller asked `readersOfThread` already. */
  readers?: string[] | null,
): Promise<void> {
  // A plugin's hidden thread is in no list, so no tab is told of it.
  if (row.hidden_by != null) return
  const only =
    readers !== undefined ? readers : ((await readersOfThread(platform.db, row.id))?.only ?? null)
  await tell(
    platform.workspaces.get(row.workspace_id),
    "/thread",
    { thread: sharedSummary(row), ...(only === null ? {} : { only }) },
    platform.onReport,
  )
}

/**
 * Tell a workspace that who may read one of its threads changed, so that it stops saying who is
 * in that thread to people who may no longer know.
 */
export async function announceReaders(platform: Platform, workspaceId: string): Promise<void> {
  await tell(platform.workspaces.get(workspaceId), "/readers", {}, platform.onReport)
}

/** Tell one person's open tabs, in the thread's workspace, what their own row for it now is. */
export async function announceViewer(
  platform: Platform,
  threadId: string,
  userId: string,
): Promise<void> {
  const row = await platform.db.get<ViewerRow & { workspace_id: string }>(
    `SELECT t.workspace_id, ${VIEWER_COLUMNS} FROM docode_threads t
       LEFT JOIN docode_thread_users u ON u.thread_id = t.id AND u.user_id = ?
      WHERE t.id = ?`,
    userId,
    threadId,
  )
  if (row === undefined) return
  await tell(
    platform.workspaces.get(row.workspace_id),
    "/thread-viewer",
    { threadId, userId, viewer: viewerOf(row) },
    platform.onReport,
  )
}

export async function workspaceSettings(
  platform: Platform,
  workspaceId: string,
): Promise<WorkspaceSettings> {
  const row = await platform.db.get<{
    auto_settle_after_days: number | null
    auto_settle_on_merge: number
  }>(
    "SELECT auto_settle_after_days, auto_settle_on_merge FROM docode_workspace_settings WHERE workspace_id = ?",
    workspaceId,
  )
  if (row === undefined) return DEFAULT_WORKSPACE_SETTINGS
  return {
    autoSettleAfterDays: row.auto_settle_after_days,
    autoSettleOnMerge: row.auto_settle_on_merge === 1,
  }
}

const DAY_MS = 24 * 60 * 60_000

/**
 * When a thread would settle by itself, as far as the directory knows: so long after a person
 * last wrote in it or its last run ended, whichever is later. Null when it never will as things
 * stand: it is settled or archived, it or its workspace is set never to, another thread started
 * it, or its owner brought it back and nobody has written since. Whether it is at rest is the
 * thread's own to say.
 */
export async function settleTime(platform: Platform, row: ThreadRow): Promise<number | null> {
  if (row.archived_at !== null || row.settled_at !== null) return null
  if (row.auto_settle_disabled_at !== null || row.parent_id !== null) return null
  const wrote = row.last_person_message_at ?? 0
  if (row.unsettled_at !== null && row.unsettled_at >= wrote) return null
  const { autoSettleAfterDays, autoSettleOnMerge } = await workspaceSettings(
    platform,
    row.workspace_id,
  )
  const facts = sharedSummary(row).facts
  // Its pull requests are all merged or closed, each after the last thing a person wrote here:
  // the work is over, and the thread is due at once. A person writing again, or bringing the
  // thread back, puts that off until something new is merged.
  const merged = autoSettleOnMerge ? pullRequestsOverAt(facts?.pullRequests, wrote) : null
  if (merged !== null && (row.unsettled_at === null || merged > row.unsettled_at)) return merged
  if (autoSettleAfterDays === null) return null
  // A deployment may say how long that is outright, which is how it is tested without waiting.
  const after = platform.config.autoSettleMs ?? autoSettleAfterDays * DAY_MS
  const ended = facts?.latestRun?.endedAt ?? 0
  return Math.max(row.created_at, wrote, ended) + after
}

/**
 * Whether a thread has sub-threads still at work (or waiting on a person), however deep and not
 * archived. A thread is not settled by itself under them: their reports are still to come.
 */
export async function subthreadsAtWork(platform: Platform, threadId: string): Promise<boolean> {
  const row = await platform.db.get<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT id FROM docode_threads WHERE parent_id = ? AND archived_at IS NULL
       UNION
       SELECT c.id FROM docode_threads c JOIN below ON c.parent_id = below.id
        WHERE c.archived_at IS NULL
     )
     SELECT t.id FROM docode_threads t JOIN below ON t.id = below.id
      WHERE t.status IN ('working', 'waiting') LIMIT 1`,
    threadId,
  )
  return row !== undefined
}

export async function threadRow(
  platform: Platform,
  threadId: string,
): Promise<ThreadRow | undefined> {
  return platform.db.get<ThreadRow>(
    `SELECT ${THREAD_COLUMNS} FROM docode_threads t WHERE t.id = ?`,
    threadId,
  )
}

/** The directory as a thread's own actor uses it: what it writes there, and what it asks. */
export function threadDirectory(platform: () => Platform): ThreadDirectory {
  return {
    async update(threadId, change) {
      const sets: string[] = []
      const params: (string | number | null)[] = []
      const set = (column: string, value: string | number | null | undefined) => {
        if (value === undefined) return
        sets.push(`${column} = ?`)
        params.push(value)
      }
      set("title", change.title)
      set("status", change.status)
      set("answering", change.answering)
      set("model", change.model)
      set("thinking", change.thinking)
      set("interaction_mode", change.interactionMode)
      set("updated_at", change.updatedAt)
      set("facts", change.facts === undefined ? undefined : JSON.stringify(change.facts))
      set(
        "paused",
        change.paused === undefined
          ? undefined
          : change.paused === null
            ? null
            : JSON.stringify(change.paused),
      )
      if (sets.length === 0) return
      const { db } = platform()
      // Whoever just wrote in a thread has seen it as it now stands.
      const readBy =
        change.readBy !== undefined && change.updatedAt !== undefined ? change.readBy : undefined
      // The thread's row and the reader's are written together, and what is told of them is
      // read together once both are written: a thread waits for this before it answers a
      // message, and on Workers each of these is a round trip to D1.
      await Promise.all([
        db.run(`UPDATE docode_threads SET ${sets.join(", ")} WHERE id = ?`, ...params, threadId),
        readBy === undefined
          ? undefined
          : db.run(
              `INSERT INTO docode_thread_users (thread_id, user_id, visited_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT (thread_id, user_id) DO UPDATE SET
                 visited_at = MAX(COALESCE(docode_thread_users.visited_at, 0), excluded.visited_at),
                 updated_at = excluded.updated_at`,
              threadId,
              readBy,
              change.updatedAt!,
              change.updatedAt!,
              change.updatedAt!,
            ),
      ])
      await Promise.all([
        readBy === undefined ? undefined : announceViewer(platform(), threadId, readBy),
        (async () => {
          const [row, readers] = await Promise.all([
            threadRow(platform(), threadId),
            readersOfThread(db, threadId),
          ])
          if (row !== undefined) await announceThread(platform(), row, readers?.only ?? null)
        })(),
      ])
      // After the open tabs: the devices of the people it concerns, if what changed is news.
      if (change.facts !== undefined) {
        await notifyThread(platform(), threadId, change.factsWere, change.facts)
      }
    },
    async person(userId) {
      return platform().db.get<{ id: string; name: string; email: string }>(
        "SELECT id, name, email FROM user WHERE id = ?",
        userId,
      )
    },
    async streaming(threadId, userId, open) {
      await (open
        ? platform().db.run(
            `INSERT INTO docode_thread_streams (thread_id, user_id, opened_at) VALUES (?, ?, ?)
             ON CONFLICT (thread_id, user_id) DO NOTHING`,
            threadId,
            userId,
            Date.now(),
          )
        : platform().db.run(
            "DELETE FROM docode_thread_streams WHERE thread_id = ? AND user_id = ?",
            threadId,
            userId,
          ))
    },
    async agentRefusal(caller, threadId) {
      return agentRefusal(platform().db, caller, threadId)
    },
    async placed(threadId) {
      return onPlace(platform().db, threadId)
    },
    async workspaceOf(threadId) {
      return (
        await platform().db.get<{ workspace_id: string }>(
          "SELECT workspace_id FROM docode_threads WHERE id = ?",
          threadId,
        )
      )?.workspace_id
    },
  }
}
