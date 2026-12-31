import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { attachments, bot, id, reactions, type Attachments } from "../contract";
import type { Binding } from "./api";
import type { Message } from "./entries";
import { GrokBotError } from "./errors";

const binding = z.object({
  bot,
  session: z.string(),
  user: id,
  team: z.number().nullable(),
});
const room = z.object({
  owner: id,
  data: z.string(),
  cursor: z.string().nullable(),
  syncing: z.number(),
});
const texts = z.array(z.string());

export function store(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rooms(
      thread TEXT PRIMARY KEY, owner TEXT NOT NULL, identity TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL, cursor TEXT, syncing INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS seen(
      thread TEXT NOT NULL, message TEXT NOT NULL, seq INTEGER,
      emoji TEXT, attachments TEXT, paths TEXT, choices TEXT,
      PRIMARY KEY(thread,message)
    );
    CREATE TABLE IF NOT EXISTS sends(
      thread TEXT NOT NULL, request TEXT NOT NULL, token TEXT NOT NULL,
      PRIMARY KEY(thread,request)
    );
    CREATE INDEX IF NOT EXISTS sends_token ON sends(thread,token);
    CREATE INDEX IF NOT EXISTS seen_pending ON seen(thread) WHERE seq IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS seen_seq ON seen(thread,seq);
  `);
  const hasMessage = db.prepare(
    "SELECT 1 FROM seen WHERE thread=? AND message=?",
  );
  const hasToken = db.prepare("SELECT 1 FROM sends WHERE thread=? AND token=?");
  const placeholder = (token: string) => "sent:" + token;

  function list(column: "paths" | "choices", thread: string, message: string) {
    const row = db
      .prepare(
        "SELECT " + column + " AS value FROM seen WHERE thread=? AND message=?",
      )
      .get(thread, message);
    const parsed = z.object({ value: z.string() }).safeParse(row);
    return parsed.success ? texts.parse(JSON.parse(parsed.data.value)) : [];
  }
  function saved(thread: string, message: string) {
    const row = z
      .object({ attachments: z.string() })
      .safeParse(
        db
          .prepare("SELECT attachments FROM seen WHERE thread=? AND message=?")
          .get(thread, message),
      );
    return row.success
      ? attachments.parse(JSON.parse(row.data.attachments))
      : undefined;
  }
  function bySeq<T>(
    column: "emoji" | "attachments",
    thread: string,
    schema: z.ZodType<T>,
  ) {
    const out: Record<string, T> = {};
    for (const row of db
      .prepare(
        "SELECT seq, " +
          column +
          " AS value FROM seen WHERE thread=? AND seq IS NOT NULL AND " +
          column +
          " IS NOT NULL",
      )
      .all(thread)) {
      const { seq, value } = z
        .object({ seq: z.number(), value: z.string() })
        .parse(row);
      out[seq] = schema.parse(JSON.parse(value));
    }
    return out;
  }
  return {
    get(thread: string, owner: string) {
      const raw = db.prepare("SELECT * FROM rooms WHERE thread=?").get(thread);
      if (!raw) return;
      const parsed = room.parse(raw);
      if (parsed.owner !== owner)
        throw new GrokBotError("This bot belongs to a different bb user.");
      return {
        binding: binding.parse(JSON.parse(parsed.data)),
        cursor: parsed.cursor,
        syncing: !!parsed.syncing,
      };
    },
    find(owner: string, user: string, team: number | null, botId: string) {
      const row = db
        .prepare("SELECT thread FROM rooms WHERE identity=?")
        .get(JSON.stringify([owner, user, team, botId]));
      return row ? z.object({ thread: id }).parse(row).thread : undefined;
    },
    threads: () =>
      db
        .prepare("SELECT thread FROM rooms")
        .all()
        .map((r) => z.object({ thread: id }).parse(r).thread),
    add(thread: string, owner: string, b: Binding) {
      const result = db
        .prepare(
          "INSERT OR IGNORE INTO rooms(thread,owner,identity,data) VALUES (?,?,?,?)",
        )
        .run(
          thread,
          owner,
          JSON.stringify([owner, b.user, b.team, b.bot.id]),
          JSON.stringify(binding.parse(b)),
        );
      if (!result.changes)
        throw new GrokBotError(
          "Already connected. Use the existing bb thread for this bot.",
        );
    },
    describe(thread: string, b: Binding) {
      db.prepare("UPDATE rooms SET data=? WHERE thread=?").run(
        JSON.stringify(binding.parse(b)),
        thread,
      );
    },
    seen: (thread: string, message: string) =>
      !!hasMessage.get(thread, message),
    sent: (thread: string, token: string) => !!hasToken.get(thread, token),
    record: db.transaction((thread: string, ids: string[]) => {
      const insert = db.prepare(
        "INSERT OR IGNORE INTO seen(thread,message) VALUES (?,?)",
      );
      for (const message of ids) insert.run(thread, message);
    }),
    recordSent(thread: string, token: string) {
      db.prepare("INSERT OR IGNORE INTO seen(thread,message) VALUES (?,?)").run(
        thread,
        placeholder(token),
      );
    },
    adopt(thread: string, token: string, message: string) {
      db.prepare(
        "UPDATE OR IGNORE seen SET message=? WHERE thread=? AND message=?",
      ).run(message, thread, placeholder(token));
    },
    updateMetadata: db.transaction((thread: string, messages: Message[]) => {
      const write = db.prepare(
        `UPDATE seen SET emoji=@emoji, attachments=@files, paths=@paths, choices=@choices
         WHERE thread=@thread AND message=@message
         AND (emoji IS NOT @emoji OR attachments IS NOT @files
           OR paths IS NOT @paths OR choices IS NOT @choices)`,
      );
      const json = (value: unknown[]) =>
        value.length ? JSON.stringify(value) : null;
      let changed = false;
      for (const m of messages)
        if (
          write.run({
            thread,
            message: m.id,
            emoji: json(m.reactions),
            files: m.attachments ? JSON.stringify(m.attachments) : null,
            paths: json(m.paths),
            choices: json(m.values),
          }).changes
        )
          changed = true;
      return changed;
    }),
    attachments: (thread: string): Record<string, Attachments> =>
      bySeq("attachments", thread, attachments),
    reactions: (thread: string) => bySeq("emoji", thread, reactions),
    path: (thread: string, message: string, file: string) =>
      list("paths", thread, message)[Number(file)],
    option(thread: string, message: string, index: number) {
      const value = list("choices", thread, message)[index];
      if (value === undefined || !saved(thread, message)?.picker?.open)
        throw new GrokBotError("This choice is no longer available.");
      return value;
    },
    approval(thread: string, message: string) {
      const [request] = list("choices", thread, message);
      if (!request || saved(thread, message)?.approval?.status !== "pending")
        throw new GrokBotError("This approval is no longer open.");
      return request;
    },
    unindexed: (thread: string) =>
      db
        .prepare(
          "SELECT message FROM seen WHERE thread=? AND seq IS NULL ORDER BY rowid",
        )
        .all(thread)
        .map((r) => z.object({ message: id }).parse(r).message),
    lastSeq: (thread: string) =>
      z
        .object({ seq: z.number() })
        .parse(
          db
            .prepare(
              "SELECT COALESCE(MAX(seq),0) AS seq FROM seen WHERE thread=?",
            )
            .get(thread),
        ).seq,
    index: db.transaction((thread: string, ids: string[], seqs: number[]) => {
      if (seqs.length !== ids.length) return false;
      const assign = db.prepare(
        "UPDATE seen SET seq=? WHERE thread=? AND message=? AND seq IS NULL",
      );
      for (const [i, message] of ids.entries())
        assign.run(seqs[i], thread, message);
      return true;
    }),
    advance(thread: string, cursor: string) {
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
      for (const table of ["seen", "rooms", "sends"])
        db.prepare("DELETE FROM " + table + " WHERE thread=?").run(thread);
    },
  };
}
export type Rooms = ReturnType<typeof store>;
