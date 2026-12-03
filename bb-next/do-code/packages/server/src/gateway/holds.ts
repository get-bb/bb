import { randomBytes } from "node:crypto";
import { isPersonalWorkspace } from "@do-code/protocol";
import { migrateAppDatabase } from "../app/schema.ts";
import { threadAccess } from "../app/teams.ts";
import type { Platform } from "../platform.ts";

/**
 * How long to wait before each further round of a hold's revokes, the last again and again:
 * a hold is let go only once the platform has taken them all.
 */
export const REVOKE_RETRY_MS = [250, 1000, 2000, 5000];

/**
 * How long a change waits for its revokes before it answers. Past it the change is made all the
 * same, and the thread stays quiet until the platform takes them.
 */
export const REVOKE_WAIT_MS = 3_500;

type Held = {
  /** One for each change: whether it has been made (or given up), so that its revokes may go. */
  tokens: Map<string, boolean>;
  released: Promise<void>;
  release: () => void;
  settling: boolean;
};

/**
 * Losing a thread ends what its topic carries to you, with nothing in between: whoever changes
 * who may read a thread (makes it private, takes a collaborator out, deletes it) holds the
 * thread's topic first (`change`). From before the change is written until the platform has
 * ended the subscription of each person who lost the thread (`Live.revoke`), the thread's
 * publisher sends nothing (`held`): what the thread says meanwhile is folded into its state, and
 * one `reread` follows the release. So the platform never carries an item made after the change
 * to someone it took the thread from, whatever order things happen in.
 *
 * Fail closed: a revoke the platform does not take is asked again, without end, and the thread
 * stays quiet until it is taken. The hold is written down before the change, with the change, so
 * a backend that stops meanwhile finds it again at its next start (`load`) and holds the thread
 * until the revokes have gone.
 *
 * Who is revoked is asked anew at each round, by the one rule (`threadAccess`): every member of
 * the thread's workspace who may not read it now, or everyone when it is gone. A member removed
 * from the workspace is not among them: the platform ends all they had open itself.
 */
export class ReaderHolds {
  readonly #platform: Platform;
  readonly #held = new Map<string, Held>();
  #loading: Promise<void> | undefined;
  #loaded = false;
  #closed = false;
  readonly #wakes = new Set<() => void>();

  constructor(platform: Platform) {
    this.#platform = platform;
  }

