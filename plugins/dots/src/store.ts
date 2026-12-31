import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  dot,
  id,
  reactions,
  callSummary,
  type CallSummary,
  attachments,
  type Attachments,
} from "../contract";
import { DotsError, roomId, type Binding } from "./api";
const binding = z.object({
  dot,
  room: roomId,
  user: id,
  account: id,
  member: id,
});
const row = z.object({
  owner: id,
  data: z.string(),
  cursor: z.string().nullable(),
  syncing: z.number(),
});
export function store(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms(
      thread TEXT PRIMARY KEY, owner TEXT NOT NULL, identity TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL, cursor TEXT, syncing INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS seen(
      thread TEXT NOT NULL, message TEXT NOT NULL, seq INTEGER, emoji TEXT, call_summary TEXT, attachments TEXT,
      PRIMARY KEY(thread,message)
    );
    CREATE TABLE IF NOT EXISTS sends(
      thread TEXT NOT NULL, request TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(thread,request)
    );
    CREATE INDEX IF NOT EXISTS sends_token ON sends(thread,token);
    CREATE INDEX IF NOT EXISTS seen_pending ON seen(thread) WHERE seq IS NULL;
    CREATE INDEX IF NOT EXISTS seen_reactions ON seen(thread) WHERE emoji IS NOT NULL;
    CREATE INDEX IF NOT EXISTS seen_calls ON seen(thread) WHERE call_summary IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS seen_seq ON seen(thread,seq);
  `);
  if (
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('seen') WHERE name='attachments'",
      )
      .get()
  ) {
    db.exec("ALTER TABLE seen ADD COLUMN attachments TEXT");
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS seen_files ON seen(thread) WHERE attachments IS NOT NULL",
  );
  const hasMessage = db.prepare(
    "SELECT 1 FROM seen WHERE thread=? AND message=?",
  );
  const hasToken = db.prepare("SELECT 1 FROM sends WHERE thread=? AND token=?");
  function get(thread: string, owner: string) {
    const raw = db.prepare("SELECT * FROM rooms WHERE thread=?").get(thread);
    if (!raw) return;
    const parsed = row.parse(raw);
    if (parsed.owner !== owner)
      throw new DotsError("This Dot belongs to a different bb user.");
    return {
      binding: binding.parse(JSON.parse(parsed.data)),
      cursor: parsed.cursor,
      syncing: !!parsed.syncing,
    };
  }
  function media(thread: string, message: string) {
    const entry = db
      .prepare(
        "SELECT attachments FROM seen WHERE thread=? AND message=? AND attachments IS NOT NULL",
      )
      .get(thread, message);
    if (!entry) return null;
    return attachments.parse(
      JSON.parse(
        z.object({ attachments: z.string() }).parse(entry).attachments,
      ),
    );
  }
  return {
    get,
    find(owner: string, account: string, user: string, dot: string) {
      const result = db
        .prepare("SELECT thread FROM rooms WHERE identity=?")
        .get(JSON.stringify([owner, account, user, dot]));
      return result ? z.object({ thread: id }).parse(result).thread : undefined;
    },
    seen(thread: string, message: string) {
      return !!hasMessage.get(thread, message);
    },
    sent(thread: string, token: string) {
      return !!hasToken.get(thread, token);
    },
    record: db.transaction((thread: string, ids: string[]) => {
      const insert = db.prepare(
        "INSERT OR IGNORE INTO seen(thread,message) VALUES (?,?)",
      );
      for (const message of ids) insert.run(thread, message);
    }),
    threads: () =>
      db
        .prepare("SELECT thread FROM rooms")
        .all()
        .map((r) => z.object({ thread: id }).parse(r).thread),
    add(thread: string, owner: string, b: Binding, cursor: string | null) {
      const identity = JSON.stringify([owner, b.account, b.user, b.dot.id]);
      const out = db
        .prepare(
          "INSERT OR IGNORE INTO rooms(thread,owner,identity,data,cursor) VALUES (?,?,?,?,?)",
        )
        .run(thread, owner, identity, JSON.stringify(binding.parse(b)), cursor);
      if (!out.changes)
        throw new DotsError(
          "Already connected. Use the existing bb thread for this Dot.",
        );
    },
    updateMetadata: db.transaction(
      (
        thread: string,
        messages: {
          id: string;
          reactions: string[];
          call: CallSummary | null;
          attachments: Attachments | null;
        }[],
      ) => {
        const write = db.prepare(
          `UPDATE seen SET emoji=@emoji, call_summary=@call, attachments=@files
           WHERE thread=@thread AND message=@message
           AND (emoji IS NOT @emoji OR call_summary IS NOT @call OR attachments IS NOT @files)`,
        );
        let changed = false;
        for (const m of messages) {
          const data = m.reactions.length ? JSON.stringify(m.reactions) : null;
          const detail = m.call ? JSON.stringify(m.call) : null;
          if (
            write.run({
              thread,
              message: m.id,
              emoji: data,
              call: detail,
              files: m.attachments ? JSON.stringify(m.attachments) : null,
            }).changes
          )
            changed = true;
        }
        return changed;
      },
    ),
    attachments(thread: string) {
      const out: Record<string, Attachments> = {};
      for (const row of db
        .prepare(
          "SELECT seq, attachments FROM seen WHERE thread=? AND seq IS NOT NULL AND attachments IS NOT NULL",
        )
        .all(thread)) {
        const data = z
          .object({ seq: z.number(), attachments: z.string() })
          .parse(row);
        out[data.seq] = attachments.parse(JSON.parse(data.attachments));
      }
      return out;
    },
    hasFile(thread: string, message: string, file: string) {
      return media(thread, message)?.files.some((f) => f.id === file) ?? false;
    },
    option(thread: string, message: string, index: number) {
      const picker = media(thread, message)?.picker;
      if (!picker || picker.selected !== null || !picker.options[index])
        throw new DotsError("This choice is no longer available.");
      return picker.options[index];
    },
    callHistory(thread: string) {
      const out: Record<string, CallSummary> = {};
      for (const entry of db
        .prepare(
          "SELECT seq,call_summary FROM seen WHERE thread=? AND seq IS NOT NULL AND call_summary IS NOT NULL",
        )
        .all(thread)) {
        const { seq, call_summary } = z
          .object({ seq: z.number(), call_summary: z.string() })
          .parse(entry);
        out[seq] = callSummary.parse(JSON.parse(call_summary));
      }
      return out;
    },
    reactions(thread: string) {
      const out: Record<string, string[]> = {};
      for (const entry of db
        .prepare(
          "SELECT seq,emoji FROM seen WHERE thread=? AND seq IS NOT NULL AND emoji IS NOT NULL",
        )
        .all(thread)) {
        const { seq, emoji } = z
          .object({ seq: z.number(), emoji: z.string() })
          .parse(entry);
        out[seq] = reactions.parse(JSON.parse(emoji));
      }
      return out;
    },
    unindexed(thread: string) {
      return db
        .prepare(
          "SELECT message FROM seen WHERE thread=? AND seq IS NULL ORDER BY rowid",
        )
        .all(thread)
        .map((x) => z.object({ message: id }).parse(x).message);
    },
    lastSeq(thread: string) {
      return z
        .object({ seq: z.number() })
        .parse(
          db
            .prepare(
              "SELECT COALESCE(MAX(seq),0) AS seq FROM seen WHERE thread=?",
            )
            .get(thread),
        ).seq;
    },
    index: db.transaction((thread: string, ids: string[], seqs: number[]) => {
      if (seqs.length !== ids.length) return false;
      const assign = db.prepare(
        "UPDATE seen SET seq=? WHERE thread=? AND message=? AND seq IS NULL",
      );
      for (const [i, message] of ids.entries())
        assign.run(seqs[i], thread, message);
      return true;
    }),
    advance(thread: string, cursor: string | null) {
      db.prepare("UPDATE rooms SET cursor=?,syncing=0 WHERE thread=?").run(
        cursor,
        thread,
      );
    },
    token(thread: string, request: string) {
      db.prepare("INSERT OR IGNORE INTO sends VALUES(?,?,?)").run(
        thread,
        request,
        randomUUID(),
      );
      return z
        .object({ token: z.uuid() })
        .parse(
          db
            .prepare("SELECT token FROM sends WHERE thread=? AND request=?")
            .get(thread, request),
        ).token;
    },
    remove(thread: string) {
      db.prepare("DELETE FROM seen WHERE thread=?").run(thread);
      db.prepare("DELETE FROM rooms WHERE thread=?").run(thread);
      db.prepare("DELETE FROM sends WHERE thread=?").run(thread);
    },
  };
}
export type Rooms = ReturnType<typeof store>;
