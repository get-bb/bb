import {
  type MessageFile,
  type MessageImage,
  messageFilesOf,
  type QueuedInput,
} from "@do-code/protocol";
import type { ActorHost } from "@do-code/runtime";

/** A message that waits in a thread's queue: everything needed to send it when its turn comes. */
export type QueuedMessage = {
  /** The id its sender gave it, else one made up here. Its message carries it as `clientId`. */
  id: string;
  text: string;
  images: MessageImage[];
  /** The files sent with it that are not pictures: already among the thread's blobs. */
  files: MessageFile[];
  /** Who sent it. Null for the host or another thread. */
  userId: string | null;
  author?: { id: string; name: string };
  timezone: string | null;
  createdAt: number;
  held: boolean;
};

type Row = {
  id: string;
  text: string;
  images: string;
  files: string | null;
  user_id: string | null;
  author: string | null;
  timezone: string | null;
  created_at: number;
  held: number;
};

/** A row of the queue as the message it is. */
function messageOf(row: Row): QueuedMessage {
  return {
    id: row.id,
    text: row.text,
    images: JSON.parse(row.images) as MessageImage[],
    files: row.files === null ? [] : messageFilesOf(JSON.parse(row.files)),
    userId: row.user_id,
    ...(row.author === null
      ? {}
      : { author: JSON.parse(row.author) as { id: string; name: string } }),
    timezone: row.timezone,
    createdAt: Number(row.created_at),
    held: Number(row.held) === 1,
  };
}

/**
 * The thread's own queue: messages sent while a run was going that are to start runs of their
 * own, in order. It is a table of the thread's actor and not the harness's inbox, so that what
 * waits can be edited, put in another order, removed, sent into the running work, and held.
 *
 * Beside it is the list of what `threads.send` has accepted, by the request's id and by the
 * message's, so that a message sent twice is taken once however it was delivered.
 */
export class ThreadQueue {
  readonly #sql: ActorHost["sql"];

  constructor(sql: ActorHost["sql"]) {
    this.#sql = sql;
  }