  /** Read the holds a process before this one left, and see each through. */
  load(): Promise<void> {
    this.#loading ??= (async () => {
      const { db } = this.#platform;
      await migrateAppDatabase(db);
      const rows = await db.all<{ thread_id: string; token: string }>(
        "SELECT thread_id, token FROM docode_thread_holds",
      );
      // Whatever change wrote it was made or never will be: its revokes may go.
      for (const row of rows) this.#entry(row.thread_id).tokens.set(row.token, true);
      this.#loaded = true;
      for (const threadId of this.#held.keys()) void this.#settle(threadId);
    })().catch((error: unknown) => {
      this.#loading = undefined;
      throw error;
    });
    return this.#loading;
  }

  /**
   * Undefined when the thread's topic may carry something now. Otherwise what to wait for before
   * asking again: its release, or the holds of the last process being read.
   */
  held(threadId: string): Promise<void> | undefined {
    if (this.#closed) return undefined;
    if (!this.#loaded) {
      return this.load().catch((error: unknown) => {
        this.#platform.onReport?.(error);
        return this.#sleep(1000);
      });
    }
    return this.#held.get(threadId)?.released;
  }

  /**
   * Make a change after which some people may no longer read these threads: each thread is held
   * before it, and its revokes are asked for after it. Answers once every thread is released,
   * or after `REVOKE_WAIT_MS` with the holds kept and the revokes still being asked.
   */
  async change<T>(threadIds: readonly string[], work: () => Promise<T>): Promise<T> {
    if (threadIds.length === 0) return work();
    await this.load();
    const token = randomBytes(8).toString("hex");
    const entries = threadIds.map((threadId) => this.#entry(threadId));
    // Held here, before anything is written: a thread that speaks from now on waits.
    for (const entry of entries) entry.tokens.set(token, false);
    let result: T;
    try {
      await this.#platform.db.batch(
        threadIds.map((threadId) => ({
          sql: "INSERT INTO docode_thread_holds (thread_id, token, created_at) VALUES (?, ?, ?)",
          params: [threadId, token, Date.now()],
        })),
      );
      result = await work();
    } finally {
      // Made, or failed: either way whoever may not read a thread now is cut off, and then it
      // goes on.
      for (const [index, threadId] of threadIds.entries()) {
        entries[index]!.tokens.set(token, true);
        void this.#settle(threadId);
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(entries.map((entry) => entry.released)),
      new Promise((resolve) => (timer = setTimeout(resolve, REVOKE_WAIT_MS))),
    ]);
    clearTimeout(timer);
    return result;
  }

  /** Stop asking: the process is closing. What is held stays written for the next one. */
  close(): void {
    this.#closed = true;
    for (const wake of [...this.#wakes]) wake();
    for (const entry of this.#held.values()) entry.release();
  }

  #entry(threadId: string): Held {
    let entry = this.#held.get(threadId);
    if (entry === undefined) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      entry = { tokens: new Map(), released, release, settling: false };
      this.#held.set(threadId, entry);
    }
    return entry;
  }

  /** Revoke until the platform has taken every one, then let the thread go. One at a time. */
  async #settle(threadId: string): Promise<void> {
    const entry = this.#held.get(threadId);
    if (entry === undefined || entry.settling) return;
    entry.settling = true;
    const { db } = this.#platform;
    let failures = 0;
    try {
      while (!this.#closed) {
        const ready = [...entry.tokens].filter(([, made]) => made).map(([token]) => token);
        // A change still being made: its end starts this again.
        if (ready.length === 0) return;
        try {
          if (await this.#revokeAll(threadId, failures === 0)) {
            await db.run(
              `DELETE FROM docode_thread_holds
                WHERE thread_id = ? AND token IN (${ready.map(() => "?").join(", ")})`,
              threadId,
              ...ready,
            );
            for (const token of ready) entry.tokens.delete(token);
            if (entry.tokens.size === 0) {
              this.#held.delete(threadId);
              entry.release();
              return;
            }
            // Another change came meanwhile: its revokes are asked for too.
            failures = 0;
            continue;
          }
        } catch (error) {
          if (failures === 0) this.#platform.onReport?.(error);
        }
        await this.#sleep(REVOKE_RETRY_MS[Math.min(failures, REVOKE_RETRY_MS.length - 1)]!);
        failures++;
      }
    } finally {
      entry.settling = false;
    }
  }

  /** One round: whether the platform took the revoke of everyone who may not read the thread. */
  async #revokeAll(threadId: string, report: boolean): Promise<boolean> {
    const { db, live } = this.#platform;
    if (live === undefined) return true;
    const ask = async (userId: string | null, message: string) => {
      try {
        await live.revoke(threadId, userId, message);
        return true;
      } catch (error) {
        if (report) this.#platform.onReport?.(error);
        return false;
      }
    };
    const thread = await db.get<{ workspace_id: string }>(
      "SELECT workspace_id FROM docode_threads WHERE id = ?",
      threadId,
    );
    if (thread === undefined) return ask(null, "This thread is gone.");
    // In a person's own workspace nobody else ever read it.
    const people = isPersonalWorkspace(thread.workspace_id)
      ? []
      : await db.all<{ user_id: string }>(
          "SELECT user_id FROM docode_members WHERE workspace_id = ?",
          thread.workspace_id,
        );
    let all = true;
    // Each on its own: one the platform did not take holds up nobody after it.
    for (const { user_id: userId } of people) {
      if ((await threadAccess(db, userId, threadId)) !== undefined) continue;
      if (!(await ask(userId, "This thread is no longer yours to read."))) all = false;
    }
    return all;
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        this.#wakes.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.#wakes.add(wake);
    });
  }
}
