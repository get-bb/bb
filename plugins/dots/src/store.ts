import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { dot, id, reactions, callSummary, type CallSummary } from "../contract";
import { DotsError, roomId, type Binding } from "./api";
export const migrations = [
  `
 CREATE TABLE rooms(thread TEXT PRIMARY KEY,owner TEXT NOT NULL,identity TEXT NOT NULL UNIQUE,data TEXT NOT NULL,cursor TEXT,syncing INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE seen(thread TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(thread,message));
 CREATE TABLE sends(thread TEXT NOT NULL, request TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(thread,request));
 CREATE INDEX sends_token ON sends(thread,token);
`,
  `ALTER TABLE rooms ADD COLUMN reactions_loaded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE seen ADD COLUMN seq INTEGER;
ALTER TABLE seen ADD COLUMN emoji TEXT;
CREATE INDEX seen_pending ON seen(thread) WHERE seq IS NULL;
CREATE INDEX seen_reactions ON seen(thread) WHERE emoji IS NOT NULL;
CREATE UNIQUE INDEX seen_seq ON seen(thread,seq);`,
  `ALTER TABLE seen ADD COLUMN call_summary TEXT;
CREATE INDEX seen_calls ON seen(thread) WHERE call_summary IS NOT NULL;
UPDATE rooms SET reactions_loaded=0;`,
];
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
  reactions_loaded: z.number(),
});
export function store(db: Database.Database) {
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
      loaded: !!parsed.reactions_loaded,
    };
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
    loaded(thread: string) {
      db.prepare("UPDATE rooms SET reactions_loaded=1 WHERE thread=?").run(
        thread,
      );
    },
    updateMetadata: db.transaction(
      (
        thread: string,
        messages: {
          id: string;
          reactions: string[];
          call: CallSummary | null;
        }[],
      ) => {
        const write = db.prepare(
          "UPDATE seen SET emoji=?, call_summary=? WHERE thread=? AND message=? AND (emoji IS NOT ? OR call_summary IS NOT ?)",
        );
        let changed = false;
        for (const m of messages) {
          const data = m.reactions.length ? JSON.stringify(m.reactions) : null;
          const detail = m.call ? JSON.stringify(m.call) : null;
          if (write.run(data, detail, thread, m.id, data, detail).changes)
            changed = true;
        }
        return changed;
      },
    ),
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
