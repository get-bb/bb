import type { ReaderHolds } from "./holds.ts";
import { endStreams, threadAndBelow } from "./streams.ts";
import {
  type CallContext,
  type Caller,
  type CurrentUser,
  fail,
  type In,
  type KeptItem,
  MAX_APP_SETTINGS_BYTES,
  MAX_KEPT_BYTES,
  MAX_KEPT_KEYS,
  MAX_KEPT_VALUE_BYTES,
  models,
  OpError,
  push,
  server,
  SYSTEM_CALLER,
  threads,
  users,
} from "@bb-box/agents-plugin";
import {
  type AppSettings,
  DEFAULT_THINKING,
  isThinkingLevel,
  type ThinkingLevel,
  type ThreadSummary,
} from "@bb-box/agents-protocol";
import {
  attendFor,
  forgetDevice,
  registerDevice,
  sendTestPush,
} from "../app/push.ts";
import { readSubscription, vapidKeys } from "../app/web-push.ts";
import {
  isMember,
  mayRemoveThread,
  MAX_PARENTS,
  onlyTheCreator,
  readersOfThread,
  type ThreadAccess,
  threadAccess,
  wasRemoved,
  type Who,
} from "../app/access.ts";
import type { Platform } from "../platform.ts";
import type { RealmHost } from "../realm.ts";
import { tell } from "../rpc.ts";
import { SERVER_STORE } from "../store/ids.ts";
import { DEFAULT_THREAD_TITLE } from "../thread/docs.ts";
import {
  announceReaders,
  announceThread,
  announceViewer,
  settleTime,
  sharedSummary,
  subthreadsAtWork,
  THREAD_COLUMNS,
  type ThreadRow,
  threadRow,
  VIEWER_COLUMNS,
  type ViewerRow,
  serverSettings,
  viewerOf,
} from "./directory.ts";

/** How many threads a list returns. Older ones are reached by searching. */
const LIST_LIMIT = 500;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How long a thread due to settle, held by sub-threads at work, waits to be looked at again. */
const SETTLE_HELD_MS = 10 * 60_000;

const OK = { ok: true as const };

function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let text = "";
  for (const byte of bytes) text += (byte % 36).toString(36);
  return `${prefix}_${text}`;
}

type ThreadUserRow = ThreadRow & ViewerRow & { owner_name?: string | null };

/** A thread as one person's list shows it: what everyone sees of it, and their own row. */
const summary = (row: ThreadUserRow): ThreadSummary => {
  const viewer = viewerOf(row);
  return {
    ...sharedSummary(row),
    ownerName: row.owner_name ?? null,
    viewer,
    // What was here before the row said more, read from it.
    unread: row.updated_at > (viewer.visitedAt ?? 0),
    lastReadAt: viewer.visitedAt,
    pinnedAt: viewer.pinnedAt,
  };
};

/** A thread as the host is answered, which is nobody's list. */
const hostSummary = (row: ThreadRow): ThreadSummary => ({
  ...sharedSummary(row),
  unread: false,
  pinnedAt: null,
});

const MINE = `SELECT ${THREAD_COLUMNS}, ${VIEWER_COLUMNS}, o.name AS owner_name FROM agents_threads t
  LEFT JOIN agents_thread_users u ON u.thread_id = t.id AND u.user_id = ?
  LEFT JOIN agents_people o ON o.id = t.owner_id`;

/**
 * For each thread a list may show (`scope`, over `agents_threads t`), what the threads above it
 * make of it for one person, as `threadAccess` decides it for one thread: `hidden` when it or a
 * thread above it is private, or the chain goes on further than it is followed (or turns back
 * on itself); `owns` when it is theirs. `chain` has the thread itself at level 0 and a row for
 * each thread above. Each thread is gone through once. Takes the scope's values, then the
 * person's id.
 */
const reachOf = (scope: string) => `chain (id, anc, level) AS (
    SELECT t.id, t.id, 0 FROM agents_threads t WHERE ${scope}
    UNION ALL
    SELECT chain.id, a.parent_id, chain.level + 1 FROM chain
      JOIN agents_threads a ON a.id = chain.anc
     WHERE a.parent_id IS NOT NULL AND chain.level <= ${MAX_PARENTS}
  ),
  reach (id, hidden, owns) AS (
    SELECT c.id,
           MAX(CASE WHEN a.private = 1 OR c.level > ${MAX_PARENTS} THEN 1 ELSE 0 END),
           MAX(CASE WHEN c.level = 0 AND a.owner_id = ? THEN 1 ELSE 0 END)
      FROM chain c
      LEFT JOIN agents_threads a ON a.id = c.anc
     GROUP BY c.id
  )`;

/** After MINE: what `reachOf` found of each thread. */
const REACH = "JOIN reach r ON r.id = t.id";

/** Whether the person reads the thread, over MINE and REACH: it is theirs, or nothing makes it private. */
const READABLE = "(r.owns = 1 OR r.hidden = 0)";

/**
 * What core implements in the gateway, beside the app database: the people, the server's
 * settings, and the directory of threads. Written with the verbs any plugin has.
 */
