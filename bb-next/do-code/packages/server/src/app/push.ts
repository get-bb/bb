import type { ThreadFacts } from "@do-code/protocol"
import { type AppDatabase, guardedFetch, withTimeout } from "@do-code/runtime"
import type { Platform } from "../platform.ts"
import { threadAccess, writersOfThread } from "./teams.ts"
import {
  sendWebPush,
  vapidKeys,
  vapidSubject,
  type WebPushResult,
  type WebPushSubscription,
} from "./web-push.ts"

/**
 * Push notifications: a browser, or the app on a phone's home screen, that a person turned
 * them on in is told when a thread of theirs finishes, fails, or waits on them, with the app
 * closed too. The thread says so itself as it tells the directory its facts; nothing polls.
 */

/** What became of a thread that a person would want to hear of. */
export type PushEvent = "completed" | "failed" | "limited" | "approval" | "input"

/** The words of a notification, which are the ones the app's own alerts use. */
export const PUSH_TITLES: Record<PushEvent, string> = {
  completed: "Thread completed",
  failed: "Thread failed",
  limited: "Usage limit reached",
  approval: "Approval needed",
  input: "Input needed",
}

/** What a device is sent: the words, and the thread a tap opens. */
export type PushNotice = { title: string; body: string; threadId: string | null }

/**
 * How long a person counts as looking at the app after a tab of theirs last said it was in
 * front. A tab says so every 25 seconds; one that goes to the back says that too, at once.
 */
export const ATTENTION_MS = 45_000

/**
 * What changed between two tellings of a thread's facts that is worth a notification, if
 * anything: it now waits on a person for something new, its run failed, or its run is done
 * with nothing queued behind it. A thread that never told its facts before has no change to
 * speak of (it is new, or it is an old one being loaded), and a run a person stopped is not
 * news to anyone.
 */
export function pushEventOf(before: ThreadFacts | undefined, after: ThreadFacts): PushEvent | null {
  if (before === undefined) return null
  if (after.pending !== null) {
    if (after.pending.id === before.pending?.id) return null
    return after.pending.kind === "approval" ? "approval" : "input"
  }
  const run = after.latestRun
  if (run === null) return null
  const was = before.latestRun
  if (was !== null && was.id === run.id && was.status === run.status) return null
  if (run.status === "failed")
    return after.lastError?.class === "usage_limit" ? "limited" : "failed"
  if (run.status === "completed" && after.queued === 0) return "completed"
  return null
}

type Device = { endpoint: string; user_id: string; p256dh: string; auth: string }

/** Keep a browser's subscription, for the account signed in to it now. */
export async function registerDevice(
  db: AppDatabase,
  userId: string,
  subscription: WebPushSubscription,
  now = Date.now(),
): Promise<void> {
  // A browser that changes hands is its new person's.
  await db.run(
    `INSERT INTO docode_push_devices (endpoint, user_id, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id,
       p256dh = excluded.p256dh, auth = excluded.auth`,
    subscription.endpoint,
    userId,
    subscription.p256dh,
    subscription.auth,
    now,
  )
}

export async function forgetDevice(
  db: AppDatabase,
  userId: string,
  endpoint: string,
): Promise<void> {
  await db.run(
    "DELETE FROM docode_push_devices WHERE endpoint = ? AND user_id = ?",
    endpoint,
    userId,
  )
}

/**
 * A tab says whether its person is looking at it: in front, or no longer. `holder` names the
 * tab's socket, so that a tab going to the back takes away only what it said itself, and not
 * what another tab of the same person has said since.
 */
export async function attend(
  db: AppDatabase,
  userId: string,
  holder: string,
  looking: boolean,
  now = Date.now(),
): Promise<void> {
  if (!looking) {
    await db.run(
      "UPDATE docode_push_attention SET until = 0 WHERE user_id = ? AND holder = ?",
      userId,
      holder,
    )
    return
  }
  await db.run(
    `INSERT INTO docode_push_attention (user_id, until, holder) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET until = excluded.until, holder = excluded.holder`,
    userId,
    now + ATTENTION_MS,
    holder,
  )
}

/**
 * What a tab says of whether its person is looking (`push.attention`): written for someone
 * with a device to be left alone, and nothing for anyone else. Answers whether they have one.
 * The tab keeps it down to a change, or what it said before it lapses (`attention` in
 * packages/client/src/page/index.ts).
 */
export async function attendFor(
  db: AppDatabase,
  userId: string,
  holder: string,
  looking: boolean,
  now = Date.now(),
): Promise<boolean> {
  const one = await db.get<{ endpoint: string }>(
    "SELECT endpoint FROM docode_push_devices WHERE user_id = ? LIMIT 1",
    userId,
  )
  if (one === undefined) return false
  await attend(db, userId, holder, looking, now)
  return true
}

/** Of these people, the ones looking at the app now. */
async function looking(
  db: AppDatabase,
  userIds: readonly string[],
  now: number,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const rows = await db.all<{ user_id: string }>(
    `SELECT user_id FROM docode_push_attention
      WHERE until > ? AND user_id IN (${userIds.map(() => "?").join(", ")})`,
    now,
    ...userIds,
  )
  return new Set(rows.map((row) => row.user_id))
}

