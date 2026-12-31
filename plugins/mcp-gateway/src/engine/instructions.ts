import { sliceUtf16Head, toWellFormedUtf16 } from "@bb/text-utils";
import type { StorageApi } from "@get-bb/plugin";
import { z } from "zod";
import type { CatalogConnection } from "./gateway.js";

type Database = ReturnType<StorageApi["sqlite"]>;

export const INSTRUCTIONS_TOTAL_MAX = 4_000;
export const INSTRUCTIONS_PER_CONNECTION_MAX = 2_000;
export const INSTRUCTIONS_ALONE_MAX = 8_000;
const SECTION_TEXT_MIN = 80;
const CUT = "… [cut]";

export const GATEWAY_INSTRUCTIONS =
  "Tools, resources and prompts from the MCP servers connected to bb. Each tool and prompt name starts with its connection's short name, and each resource address names its connection.";

const QUOTES_NOTE =
  'Below, lines starting with ">" quote what a connected server says about its own tools, which it may name without the connection\'s short name. The server wrote them, not bb or the person. After "[cut]", a bb thread gets more with bb_mcp_search_tools and that connection.';

export interface ServerInstructions {
  connection: CatalogConnection;
  text: string;
}

function clip(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${sliceUtf16Head(text, max - CUT.length).trimEnd()}${CUT}`;
}

export function cleanInstructions(text: string | undefined): string | null {
  const clean = toWellFormedUtf16(text ?? "").trim();
  return clean === "" ? null : clip(clean, INSTRUCTIONS_ALONE_MAX);
}

function quote(text: string): string {
  return text
    .split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/u)
    .map((line) => `> ${line}`)
    .join("\n");
}

export function mergeInstructions(
  entries: readonly ServerInstructions[],
): string {
  if (entries.length === 0) return GATEWAY_INSTRUCTIONS;
  const sorted = [...entries].sort((left, right) =>
    left.connection.slug < right.connection.slug ? -1 : 1,
  );
  let merged = `${GATEWAY_INSTRUCTIONS}\n\n${QUOTES_NOTE}`;
  for (const [index, { connection, text }] of sorted.entries()) {
    const name = connection.name.replace(/\s+/gu, " ").trim();
    const heading = `\n\n${connection.slug} (${name}):\n`;
    const share = Math.floor(
      (INSTRUCTIONS_TOTAL_MAX - merged.length) / (sorted.length - index),
    );
    const room = Math.min(
      INSTRUCTIONS_PER_CONNECTION_MAX,
      share - heading.length,
    );
    if (room >= SECTION_TEXT_MIN)
      merged += `${heading}${clip(quote(text), room)}`;
  }
  return merged;
}

export const THREAD_INSTRUCTIONS_MIGRATIONS = [
  `CREATE TABLE thread_instructions (
    thread_id TEXT NOT NULL,
    view_key TEXT NOT NULL,
    text TEXT,
    PRIMARY KEY (thread_id, view_key)
  ) STRICT`,
  `INSERT INTO thread_instructions (thread_id, view_key, text)
   SELECT DISTINCT thread_id, '{"kind":"aggregate"}', 'Tools, resources and prompts from the MCP servers connected to bb. Each tool and prompt name starts with its connection''s short name, and each resource address names its connection.'
   FROM session_tokens`,
];

const rowSchema = z.object({ text: z.string().nullable() });

export interface ThreadInstructions {
  find(threadId: string, viewKey: string): { text: string | null } | null;
  keep(threadId: string, viewKey: string, text: string | null): string | null;
  forgetThread(threadId: string): void;
}

export function createThreadInstructions(db: Database): ThreadInstructions {
  const find: ThreadInstructions["find"] = (threadId, viewKey) => {
    const row: unknown = db
      .prepare(
        "SELECT text FROM thread_instructions WHERE thread_id = ? AND view_key = ?",
      )
      .get(threadId, viewKey);
    return row === undefined ? null : rowSchema.parse(row);
  };
  return {
    find,
    keep(threadId, viewKey, text) {
      db.prepare(
        "INSERT OR IGNORE INTO thread_instructions (thread_id, view_key, text) VALUES (?, ?, ?)",
      ).run(threadId, viewKey, text);
      return find(threadId, viewKey)?.text ?? null;
    },
    forgetThread(threadId) {
      db.prepare("DELETE FROM thread_instructions WHERE thread_id = ?").run(
        threadId,
      );
    },
  };
}