export function implementCore(
  realm: RealmHost,
  platform: Platform,
  holds: ReaderHolds,
): void {
  const { db } = platform;
  const core = realm.core;
  const now = () => Date.now();

  const who = async (caller: Caller): Promise<Who> => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first");
    const row = await db.get<{ id: string; name: string; email: string }>(
      "SELECT id, name, email FROM agents_people WHERE id = ?",
      caller.user,
    );
    if (row === undefined) throw new OpError("forbidden", "Sign in first");
    return row;
  };

  // The deployment's own. A plugin that keeps sign-ins adds theirs ahead of these. Asked for
  // what a thread's owner can run, only by someone who may write in it.
  core.implement(models.list, async (input, { caller }) => {
    if (input.threadId !== undefined) await write(caller, input.threadId);
    return {
      models: [...platform.models.options],
      default: platform.models.defaultModel,
    };
  });
  /** What a caller may run a thread on: the deployment's models and those of their sign-ins. */
  const offeredTo = async (caller: Caller) => {
    if (caller.user === null) {
      return {
        models: [...platform.models.options],
        default: platform.models.defaultModel,
      };
    }
    return realm.call(caller, models.list, {});
  };

  type DefaultsRow = {
    default_model: string | null;
    default_thinking: string | null;
    default_private: number | null;
  };
  const defaultsRowOf = (userId: string) =>
    db.get<DefaultsRow>(
      `SELECT default_model, default_thinking, default_private FROM agents_user_settings
        WHERE user_id = ?`,
      userId,
    );
  const defaultsOf = async (
    userId: string,
    offered?: readonly { id: string }[],
  ) => defaultsFrom(await defaultsRowOf(userId), offered);
  const defaultsFrom = (
    row: DefaultsRow | undefined,
    offered?: readonly { id: string }[],
  ) => {
    // A model this deployment no longer offers is not anyone's default.
    const model =
      row?.default_model != null &&
      (offered ?? platform.models.options).some(
        (option) => option.id === row.default_model,
      )
        ? row.default_model
        : null;
    return {
      model,
      thinking: row?.default_thinking ?? null,
      private: row?.default_private === 1,
    };
  };
  const current = async (caller: Caller): Promise<CurrentUser> => {
    const person = await who(caller);
    return {
      id: person.id,
      name: person.name,
      email: person.email,
      image: null,
      githubImage: null,
      defaults: await defaultsOf(person.id, (await offeredTo(caller)).models),
    };
  };
  core.implement(users.current, (_input, { caller }) => current(caller));
  core.implement(users.updateDefaults, async (input, { caller }) => {
    const person = await who(caller);
    const offered = (await offeredTo(caller)).models;
    if (input.model != null && !offered.some((o) => o.id === input.model)) {
      fail("invalid", `Unknown model "${input.model}"`);
    }
    const before = await defaultsOf(person.id, offered);
    const model = input.model === undefined ? before.model : input.model;
    const thinking =
      input.thinking === undefined ? before.thinking : input.thinking;
    const hidden = input.private ?? before.private;
    await db.run(
      `INSERT INTO agents_user_settings (user_id, default_model, default_thinking, default_private)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET default_model = excluded.default_model,
         default_thinking = excluded.default_thinking, default_private = excluded.default_private`,
      person.id,
      model,
      thinking,
      hidden ? 1 : 0,
    );
    return current(caller);
  });

  // The web app's settings for a person (`AppSettings`): kept as it gave them, read by nothing
  // here. The app reads them with `readAppSettings`, which leaves out what does not read.
  core.implement(users.appSettings, async (_input, { caller }) => {
    const person = await who(caller);
    const row = await db.get<{ app_settings: string | null }>(
      "SELECT app_settings FROM agents_user_settings WHERE user_id = ?",
      person.id,
    );
    if (row?.app_settings == null) return { settings: null };
    try {
      return { settings: JSON.parse(row.app_settings) as AppSettings };
    } catch {
      return { settings: null };
    }
  });
  core.implement(users.saveAppSettings, async ({ settings }, { caller }) => {
    const person = await who(caller);
    const encoded = JSON.stringify(settings ?? null);
    if (new TextEncoder().encode(encoded).length > MAX_APP_SETTINGS_BYTES)
      fail("invalid", "Those settings are too large to keep.");
    await db.run(
      `INSERT INTO agents_user_settings (user_id, app_settings) VALUES (?, ?)
       ON CONFLICT (user_id) DO UPDATE SET app_settings = excluded.app_settings`,
      person.id,
      encoded,
    );
    return { ok: true as const };
  });

  // What a person's page keeps across a reload, as it would have in `localStorage`: theirs
  // alone, read by nothing here.
  core.implement(users.kept, async ({ keys }, { caller }) => {
    const person = await who(caller);
    if (keys === undefined) {
      return {
        items: await db.all<KeptItem>(
          "SELECT key, value, revision FROM agents_kept WHERE user_id = ? ORDER BY key",
          person.id,
        ),
      };
    }
    if (keys.length === 0) return { items: [] };
    return {
      items: await db.all<KeptItem>(
        `SELECT key, value, revision FROM agents_kept
          WHERE user_id = ? AND key IN (${keys.map(() => "?").join(", ")}) ORDER BY key`,
        person.id,
        ...keys,
      ),
    };
  });
  core.implement(users.keep, async ({ key, value }, { caller }) => {
    const person = await who(caller);
    const bytes = value === null ? 0 : new TextEncoder().encode(value).length;
    if (bytes > MAX_KEPT_VALUE_BYTES)
      fail("invalid", "That is too large to keep.");
    // A number for this write. One that is given out and not used leaves a gap, which is
    // nothing: only which of two writes of a key is later matters.
    const { revision } = (await db.get<{ revision: number }>(
      `INSERT INTO agents_user_settings (user_id, kept_revision) VALUES (?, 1)
       ON CONFLICT (user_id) DO UPDATE SET kept_revision = kept_revision + 1
       RETURNING kept_revision AS revision`,
      person.id,
    ))!;
    // Two writes of one key that cross on the way: the later-numbered one stays.
    if (value === null) {
      await db.run(
        "DELETE FROM agents_kept WHERE user_id = ? AND key = ? AND revision < ?",
        person.id,
        key,
        revision,
      );
    } else {
      // One statement, so one transaction: that they are still a member (a removal deletes
      // what they kept, in a transaction of its own, before or after this but never in the
      // middle), that it fits beside what else they keep, and the write.
      await db.run(
        `INSERT INTO agents_kept (user_id, key, value, revision)
         SELECT ?, ?, ?, ?
          WHERE NOT EXISTS (SELECT 1 FROM agents_removed_people r WHERE r.id = ?)
            AND (SELECT COUNT(*) FROM agents_kept WHERE user_id = ? AND key <> ?) < ?
            AND (SELECT COALESCE(SUM(LENGTH(CAST(value AS BLOB))), 0) FROM agents_kept
                  WHERE user_id = ? AND key <> ?) + ? <= ?
         ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, revision = excluded.revision
          WHERE excluded.revision > agents_kept.revision`,
        person.id,
        key,
        value,
        revision,
        person.id,
        person.id,
        key,
        MAX_KEPT_KEYS,
        person.id,
        key,
        bytes,
        MAX_KEPT_BYTES,
      );
      const now = await db.get<{ revision: number }>(
        "SELECT revision FROM agents_kept WHERE user_id = ? AND key = ?",
        person.id,
        key,
      );
      // Not written, and no later write took its place: it did not fit, or they are gone.
      if (now === undefined || now.revision < revision) {
        if (await wasRemoved(db, person.id)) {
          throw new OpError("forbidden", "You are no longer a member here.");
        }
        const others = (await db.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM agents_kept WHERE user_id = ? AND key <> ?",
          person.id,
          key,
        ))!;
        fail(
          "invalid",
          others.count >= MAX_KEPT_KEYS
            ? `A page keeps at most ${MAX_KEPT_KEYS} things.`
            : "That is more than a page keeps in all.",
        );
      }
    }
    // The person's other pages read it again; the one that wrote it knows the number.
    await tell(
      platform.stores.get(SERVER_STORE),
      "/live",
      { name: "users.kept", value: { key, revision }, userId: person.id },
      platform.onReport,
    );
    return { revision };
  });

  // What a person wrote, counted by the hour: a year at most, so one answer stays small.
  core.implement(users.activity, async (input, { caller }) => {
    const person = await who(caller);
    const at = now();
    const since = Math.max(input.since ?? at - 35 * DAY_MS, at - 400 * DAY_MS);
    const rows = await db.all<{ hour: number; messages: number }>(
      "SELECT hour, messages FROM agents_user_activity WHERE user_id = ? AND hour >= ? ORDER BY hour",
      person.id,
      Math.floor(since / HOUR_MS) * HOUR_MS,
    );
    return {
      since,
      hours: rows.map((row) => [row.hour, row.messages] as [number, number]),
    };
  });
  /** One statement per start: the first message's id, or `c` for a thread made by a command. */
  const startOf = (input: {
    messageId?: string | undefined;
    command?: boolean | undefined;
  }) =>
    input.messageId !== undefined && input.messageId !== ""
      ? `m:${input.messageId}`
      : input.command === true
        ? "c"
        : undefined;
  core.implement(threads.setDestination, async (input, { caller }) => {
    const person = await who(caller);
    const start = startOf(input);
    // A statement for a draft rather than for one start could be another tab's.
    if (start === undefined)
      fail(
        "invalid",
        "Say which message starts the thread, or that a command does",
      );
    // Saying nothing is what a start with no statement gets: their default, nothing to keep.
    if (input.private === undefined) {
      await db.run(
        "DELETE FROM agents_thread_destinations WHERE user_id = ? AND thread_id = ? AND start = ?",
        person.id,
        input.id,
        start!,
      );
      return { private: (await defaultsOf(person.id)).private };
    }
    await db.run(
      `INSERT INTO agents_thread_destinations (user_id, thread_id, start, private, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, thread_id, start) DO UPDATE SET private = excluded.private,
         created_at = excluded.created_at`,
      person.id,
      input.id,
      start!,
      input.private ? 1 : 0,
      now(),
    );
    return { private: input.private };
  });
  core.implement(threads.destination, async (input, { caller }) => {
    const person = await who(caller);
    const start = startOf(input);
    const row =
      start === undefined
        ? undefined
        : await db.get<{ private: number }>(
            "SELECT private FROM agents_thread_destinations WHERE user_id = ? AND thread_id = ? AND start = ?",
            person.id,
            input.id,
            start,
          );
    return {
      private:
        row === undefined
          ? (await defaultsOf(person.id)).private
          : row.private === 1,
    };
  });

  // Notifications on a person's own devices. The key pair is made the first time it is asked
  // for and never changes: every browser's subscription is tied to it.
  core.implement(push.key, async () => ({
    publicKey: (await vapidKeys(db)).publicKey,
  }));
  core.implement(push.register, async ({ subscription }, { caller }) => {
    const person = await who(caller);
    const read = readSubscription(
      subscription,
      platform.config.allowPrivateHosts,
    );
    if (read === undefined)
      fail("invalid", "That is not a browser's push subscription.");
    await registerDevice(db, person.id, read, now());
    return { ok: true };
  });
  core.implement(push.forget, async ({ endpoint }, { caller }) => {
    await forgetDevice(db, (await who(caller)).id, endpoint);
    return { ok: true };
  });
  core.implement(push.attention, async ({ looking, holder }, { caller }) => ({
    devices: await attendFor(
      db,
      (await who(caller)).id,
      holder,
      looking,
      now(),
    ),
  }));
  core.implement(push.test, async ({ endpoint }, { caller }) => ({
    sent: await sendTestPush(platform, (await who(caller)).id, endpoint),
  }));

  /**
   * Have a thread's actor loaded ahead of the call that needs it. Never fails: what went wrong
   * is found by that call, which loads it again.
   */
  const warmThread = (threadId: string): Promise<void> =>
    platform.threads
      .get(threadId)
      .fetch(new Request("http://actor/warm", { method: "POST" }))
      .then((response) => response.body?.cancel())
      .catch(() => undefined);

  const mine = async (
    threadId: string,
    userId: string,
  ): Promise<ThreadSummary> => {
    const row = await db.get<ThreadUserRow>(
      `${MINE} WHERE t.id = ?`,
      userId,
      threadId,
    );
    if (row === undefined) fail("not_found", "There is no such thread");
    return summary(row!);
  };

  /** The thread, if the caller may reach it. Decided from the app database, as everywhere. */
  const reach = async (
    caller: Caller,
    threadId: string,
  ): Promise<ThreadAccess> => {
    if (caller.role === "system") {
      const row = await threadRow(platform, threadId);
      if (row === undefined) fail("not_found", "There is no such thread");
      return {
        id: threadId,
        createdBy: row!.created_by,
        ownerId: row!.owner_id,
        private: row!.private === 1,
        role: "owner",
        part: "owner",
        writes: true,
      };
    }
    const access =
      caller.user === null
        ? undefined
        : await threadAccess(db, caller.user, threadId);
    if (access === undefined) fail("not_found", "There is no such thread");
    return access!;
  };

  /**
   * The thread, if the caller may write in it: its creator. The gateway asked already; this is
   * for calls made within.
   */
  const write = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId);
    if (!access.writes)
      throw new OpError("forbidden", await onlyTheCreator(db, access));
    return access;
  };

  /** The thread and the person, for what is their own row: anyone who may read it. */
  const own = async (caller: Caller, threadId: string) => {
    const access = await reach(caller, threadId);
    if (caller.user === null) throw new OpError("forbidden", "Sign in first");
    return { access, userId: caller.user };
  };

  /**
   * Change one person's row for a thread, making it if they have none, and tell their tabs.
   * `sets` are values; `exprs` are SQL over the row as it was and `excluded`.
   */
  const setRow = async (
    threadId: string,
    userId: string,
    sets: Record<string, string | number | null>,
    exprs: Record<string, string> = {},
    tell = true,
  ) => {
    const at = now();
    const columns = Object.keys(sets);
    const changes = [
      ...columns
        .filter((column) => !(column in exprs))
        .map((c) => `${c} = excluded.${c}`),
      ...Object.entries(exprs).map(([column, sql]) => `${column} = ${sql}`),
      "updated_at = excluded.updated_at",
    ];
    await db.run(
      `INSERT INTO agents_thread_users (thread_id, user_id, ${columns.join(", ")}, created_at, updated_at)
       VALUES (?, ?, ${columns.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT (thread_id, user_id) DO UPDATE SET ${changes.join(", ")}`,
      threadId,
      userId,
      ...columns.map((column) => sets[column]!),
      at,
      at,
    );
    if (tell) await announceViewer(platform, threadId, userId);
  };

  /** Settle the thread itself or bring it back, tell everyone, and tell the plugins. */
  const settleThread = async (
    threadId: string,
    change:
      | { settled: true; by: "owner" | "auto" }
      | { settled: false; by: "owner" | "message" },
  ): Promise<boolean> => {
    const before = await threadRow(platform, threadId);
    if (before === undefined || (before.settled_at !== null) === change.settled)
      return false;
    const at = now();
    if (change.settled) {
      await db.run(
        `UPDATE agents_threads SET settled_at = ?, settled_by = ?, unsettled_at = NULL
          WHERE id = ? AND settled_at IS NULL`,
        at,
        change.by,
        threadId,
      );
    } else {
      await db.run(
        // The owner bringing it back holds until someone writes; a message is that writing.
        "UPDATE agents_threads SET settled_at = NULL, settled_by = NULL, unsettled_at = ? WHERE id = ?",
        change.by === "owner" ? at : null,
        threadId,
      );
    }
    const row = await threadRow(platform, threadId);
    if (row !== undefined) await announceThread(platform, row);
    if (change.settled) core.emit(threads.settled, { threadId, by: change.by });
    else core.emit(threads.unsettled, { threadId, by: change.by });
    // A thread that asked for this itself is answered with what it needs, and not called back.
    if (change.by === "owner") await resync(threadId);
    return true;
  };

  /** The thread works out again when it would settle by itself: what that hangs on changed here. */
  const resync = (threadId: string) =>
    realm
      .call({ ...SYSTEM_CALLER, thread: threadId }, threads.sync, {
        threadId,
      })
      .then(() => undefined)
      .catch((error: unknown) => platform.onReport?.(error));

  core.implement(server.settings, () => serverSettings(platform));
  // The owner's alone, which the contract says (`allow`).
  core.implement(server.setSettings, async (input) => {
    const before = await serverSettings(platform);
    const next = {
      autoSettleAfterDays:
        input.autoSettleAfterDays === undefined
          ? before.autoSettleAfterDays
          : input.autoSettleAfterDays,
      autoSettleOnMerge: input.autoSettleOnMerge ?? before.autoSettleOnMerge,
    };
    await db.run(
      `INSERT INTO agents_server_settings (id, auto_settle_after_days, auto_settle_on_merge)
       VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         auto_settle_after_days = excluded.auto_settle_after_days,
         auto_settle_on_merge = excluded.auto_settle_on_merge`,
      next.autoSettleAfterDays,
      next.autoSettleOnMerge ? 1 : 0,
    );
    await tell(
      platform.stores.get(SERVER_STORE),
      "/changed",
      { name: server.settings.name },
      platform.onReport,
    );
    return next;
  });

  core.implement(threads.list, async (input, { caller }) => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in first");
    const archived = `t.archived_at IS ${input.archived === true ? "NOT NULL" : "NULL"}`;
    if (input.scope === "inbox") {
      // The threads in the person's inbox, and under each the threads it started. A thread they
      // can no longer read (made private) is not in it, and neither is what such a thread
      // started.
      const rows = await db.all<ThreadUserRow>(
        `WITH RECURSIVE inbox (id) AS (
           SELECT i.thread_id FROM agents_thread_users i
            WHERE i.user_id = ? AND i.role IS NOT NULL AND i.inbox_at IS NOT NULL
           UNION
           SELECT c.id FROM agents_threads c JOIN inbox ON c.parent_id = inbox.id
         ),
         ${reachOf("t.id IN (SELECT id FROM inbox)")}
         ${MINE}
         ${REACH}
          WHERE t.id IN (SELECT id FROM inbox)
            AND ${READABLE}
            AND ${archived}
          ORDER BY t.updated_at DESC LIMIT ?`,
        caller.user,
        caller.user,
        caller.user,
        LIST_LIMIT,
      );
      return { threads: rows.map(summary) };
    }
    const rows = await db.all<ThreadUserRow>(
      `WITH RECURSIVE ${reachOf(archived)}
        ${MINE}
        ${REACH}
        WHERE ${READABLE}
          AND ${archived}
        ORDER BY t.updated_at DESC LIMIT ?`,
      caller.user,
      caller.user,
      LIST_LIMIT,
    );
    return { threads: rows.map(summary) };
  });

  /** Start a thread, as `threads.create` does. */
  const createThread = async (
    input: In<typeof threads.create>,
    context: CallContext,
  ): Promise<ThreadSummary> => {
    const { caller } = context;
    const userId = caller.user;
    // A thread another thread starts is that thread's to write in, and reports back to it.
    const parentId =
      caller.door === "agent" || caller.role === "system"
        ? input.parentId
        : undefined;
    const id = input.id ?? randomId("thr");
    // Everything this asks of the database before it writes is asked at once: a person waits
    // for all of it before their first message is even sent. The answers are still looked at in
    // the order the rules go, so whatever
    // a caller may not know is never told them, and what is not looked at is let go unhandled.
    const ask = <T>(question: () => Promise<T>): Promise<T> => {
      const asked = question();
      asked.catch(() => undefined);
      return asked;
    };
    const member =
      caller.role === "system" || userId === null
        ? undefined
        : ask(() => isMember(db, userId));
    // Sending the same request twice starts one thread.
    const requestId = input.requestId;
    const known =
      requestId === undefined || userId === null
        ? undefined
        : ask(() =>
            db.get<{ id: string }>(
              "SELECT id FROM agents_threads WHERE created_by = ? AND request_id = ?",
              userId,
              requestId,
            ),
          );
    const chosen = input.id;
    const existing =
      chosen === undefined
        ? undefined
        : ask(() =>
            db.get<{ id: string }>(
              "SELECT id FROM agents_threads WHERE id = ?",
              chosen,
            ),
          );
    const offering = ask(() => offeredTo(caller));
    const choices =
      userId === null ? undefined : ask(() => defaultsRowOf(userId));
    const parenting =
      parentId === undefined
        ? undefined
        : ask(() => threadRow(platform, parentId));
    if (caller.role !== "system") {
      if (userId === null || (await member) !== true) {
        throw new OpError("forbidden", "You are no longer a member here.");
      }
    }
    const knownId = (await known)?.id;
    if (knownId !== undefined) return mine(knownId, userId!);
    // An id the caller chose is theirs only if no thread has it. Whose thread that is, is not said.
    const taken = () =>
      fail("conflict", "There is already a thread with that id");
    if ((await existing) !== undefined) taken();
    // The thread's actor is loaded meanwhile (its session and its plugins opened), which is
    // most of what setting it up waits for. Only
    // for a thread this caller may start, under an id nobody has.
    const warming = warmThread(id);
    // A person starts a thread on what they are offered: their default if it
    // is still there, else the first. Work nobody asked for runs on what it is given, which the
    // thread checks to be a model there is.
    const offered = await offering;
    const defaults =
      choices === undefined
        ? { model: null, thinking: null, private: false }
        : defaultsFrom(await choices, offered.models);
    const model = input.model ?? defaults.model ?? offered.default;
    if (
      userId !== null &&
      !offered.models.some((option) => option.id === model)
    ) {
      fail("invalid", `Unknown model "${model}"`);
    }
    const wanted = input.thinking ?? defaults.thinking ?? DEFAULT_THINKING;
    const thinking: ThinkingLevel = isThinkingLevel(wanted)
      ? wanted
      : DEFAULT_THINKING;
    const kind =
      input.kind !== undefined && caller.role === "system"
        ? input.kind
        : parentId === undefined
          ? "chat"
          : "sub";
    const at = now();
    // A thread is its creator's, and acts as them. One that another thread started (a
    // sub-thread, a schedule's run) is that thread's creator's.
    const parent = await parenting;
    // One asked for under a thread that is not here (deleted meanwhile) is not made at all: it
    // would run as nobody's, or as whoever asked.
    if (parentId !== undefined && parent === undefined) {
      fail(
        "not_found",
        "The thread this would be started under is not here any more.",
      );
    }
    const ownerId = parent === undefined ? (userId ?? null) : parent.owner_id;
    // Nothing new runs as someone who is no longer a member here.
    if (
      ownerId !== null &&
      ownerId !== userId &&
      !(await isMember(db, ownerId))
    ) {
      const name = (
        await db.get<{ name: string }>(
          "SELECT name FROM agents_people WHERE id = ?",
          ownerId,
        )
      )?.name;
      fail(
        "unavailable",
        `${name ?? "The person who created the thread above"} is no longer a member here, so nothing more runs as them.`,
      );
    }
    // A tree of threads has one audience, its top's: what a thread starts is as shared or as
    // private as it is, whatever was asked for. Asked for nothing, a person's own thread is as
    // private as they said their threads start.
    const hidden =
      parent === undefined
        ? (input.private ?? defaults.private)
        : parent.private === 1;
    const insert = db.batch([
      {
        // Made only while the thread above is there, in the same statement, and as private as
        // it is then: a thread deleted or changed meanwhile has nothing made under it, or wider.
        sql: `INSERT INTO agents_threads (id, kind, title, status, private, created_by, owner_id,
                parent_id, model, thinking, request_id, created_at, updated_at)
              SELECT ?, ?, ?, 'idle', COALESCE((SELECT private FROM agents_threads WHERE id = ?), ?),
                     ?, ?, ?, ?, ?, ?, ?, ?
               WHERE ? IS NULL OR EXISTS (SELECT 1 FROM agents_threads WHERE id = ?)`,
        params: [
          id,
          kind,
          DEFAULT_THREAD_TITLE,
          parentId ?? null,
          hidden ? 1 : 0,
          userId,
          ownerId,
          parentId ?? null,
          model,
          thinking,
          input.requestId ?? null,
          at,
          at,
          parentId ?? null,
          parentId ?? null,
        ],
      },
      // Its owner has it in their inbox, and has seen it if it was they who started it. One that
      // another thread started keeps no people of its own: it is listed under its parent.
      ...(ownerId === null || parentId !== undefined
        ? []
        : [
            {
              sql: `INSERT INTO agents_thread_users
                      (thread_id, user_id, role, inbox_at, visited_at, created_at, updated_at)
                    VALUES (?, ?, 'owner', ?, ?, ?, ?)`,
              params: [id, ownerId, at, userId === null ? null : at, at, at],
            },
          ]),
    ]);
    if (input.id === undefined) await insert;
    else {
      // Two requests for one id at once: the row's key lets one of them through.
      await insert.catch(async (error: unknown) => {
        if ((await threadRow(platform, id)) !== undefined) taken();
        throw error;
      });
    }
    // Under a thread, what was made is read back: nothing, when that thread went meanwhile.
    const made =
      parentId === undefined ? undefined : await threadRow(platform, id);
    if (parentId !== undefined && made === undefined) {
      fail(
        "not_found",
        "The thread this would be started under is not here any more.",
      );
    }
    const audience = made === undefined ? hidden : made.private === 1;
    try {
      await realm.call({ ...SYSTEM_CALLER, thread: id }, threads.init, {
        threadId: id,
        kind,
        createdBy: ownerId,
        parentId: parentId ?? null,
        private: audience,
        model,
        thinking,
      });
    } catch (error) {
      await db.batch([
        {
          sql: "DELETE FROM agents_thread_users WHERE thread_id = ?",
          params: [id],
        },
        { sql: "DELETE FROM agents_threads WHERE id = ?", params: [id] },
      ]);
      throw error;
    }
    await warming;
    // The row as it now is, who may be told of it, and what its starter said of where a thread
    // of this id would live (which is done with): asked together.
    const [row, readers] = await Promise.all([
      userId === null
        ? threadRow(platform, id)
        : db.get<ThreadUserRow>(`${MINE} WHERE t.id = ?`, userId, id),
      readersOfThread(db, id),
      userId === null || input.id === undefined
        ? undefined
        : db
            .run(
              "DELETE FROM agents_thread_destinations WHERE user_id = ? AND thread_id = ?",
              userId,
              id,
            )
            .catch(() => undefined),
    ]);
    await announceThread(platform, row!, { readers });
    core.emit(threads.created, { threadId: id });
    if (input.text !== undefined && input.text.trim() !== "") {
      // The first message is sent like any other, so a hook that rewrites or refuses sends sees it.
      // A thread another thread starts is written in by that thread, which the host vouches for:
      // no person can write in it, so the message goes as the host's own, for the same person.
      const sender: Caller =
        kind === "chat"
          ? caller
          : { ...caller, role: "system", door: "system", person: false };
      await realm.call(
        { ...sender, thread: id },
        threads.send,
        {
          threadId: id,
          text: input.text,
          requestId: `${input.requestId ?? id}:first`,
          ...(input.messageId === undefined
            ? {}
            : { messageId: input.messageId }),
        },
        context.signal,
      );
      return userId === null
        ? hostSummary((await threadRow(platform, id))!)
        : mine(id, userId);
    }
    // Nothing was said in it: the row read above is the row as it is.
    return userId === null ? hostSummary(row!) : summary(row as ThreadUserRow);
  };
  core.implement(threads.create, (input, context) =>
    createThread(input, context),
  );

  core.implement(threads.access, async ({ threadId }, { caller }) => ({
    writes: (await reach(caller, threadId)).writes,
  }));
  core.implement(threads.get, async ({ threadId }, { caller }) => {
    await reach(caller, threadId);
    return caller.user === null
      ? hostSummary((await threadRow(platform, threadId))!)
      : mine(threadId, caller.user);
  });

  const update = async (
    threadId: string,
    sql: string,
    ...params: (string | number | null)[]
  ) => {
    await db.run(
      `UPDATE agents_threads SET ${sql} WHERE id = ?`,
      ...params,
      threadId,
    );
    const row = await threadRow(platform, threadId);
    if (row !== undefined) await announceThread(platform, row);
  };

  core.implement(threads.update, async (input, { caller }) => {
    await write(caller, input.threadId);
    // A tree of threads has one audience, its top's, changed there and nowhere else.
    if (
      input.private !== undefined &&
      (await threadRow(platform, input.threadId))?.parent_id !== null
    ) {
      fail(
        "conflict",
        "This thread is shared or private as the thread that started it is. Change that one.",
      );
    }
    const title = input.title?.trim().slice(0, 80);
    if (title === "") fail("invalid", "A thread needs a title");
    // Who may read it is changed first, and what changed is told once, after everything is
    // written, to whoever may read it then: a title given as it is made private reaches nobody
    // else.
    let started: string[] = [];
    if (input.private !== undefined) {
      // What the thread started goes with it: nothing under a private thread stays open.
      started = (await threadAndBelow(platform, input.threadId)).slice(1);
      const ids = [input.threadId, ...started];
      const write = async () => {
        for (const threadId of ids) {
          await db.run(
            "UPDATE agents_threads SET private = ? WHERE id = ?",
            input.private ? 1 : 0,
            threadId,
          );
        }
      };
      // Made private, it says nothing more until whoever may no longer read it is cut off.
      if (input.private) await holds.change(ids, write);
      else await write();
    }
    if (title !== undefined) {
      await db.run(
        "UPDATE agents_threads SET title = ? WHERE id = ?",
        title,
        input.threadId,
      );
    }
    if (input.place !== undefined) {
      await db.run(
        "UPDATE agents_threads SET place = ? WHERE id = ?",
        input.place === null ? null : input.place.trim(),
        input.threadId,
      );
    }
    if (input.private) {
      for (const threadId of [input.threadId, ...started]) {
        // It is gone from everyone else's list. They could read it until now, so its id is
        // nothing new to them.
        await tell(
          platform.stores.get(SERVER_STORE),
          "/thread-deleted",
          // Every member, said so: an event with no audience is told to nobody.
          { threadId, only: null },
          platform.onReport,
        );
      }
    }
    const changed =
      title !== undefined ||
      input.place !== undefined ||
      input.private !== undefined;
    for (const threadId of changed ? [input.threadId, ...started] : []) {
      const row = await threadRow(platform, threadId);
      if (row !== undefined) await announceThread(platform, row);
    }
    if (input.private !== undefined) {
      await announceReaders(platform);
      // Whoever had it open and may no longer read it has their stream ended, by the thread.
      if (input.private)
        await endStreams(platform, { threadIds: [input.threadId, ...started] });
    }
    if (input.retitle === true) {
      await realm.call(
        { ...SYSTEM_CALLER, thread: input.threadId },
        threads.retitle,
        {
          threadId: input.threadId,
        },
      );
    }
    // The thread keeps a copy of its own title and privacy, which its open tabs follow.
    if (input.title !== undefined || input.private !== undefined) {
      const row = await threadRow(platform, input.threadId);
      const sync = (
        threadId: string,
        change: { title?: string; private?: boolean },
      ) =>
        realm
          .call({ ...SYSTEM_CALLER, thread: threadId }, threads.sync, {
            threadId,
            ...change,
          })
          .catch((error: unknown) => platform.onReport?.(error));
      await sync(input.threadId, {
        ...(input.title === undefined || row === undefined
          ? {}
          : { title: row.title }),
        ...(input.private === undefined ? {} : { private: input.private }),
      });
      if (input.private !== undefined) {
        for (const threadId of started)
          await sync(threadId, { private: input.private });
      }
    }
    return caller.user === null
      ? hostSummary((await threadRow(platform, input.threadId))!)
      : mine(input.threadId, caller.user);
  });

  const after = (caller: Caller, threadId: string) =>
    caller.user === null
      ? threadRow(platform, threadId).then((row) => hostSummary(row!))
      : mine(threadId, caller.user);

  core.implement(threads.archive, async ({ threadId }, { caller }) => {
    await write(caller, threadId);
    await update(threadId, "archived_at = ?", now());
    core.emit(threads.archived, { threadId });
    await resync(threadId);
    return after(caller, threadId);
  });
  core.implement(threads.unarchive, async ({ threadId }, { caller }) => {
    await write(caller, threadId);
    await update(threadId, "archived_at = NULL");
    await resync(threadId);
    return after(caller, threadId);
  });

  core.implement(threads.delete, async ({ threadId }, { caller }) => {
    const access = await reach(caller, threadId);
    if (!mayRemoveThread(access)) {
      throw new OpError(
        "forbidden",
        "Only a thread's owner, or the owner here, can delete it",
      );
    }
    // What the thread started goes with it, before it: a sub-thread is no row of anybody's list,
    // so once the thread above it is gone nobody could find it, or the sandbox it was given, to
    // delete them.
    await removeThread(threadId);
    await announceReaders(platform);
    return OK;
  });

  /**
   * Delete a thread, and what it started before it, from its store and the directory. A thread
   * made under one of them while they were being deleted (a schedule's run, a sub-thread) is
   * found by its parent once that is gone, and deleted with them: once a thread's row is gone
   * nothing more is made under it, so this ends.
   */
  const removeThread = async (threadId: string) => {
    const removed: string[] = [];
    const told = new Map<string, string[] | null>();
    // What is below first, the thread last.
    let batch = (await threadAndBelow(platform, threadId)).reverse();
    while (batch.length > 0) {
      const going = batch;
      // Whoever follows them hears no more: their topics say nothing from now on until the
      // platform has ended every subscription to them, and a thread made later under one of
      // their ids waits for that too.
      await holds.change(going, async () => {
        for (const id of going) {
          // Who could read it is asked while the directory still says: a private thread's end
          // is told to them alone, so that nobody else learns there was one.
          told.set(id, (await readersOfThread(db, id))?.only ?? null);
          // The thread's own store first, while the directory still says where it is.
          await realm.call({ ...SYSTEM_CALLER, thread: id }, threads.destroy, {
            threadId: id,
          });
          await db.batch([
            {
              sql: "DELETE FROM agents_thread_users WHERE thread_id = ?",
              params: [id],
            },
            { sql: "DELETE FROM agents_threads WHERE id = ?", params: [id] },
          ]);
        }
      });
      removed.push(...going);
      const left = await db.all<{ id: string }>(
        `SELECT id FROM agents_threads WHERE parent_id IN (${removed.map(() => "?").join(", ")})`,
        ...removed,
      );
      batch = [];
      for (const { id } of left)
        batch.push(...(await threadAndBelow(platform, id)).reverse());
    }
    for (const id of removed) {
      await tell(
        platform.stores.get(SERVER_STORE),
        "/thread-deleted",
        { threadId: id, only: told.get(id) ?? null },
        platform.onReport,
      );
      core.emit(threads.deleted, { threadId: id });
    }
  };

  // What follows is the caller's own row, with the rules for each field.

  /** Seen as of a time. A look is never moved back, so two tabs do not undo each other. */
  const visit = (threadId: string, userId: string, at: number) =>
    setRow(
      threadId,
      userId,
      { visited_at: at },
      {
        visited_at:
          "MAX(COALESCE(agents_thread_users.visited_at, 0), excluded.visited_at)",
      },
    );
  core.implement(threads.visit, async ({ threadId, at }, { caller }) => {
    const { userId } = await own(caller, threadId);
    await visit(threadId, userId, at);
    return mine(threadId, userId);
  });
  core.implement(threads.markRead, async ({ threadId }, { caller }) => {
    const { userId } = await own(caller, threadId);
    await visit(threadId, userId, now());
    return OK;
  });
  // Unread is "changed since this person last looked", so forgetting when they looked makes any
  // thread with content new to them again, and leaves the rest of their row alone.
  core.implement(threads.markUnread, async ({ threadId }, { caller }) => {
    const { userId } = await own(caller, threadId);
    await setRow(threadId, userId, { visited_at: null });
    return OK;
  });

  core.implement(
    threads.pin,
    async ({ threadId, pinned, orderKey }, { caller }) => {
      const { access, userId } = await own(caller, threadId);
      if (!pinned) {
        await setRow(threadId, userId, {
          pinned_at: null,
          pin_order_key: null,
        });
        return mine(threadId, userId);
      }
      // Pinning brings a thread back from settled and from snoozed. Its owner's pin brings the
      // thread itself back, or it would be pinned on a shelf nobody looks at.
      await setRow(threadId, userId, {
        pinned_at: now(),
        pin_order_key: orderKey ?? null,
        settled_at: null,
        snoozed_until: null,
        snoozed_at: null,
      });
      if (access.part === "owner") {
        await settleThread(threadId, { settled: false, by: "owner" });
      }
      return mine(threadId, userId);
    },
  );
  core.implement(
    threads.reorder,
    async ({ threadId, shelf, orderKey }, { caller }) => {
      const { userId } = await own(caller, threadId);
      await setRow(
        threadId,
        userId,
        shelf === "pinned"
          ? { pin_order_key: orderKey }
          : { active_order_key: orderKey },
      );
      return mine(threadId, userId);
    },
  );
  core.implement(threads.snooze, async ({ threadId, until }, { caller }) => {
    const { userId } = await own(caller, threadId);
    const at = now();
    await setRow(
      threadId,
      userId,
      until === null
        ? { snoozed_until: null, snoozed_at: null, last_snooze_wake_at: at }
        : { snoozed_until: until, snoozed_at: at },
    );
    return mine(threadId, userId);
  });
  core.implement(threads.settle, async ({ threadId, settled }, { caller }) => {
    const { access, userId } = await own(caller, threadId);
    const at = now();
    await setRow(
      threadId,
      userId,
      settled
        ? {
            settled_at: at,
            unsettled_at: null,
            pinned_at: null,
            pin_order_key: null,
            active_order_key: null,
          }
        : { settled_at: null, unsettled_at: at },
    );
    // The owner's settle finishes the thread for everyone. Anyone else's tidies their own inbox.
    if (access.part === "owner") {
      await settleThread(
        threadId,
        settled
          ? { settled: true, by: "owner" }
          : { settled: false, by: "owner" },
      );
    }
    return mine(threadId, userId);
  });
  core.implement(threads.watch, async ({ threadId, watching }, { caller }) => {
    const { access, userId } = await own(caller, threadId);
    if (watching) {
      // Whoever writes in it stays what they are, and has it in their inbox from now.
      await setRow(
        threadId,
        userId,
        { role: "watcher", inbox_at: now() },
        {
          role: "COALESCE(agents_thread_users.role, excluded.role)",
          inbox_at: "COALESCE(agents_thread_users.inbox_at, excluded.inbox_at)",
        },
      );
      return mine(threadId, userId);
    }
    // Its creator has it in their inbox for good. Anyone else who watches it may stop.
    if (access.part === "owner") {
      fail(
        "conflict",
        "Your own thread stays in your inbox. Settle it instead.",
      );
    }
    // A watcher's row is the watching: it goes, with what they kept about the thread.
    await db.run(
      "DELETE FROM agents_thread_users WHERE thread_id = ? AND user_id = ? AND role = 'watcher'",
      threadId,
      userId,
    );
    await announceViewer(platform, threadId, userId);
    return mine(threadId, userId);
  });

  core.implement(
    threads.setAutoSettle,
    async ({ threadId, enabled }, { caller }) => {
      await write(caller, threadId);
      await update(
        threadId,
        "auto_settle_disabled_at = ?",
        enabled ? null : now(),
      );
      await resync(threadId);
      return after(caller, threadId);
    },
  );

  // A person wrote in the thread themselves. Their row comes back from settled and snoozed, the
  // thread comes back for everyone, and settling by itself counts from here.
  core.implement(threads.wrote, async ({ threadId, userId, at }) => {
    const row = await threadRow(platform, threadId);
    if (row === undefined) return { settleAt: null };
    // The person's row and the thread's are written together: a message waits for this.
    await Promise.all([
      setRow(
        threadId,
        userId,
        {
          // Only its creator writes in a thread; the host, for one that has none.
          role: "owner",
          inbox_at: at,
          visited_at: at,
          settled_at: null,
          snoozed_until: null,
          snoozed_at: null,
          last_snooze_wake_at: at,
        },
        {
          role: "COALESCE(agents_thread_users.role, excluded.role)",
          inbox_at: "COALESCE(agents_thread_users.inbox_at, excluded.inbox_at)",
          visited_at:
            "MAX(COALESCE(agents_thread_users.visited_at, 0), excluded.visited_at)",
          // Only a row that was snoozed was woken.
          last_snooze_wake_at: `CASE WHEN agents_thread_users.snoozed_until IS NULL
          THEN agents_thread_users.last_snooze_wake_at ELSE excluded.last_snooze_wake_at END`,
        },
      ),
      db.run(
        "UPDATE agents_threads SET last_person_message_at = ?, unsettled_at = NULL WHERE id = ?",
        at,
        threadId,
      ),
      // One more message of theirs in this hour, for what the new thread page counts.
      db.run(
        `INSERT INTO agents_user_activity (user_id, hour, messages) VALUES (?, ?, 1)
         ON CONFLICT (user_id, hour) DO UPDATE SET messages = agents_user_activity.messages + 1`,
        userId,
        Math.floor(at / HOUR_MS) * HOUR_MS,
      ),
    ]);
    await settleThread(threadId, { settled: false, by: "message" });
    const fresh = await threadRow(platform, threadId);
    return {
      settleAt: fresh === undefined ? null : await settleTime(platform, fresh),
    };
  });

  // Asked by a thread that says it is at rest. The directory's half of the rule is checked here,
  // against the row as it is now, and the settling is one conditional write.
  core.implement(threads.settleDue, async ({ threadId, settle }) => {
    const row = await threadRow(platform, threadId);
    if (row === undefined)
      return { settled: false, settleAt: null, threadSettled: false };
    const settleAt = await settleTime(platform, row);
    const threadSettled = row.settled_at !== null;
    if (!settle || settleAt === null || settleAt > now()) {
      return { settled: false, settleAt, threadSettled };
    }
    // Due, but its sub-threads are still at work: not settled under them. The report of one
    // that ends wakes the thread, which asks again; one stopped without a report is caught when
    // the thread looks again in a while.
    if (await subthreadsAtWork(platform, threadId)) {
      const retry = platform.config.autoSettleMs ?? SETTLE_HELD_MS;
      return { settled: false, settleAt: now() + retry, threadSettled };
    }
    const settled = await settleThread(threadId, { settled: true, by: "auto" });
    return { settled, settleAt: null, threadSettled: true };
  });
}
