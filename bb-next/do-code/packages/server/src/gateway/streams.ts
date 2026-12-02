import type { Caller } from "@do-code/plugin";
import { readSse } from "@do-code/protocol";
import { threadAccess } from "../app/teams.ts";
import { CALLER_HEADER, encodeCaller } from "../caller.ts";
import type { Platform } from "../platform.ts";

/**
 * Losing access ends what is already open. A thread's actor holds the streams people have of it
 * (its events, and the leash of a terminal's stream that the gateway feeds), and says in
 * `docode_thread_streams` who has one. Whatever changes who may read (a thread made private, a
 * collaborator taken out, a member removed) calls `endStreams` afterwards: everyone with a
 * stream open on the threads in question is asked about again, by the one rule (`threadAccess`),
 * and the thread is told whose streams to end. Nobody else's stream is touched, and a thread
 * nobody is following is not woken.
 */
export type StreamScope =
  /** These threads: who reads them changed. */
  | { threadIds: readonly string[] }
  /** Every thread of a workspace, for one person: what they are in it changed. */
  | { workspaceId: string; userId: string };

type StreamRow = { thread_id: string; user_id: string };

/** How many ids one question names. */
const CHUNK = 50;

export async function endStreams(platform: Platform, scope: StreamScope): Promise<void> {
  const { db } = platform;
  if ("threadIds" in scope) await endFollowing(platform, scope.threadIds);
  const rows: StreamRow[] = [];
  if ("threadIds" in scope) {
    for (let at = 0; at < scope.threadIds.length; at += CHUNK) {
      const ids = scope.threadIds.slice(at, at + CHUNK);
      rows.push(
        ...(await db.all<StreamRow>(
          `SELECT thread_id, user_id FROM docode_thread_streams
            WHERE thread_id IN (${ids.map(() => "?").join(", ")})`,
          ...ids,
        )),
      );
    }
  } else {
    rows.push(
      ...(await db.all<StreamRow>(
        `SELECT s.thread_id, s.user_id FROM docode_thread_streams s
           JOIN docode_threads t ON t.id = s.thread_id
          WHERE s.user_id = ? AND t.workspace_id = ?`,
        scope.userId,
        scope.workspaceId,
      )),
    );
  }
  const drop = new Map<string, string[]>();
  for (const row of rows) {
    if ((await threadAccess(db, row.user_id, row.thread_id)) !== undefined) continue;
    drop.set(row.thread_id, [...(drop.get(row.thread_id) ?? []), row.user_id]);
  }
  await Promise.all(
    [...drop].map(async ([threadId, userIds]) => {
      try {
        const response = await platform.threads.get(threadId).fetch(
          new Request("http://thread/cut", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ drop: userIds }),
          }),
        );
        const { ended } = (await response.json()) as { ended?: number };
        if (!response.ok) throw new Error(`/cut answered ${response.status}`);
        // Rows nothing answered to were left by an actor that is gone: the thread takes out
        // its own as its streams end.
        if (ended !== 0) return;
        for (const userId of userIds) {
          await db.run(
            "DELETE FROM docode_thread_streams WHERE thread_id = ? AND user_id = ?",
            threadId,
            userId,
          );
        }
      } catch (error) {
        platform.onReport?.(error);
      }
    }),
  );
}

/**
 * Whoever follows these threads on the platform and may no longer read one stops hearing of it:
 * their subscription to its topic is ended. Who is subscribed is the platform's to know; asked
 * here is everyone in the thread's workspace, by the one rule. A thread that is gone ends
 * everyone's. (A member who leaves the workspace has every connection ended by the platform.)
 */
async function endFollowing(platform: Platform, threadIds: readonly string[]): Promise<void> {
  if (platform.live === undefined) return;
  const { db } = platform;
  for (const threadId of threadIds) {
    try {
      const people = await db.all<{ user_id: string }>(
        `SELECT m.user_id FROM docode_members m JOIN docode_threads t ON t.workspace_id = m.workspace_id
          WHERE t.id = ?`,
        threadId,
      );
      if (people.length === 0) {
        await revokeFollowing(platform, threadId, null, "This thread is gone.");
        continue;
      }
      for (const { user_id: userId } of people) {
        // Each on its own: one the platform did not take holds up nobody after it.
        if ((await threadAccess(db, userId, threadId)) !== undefined) continue;
        await revokeFollowing(
          platform,
          threadId,
          userId,
          "This thread is no longer yours to read.",
        );
      }
    } catch (error) {
      platform.onReport?.(error);
    }
  }
}

/** How long to wait before each further try of a revoke the platform did not take. */
export const REVOKE_RETRY_MS = [250, 1000, 4000];

/**
 * End a subscription (`Live.revoke`), tried again a few times if the platform does not take it.
 * Never throws: a revoke that never went through is reported, and the rest go on.
 */
export async function revokeFollowing(
  platform: Platform,
  threadId: string,
  userId: string | null,
  message: string,
): Promise<boolean> {
  const live = platform.live;
  if (live === undefined) return true;
  for (let attempt = 0; ; attempt++) {
    try {
      await live.revoke(threadId, userId, message);
      return true;
    } catch (error) {
      const wait = REVOKE_RETRY_MS[attempt];
      if (wait === undefined) {
        platform.onReport?.(error);
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** A thread and every thread under it, however deep. */
export async function threadAndBelow(platform: Platform, threadId: string): Promise<string[]> {
  const rows = await platform.db.all<{ id: string }>(
    `WITH RECURSIVE below (id) AS (
       SELECT id FROM docode_threads WHERE parent_id = ?
       UNION
       SELECT c.id FROM docode_threads c JOIN below ON c.parent_id = below.id
     )
     SELECT id FROM below`,
    threadId,
  );
  return [threadId, ...rows.map((row) => row.id).filter((id) => id !== threadId)];
}

const LEASH_RETRY_MS = 1000;

/**
 * Resolves once the person may no longer read the thread, for a stream the gateway feeds itself.
 * It holds a leash in the thread's actor, which ends with `closed` when the gateway says so. A
 * leash that ends otherwise (the actor was unloaded) is taken up again, after asking whether
 * the thread is still theirs. Never resolves after `signal` aborts.
 */
export async function accessEnded(
  platform: Platform,
  caller: Caller,
  threadId: string,
  signal: AbortSignal,
): Promise<void> {
  const never = new Promise<void>(() => {});
  const userId = caller.user;
  if (userId === null) return never;
  while (!signal.aborted) {
    let cut = false;
    try {
      const response = await platform.threads.get(threadId).fetch(
        new Request("http://thread/leash", {
          headers: { [CALLER_HEADER]: encodeCaller(caller) },
          signal,
        }),
      );
      // Asked once the leash is held: a change before this is seen here, one after ends it.
      if ((await threadAccess(platform.db, userId, threadId)) === undefined) {
        await response.body?.cancel().catch(() => undefined);
        return;
      }
      if (response.ok && response.body !== null) {
        // Piped under the signal, so that letting go of the stream lets go of the leash too,
        // whether or not the runtime ends a response when its request is aborted.
        const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), {
          signal,
        });
        for await (const event of readSse<{ type?: string }>(body)) {
          if (event.type === "closed") cut = true;
        }
      }
    } catch {
      // Aborted, or the actor could not be reached: asked again below.
    }
    if (cut) return;
    if (signal.aborted) break;
    await new Promise((resolve) => setTimeout(resolve, LEASH_RETRY_MS));
    if (!signal.aborted && (await threadAccess(platform.db, userId, threadId)) === undefined)
      return;
  }
  return never;
}