/** How long a push service is waited for. A notification is a courtesy, and a thread is waiting. */
const SEND_TIMEOUT_MS = 5_000

/** Send to devices, each through its own push service, forgetting the ones that are gone. */
async function sendToDevices(
  platform: Platform,
  devices: readonly Device[],
  notice: PushNotice,
  fetcher?: typeof fetch,
): Promise<WebPushResult[]> {
  if (devices.length === 0) return []
  const { db, config } = platform
  const vapid = { ...(await vapidKeys(db)), subject: vapidSubject(config.baseUrl) }
  const payload = JSON.stringify(notice)
  // The address came from a browser: it is called under the rule for any address a person gives.
  const guarded = guardedFetch(fetcher ?? fetch, config.allowPrivateHosts) as typeof fetch
  return Promise.all(
    devices.map(async (device) => {
      const result = await withTimeout(SEND_TIMEOUT_MS, (signal) =>
        sendWebPush(device, payload, vapid, ((input, init) =>
          guarded(input, { ...init, signal })) as typeof fetch),
      )
      if (result === "gone") {
        await db.run("DELETE FROM docode_push_devices WHERE endpoint = ?", device.endpoint)
      }
      return result
    }),
  )
}

/** Send one browser of a person's a notification that says notifications work. */
export async function sendTestPush(
  platform: Platform,
  userId: string,
  endpoint: string,
  fetcher?: typeof fetch,
): Promise<boolean> {
  const devices = await platform.db.all<Device>(
    "SELECT endpoint, user_id, p256dh, auth FROM docode_push_devices WHERE endpoint = ? AND user_id = ?",
    endpoint,
    userId,
  )
  const notice = {
    title: "Do Code",
    body: "Notifications are on. This is what one looks like.",
    threadId: null,
  }
  const [result] = await sendToDevices(platform, devices, notice, fetcher).catch(() => [])
  return result === "sent"
}

type ThreadRow = {
  title: string
  parent_id: string | null
  archived_at: number | null
  owner_id: string | null
  created_by: string | null
  hidden_by: string | null
  channel_id?: string | null
}

/**
 * A thread has told the directory its facts: tell the devices of the people it concerns, if
 * what changed is worth it. Its writers hear everything; someone who only watches it hears
 * that a run is done, since nothing it waits for is theirs to give. A person looking at the
 * app somewhere is not told: the app says it there. A thread another thread started says
 * nothing itself (what it waits for is asked on its parent), and a thread whose own
 * sub-threads are still at work is not done yet.
 *
 * Never throws: a notification must not fail the work it is about.
 */
export async function notifyThread(
  platform: Platform,
  threadId: string,
  before: ThreadFacts | undefined,
  after: ThreadFacts,
  options: { fetcher?: typeof fetch; now?: number } = {},
): Promise<number> {
  try {
    const event = pushEventOf(before, after)
    if (event === null) return 0
    const { db } = platform
    const row = await db.get<ThreadRow>(
      "SELECT title, parent_id, archived_at, owner_id, created_by, hidden_by, channel_id FROM docode_threads WHERE id = ?",
      threadId,
    )
    // A plugin's thread out of sight tells nobody's devices anything.
    if (
      row === undefined ||
      row.parent_id !== null ||
      row.archived_at !== null ||
      row.hidden_by != null
    ) {
      return 0
    }
    if (event === "completed") {
      const busy = await db.get<{ id: string }>(
        `SELECT id FROM docode_threads
          WHERE parent_id = ? AND archived_at IS NULL AND status IN ('working', 'waiting') LIMIT 1`,
        threadId,
      )
      if (busy !== undefined) return 0
    }
    const people = new Set(await writersOfThread(db, threadId, row.owner_id ?? row.created_by))
    if (event === "completed") {
      const watching = await db.all<{ user_id: string }>(
        `SELECT user_id FROM docode_thread_users
          WHERE thread_id = ? AND (role = 'watcher' OR (role IS NULL AND inbox_at IS NOT NULL))`,
        threadId,
      )
      for (const watcher of watching) people.add(watcher.user_id)
    }
    // A session on a place is the place's people's: someone who wrote in it and has left a
    // private place since, or a payer it was taken over from there, hears nothing more of it.
    if (row.channel_id != null) {
      for (const userId of [...people]) {
        if ((await threadAccess(db, userId, threadId)) === undefined) people.delete(userId)
      }
    }
    if (people.size === 0) return 0
    const ids = [...people]
    const devices = await db.all<Device>(
      `SELECT endpoint, user_id, p256dh, auth FROM docode_push_devices
        WHERE user_id IN (${ids.map(() => "?").join(", ")})`,
      ...ids,
    )
    if (devices.length === 0) return 0
    const there = await looking(db, ids, options.now ?? Date.now())
    const sent = await sendToDevices(
      platform,
      devices.filter((device) => !there.has(device.user_id)),
      { title: PUSH_TITLES[event], body: row.title, threadId },
      options.fetcher,
    )
    return sent.filter((result) => result === "sent").length
  } catch (error) {
    platform.onReport?.(error)
    return 0
  }
}