  async open(): Promise<void> {
    await this.#sql.exec(
      `CREATE TABLE IF NOT EXISTS docode_queue (
         id TEXT PRIMARY KEY,
         position INTEGER NOT NULL,
         text TEXT NOT NULL,
         images TEXT NOT NULL,
         user_id TEXT,
         author TEXT,
         timezone TEXT,
         created_at INTEGER NOT NULL,
         held INTEGER NOT NULL DEFAULT 0
       )`,
    );
    await this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS docode_sent (key TEXT PRIMARY KEY, result TEXT NOT NULL)",
    );
    await this.#sql.exec(
      "CREATE TABLE IF NOT EXISTS docode_steers (submission TEXT PRIMARY KEY, message TEXT NOT NULL)",
    );
    // A queue made before messages carried files has no column for them.
    const columns = await this.#sql.all<{ name: string }>(
      "SELECT name FROM pragma_table_info('docode_queue')",
    );
    if (!columns.some((column) => column.name === "files")) {
      await this.#sql.exec("ALTER TABLE docode_queue ADD COLUMN files TEXT");
    }
  }

  /** A value the actor keeps for itself between loads, such as what it last told the directory. */
  async note(key: string): Promise<string | undefined> {
    return (
      await this.#sql.get<{ result: string }>(
        "SELECT result FROM docode_sent WHERE key = ?",
        `note:${key}`,
      )
    )?.result;
  }

  async setNote(key: string, value: string): Promise<void> {
    await this.#sql.run(
      "INSERT INTO docode_sent (key, result) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET result = excluded.result",
      `note:${key}`,
      value,
    );
  }

  /** What waits, first to go first. */
  async list(): Promise<QueuedMessage[]> {
    const rows = await this.#sql.all<Row>(
      "SELECT id, text, images, files, user_id, author, timezone, created_at, held FROM docode_queue ORDER BY position, created_at",
    );
    return rows.map(messageOf);
  }

  /**
   * The message that goes next, if any. Only it is read: each message can carry pictures, and
   * the queue has no bound, so what only needs the first does not read them all.
   */
  async first(): Promise<QueuedMessage | undefined> {
    const row = await this.#sql.get<Row>(
      "SELECT id, text, images, files, user_id, author, timezone, created_at, held FROM docode_queue ORDER BY position, created_at LIMIT 1",
    );
    return row === undefined ? undefined : messageOf(row);
  }

  /** One message that waits, by its id. */
  async get(id: string): Promise<QueuedMessage | undefined> {
    const row = await this.#sql.get<Row>(
      "SELECT id, text, images, files, user_id, author, timezone, created_at, held FROM docode_queue WHERE id = ?",
      id,
    );
    return row === undefined ? undefined : messageOf(row);
  }

  /** Whether anything waits, without reading what. */
  async any(): Promise<boolean> {
    return (
      (await this.#sql.get<{ one: number }>("SELECT 1 AS one FROM docode_queue LIMIT 1")) !==
      undefined
    );
  }

  /** Put a message last. In a queue that is held it is held too: the hold is the queue's. */
  async add(message: Omit<QueuedMessage, "held">): Promise<void> {
    await this.#sql.run(
      `INSERT INTO docode_queue (id, position, text, images, files, user_id, author, timezone, created_at, held)
       VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM docode_queue), ?, ?, ?, ?, ?, ?, ?,
               (SELECT COALESCE(MAX(held), 0) FROM docode_queue))`,
      message.id,
      message.text,
      JSON.stringify(message.images),
      message.files.length === 0 ? null : JSON.stringify(message.files),
      message.userId,
      message.author === undefined ? null : JSON.stringify(message.author),
      message.timezone,
      message.createdAt,
    );
  }

  async has(id: string): Promise<boolean> {
    return (
      (await this.#sql.get<{ id: string }>("SELECT id FROM docode_queue WHERE id = ?", id)) !==
      undefined
    );
  }

  async edit(id: string, text: string): Promise<void> {
    await this.#sql.run("UPDATE docode_queue SET text = ? WHERE id = ?", text, id);
  }

  async remove(id: string): Promise<void> {
    await this.#sql.run("DELETE FROM docode_queue WHERE id = ?", id);
  }

  /** Move a message to just before another, or to the end. Both must be in the queue. */
  async move(id: string, beforeId: string | null): Promise<void> {
    const order = (await this.list()).map((message) => message.id).filter((one) => one !== id);
    order.splice(beforeId === null ? order.length : order.indexOf(beforeId), 0, id);
    await this.#sql.transaction(async (tx) => {
      for (const [position, one] of order.entries()) {
        await tx.run("UPDATE docode_queue SET position = ? WHERE id = ?", position, one);
      }
    });
  }

  /**
   * A message sent into the run that is going, kept until the run has taken it: a run that is
   * stopped first leaves it untaken, and it is put back here (`takeBack`).
   */
  async steered(submission: string, message: Omit<QueuedMessage, "held">): Promise<void> {
    await this.#sql.run(
      "INSERT OR REPLACE INTO docode_steers (submission, message) VALUES (?, ?)",
      submission,
      JSON.stringify(message),
    );
  }

  /** The messages sent into a run that it may not have taken yet, in the order they were sent. */
  async steers(): Promise<{ submission: string; message: Omit<QueuedMessage, "held"> }[]> {
    const rows = await this.#sql.all<{ submission: string; message: string }>(
      "SELECT submission, message FROM docode_steers ORDER BY rowid",
    );
    return rows.map((row) => ({
      submission: row.submission,
      message: JSON.parse(row.message) as Omit<QueuedMessage, "held">,
    }));
  }

  /**
   * Put messages a run did not take first in the queue, in the order given, and forget them as
   * steers, at once. Held if `held`, else if the queue is.
   */
  async takeBack(
    taken: readonly string[],
    back: readonly { submission: string; message: Omit<QueuedMessage, "held"> }[],
    held: boolean,
  ): Promise<void> {
    await this.#sql.transaction(async (tx) => {
      const first = await tx.get<{ position: number | null; held: number | null }>(
        "SELECT MIN(position) AS position, MAX(held) AS held FROM docode_queue",
      );
      const start = Number(first?.position ?? 0) - back.length;
      const hold = held || Number(first?.held ?? 0) === 1;
      if (held) await tx.run("UPDATE docode_queue SET held = 1");
      for (const [index, { submission, message }] of back.entries()) {
        await tx.run(
          `INSERT OR IGNORE INTO docode_queue (id, position, text, images, files, user_id, author, timezone, created_at, held)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          message.id,
          start + index,
          message.text,
          JSON.stringify(message.images),
          message.files.length === 0 ? null : JSON.stringify(message.files),
          message.userId,
          message.author === undefined ? null : JSON.stringify(message.author),
          message.timezone,
          message.createdAt,
          hold ? 1 : 0,
        );
        await tx.run("DELETE FROM docode_steers WHERE submission = ?", submission);
      }
      for (const submission of taken) {
        await tx.run("DELETE FROM docode_steers WHERE submission = ?", submission);
      }
    });
  }

  /** Hold everything that waits, or let it go again. */
  async hold(held: boolean): Promise<void> {
    await this.#sql.run("UPDATE docode_queue SET held = ?", held ? 1 : 0);
  }

  /** What `threads.send` answered when it first took a message by one of these keys. */
  async accepted<T>(keys: readonly string[]): Promise<T | undefined> {
    for (const key of keys) {
      const row = await this.#sql.get<{ result: string }>(
        "SELECT result FROM docode_sent WHERE key = ?",
        key,
      );
      if (row !== undefined) return JSON.parse(row.result) as T;
    }
    return undefined;
  }

  /** Whether `threads.send` has taken any message in this thread yet. */
  async acceptedAny(): Promise<boolean> {
    const row = await this.#sql.get<{ key: string }>(
      "SELECT key FROM docode_sent WHERE key LIKE 'r:%' LIMIT 1",
    );
    return row !== undefined;
  }

  async accept(keys: readonly string[], result: unknown): Promise<void> {
    for (const key of keys) {
      await this.#sql.run(
        "INSERT OR IGNORE INTO docode_sent (key, result) VALUES (?, ?)",
        key,
        JSON.stringify(result),
      );
    }
  }
}

/** The queue as a client is shown it, after what the running work has yet to take in. */
export function queuedInputs(queue: readonly QueuedMessage[], after: number): QueuedInput[] {
  return queue.map((message, index) => ({
    id: message.id,
    mode: "followUp",
    text: message.text,
    createdAt: message.createdAt,
    ...(message.author === undefined ? {} : { author: message.author }),
    ...(message.files.length === 0 ? {} : { files: message.files }),
    position: after + index,
    ...(message.held ? { held: true } : {}),
  }));
}
