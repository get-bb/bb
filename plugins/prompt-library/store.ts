import { randomUUID } from "node:crypto";
import type { StorageApi } from "@get-bb/plugin";
import type { ComposerDraft } from "@get-bb/plugin/ui";
import { promptSchema } from "./contract.js";

type PluginDatabase = ReturnType<StorageApi["sqlite"]>;

export const STARRED_PROMPT_MIGRATIONS = [
  `CREATE TABLE starred_prompts (
    id TEXT PRIMARY KEY,
    prompt_json TEXT NOT NULL,
    text TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  )`,
  `ALTER TABLE starred_prompts ADD COLUMN title TEXT`,
  // SQLite cannot drop a UNIQUE column rule, so the table is made again. '' is the owner.
  `CREATE TABLE starred_prompts_by_person (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    prompt_json TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    title TEXT,
    UNIQUE (person_id, text)
  );
  INSERT INTO starred_prompts_by_person
    SELECT id, '', prompt_json, text, created_at, last_used_at, title FROM starred_prompts;
  DROP TABLE starred_prompts;
  ALTER TABLE starred_prompts_by_person RENAME TO starred_prompts;`,
];

export interface StarredPrompt {
  id: string;
  title: string | null;
  prompt: ComposerDraft;
  createdAt: number;
  lastUsedAt: number | null;
}

interface StarredPromptRecord {
  id: string;
  title: string | null;
  prompt_json: string;
  created_at: number;
  last_used_at: number | null;
}

function fromRecord(record: StarredPromptRecord): StarredPrompt {
  const { text, mentions } = promptSchema.parse(JSON.parse(record.prompt_json));
  return {
    id: record.id,
    title: record.title,
    prompt: { text, mentions },
    createdAt: record.created_at,
    lastUsedAt: record.last_used_at,
  };
}

export interface StarredPromptStore {
  list(): StarredPrompt[];
  star(
    prompt: ComposerDraft,
    title: string | null,
    now: number,
  ): StarredPrompt | null;
  setTitle(id: string, title: string | null): boolean;
  unstar(id: string): boolean;
  markUsed(id: string, now: number): void;
}

/** The starred prompts of one person. "" is the owner of the bb. */
export function createStarredPromptStore(
  db: PluginDatabase,
  personId = "",
): StarredPromptStore {
  const listStatement = db.prepare<[string], StarredPromptRecord>(
    `SELECT id, title, prompt_json, created_at, last_used_at
       FROM starred_prompts
      WHERE person_id = ?
      ORDER BY COALESCE(last_used_at, created_at) DESC, created_at DESC`,
  );
  const findByTextStatement = db.prepare<[string, string], StarredPromptRecord>(
    `SELECT id, title, prompt_json, created_at, last_used_at
       FROM starred_prompts WHERE person_id = ? AND text = ?`,
  );
  const insertStatement = db.prepare(
    `INSERT INTO starred_prompts (id, person_id, title, prompt_json, text, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  );
  const setTitleStatement = db.prepare(
    `UPDATE starred_prompts SET title = ? WHERE id = ? AND person_id = ?`,
  );
  const deleteStatement = db.prepare(
    `DELETE FROM starred_prompts WHERE id = ? AND person_id = ?`,
  );
  const markUsedStatement = db.prepare(
    `UPDATE starred_prompts SET last_used_at = ? WHERE id = ? AND person_id = ?`,
  );

  return {
    list: () => listStatement.all(personId).map(fromRecord),
    star({ text, mentions }, title, now) {
      if (text.trim().length === 0) return null;
      const existing = findByTextStatement.get(personId, text);
      if (existing !== undefined) return fromRecord(existing);
      const id = `prompt_${randomUUID()}`;
      insertStatement.run(
        id,
        personId,
        title,
        JSON.stringify({ text, mentions }),
        text,
        now,
      );
      return {
        id,
        title,
        prompt: { text, mentions },
        createdAt: now,
        lastUsedAt: null,
      };
    },
    setTitle: (id, title) => setTitleStatement.run(title, id, personId).changes > 0,
    unstar: (id) => deleteStatement.run(id, personId).changes > 0,
    markUsed(id, now) {
      markUsedStatement.run(now, id, personId);
    },
  };
}
