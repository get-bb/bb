import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  sourceKindSchema,
  sourceTypeSchema,
  type SourceKind,
  type SourceType,
} from "./contract.js";
import type { FileBinding } from "./file-binding.js";

type PluginDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

export const SOURCES_MIGRATIONS = [
  "CREATE TABLE sources (" +
    " thread_id TEXT NOT NULL," +
    " target TEXT NOT NULL," +
    " type TEXT NOT NULL," +
    " host_id TEXT," +
    " environment_id TEXT," +
    " environment_path TEXT," +
    " file_exists INTEGER," +
    " title TEXT," +
    " kinds TEXT NOT NULL," +
    " mentions INTEGER NOT NULL," +
    " pinned INTEGER NOT NULL DEFAULT 0," +
    " pin_order INTEGER," +
    " hidden INTEGER NOT NULL DEFAULT 0," +
    " first_seen_at INTEGER NOT NULL," +
    " last_seen_at INTEGER NOT NULL," +
    " chosen_at INTEGER," +
    " PRIMARY KEY (thread_id, target)" +
    ");" +
    " CREATE TABLE source_cursors (" +
    " thread_id TEXT PRIMARY KEY," +
    " seq INTEGER NOT NULL" +
    ");" +
    " CREATE TABLE source_meta (" +
    " key TEXT PRIMARY KEY," +
    " value INTEGER NOT NULL" +
    ")",
];

const KIND_ORDER: readonly SourceKind[] = sourceKindSchema.options;

const storedKindsSchema = z.array(sourceKindSchema).min(1);

interface SourceRecord {
  target: string;
  type: string;
  host_id: string | null;
  environment_id: string | null;
  environment_path: string | null;
  file_exists: number | null;
  title: string | null;
  kinds: string;
  mentions: number;
  pinned: number;
  hidden: number;
  first_seen_at: number;
  last_seen_at: number;
  chosen_at: number | null;
}

interface StoredSourceFields {
  target: string;
  title: string | null;
  kinds: SourceKind[];
  mentions: number;
  pinned: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  chosenAt: number | null;
}

export type StoredSource =
  | (StoredSourceFields & { type: "link" })
  | (StoredSourceFields & {
      type: "file";
      file: FileBinding;
      exists: boolean | null;
    });

export interface FileSighting {
  binding: FileBinding;
  exists: boolean | null;
  checked: boolean;
}

export interface SeenRef {
  type: SourceType;
  target: string;
  title: string | null;
  kind: SourceKind;
  seenAt: number;
  file: FileSighting | null;
}

function sortKinds(kinds: Iterable<SourceKind>): SourceKind[] {
  const set = new Set(kinds);
  return KIND_ORDER.filter((kind) => set.has(kind));
}

function toStored(record: SourceRecord): StoredSource {
  const fields: StoredSourceFields = {
    target: record.target,
    title: record.title,
    kinds: storedKindsSchema.parse(JSON.parse(record.kinds)),
    mentions: record.mentions,
    pinned: record.pinned === 1,
    firstSeenAt: record.first_seen_at,
    lastSeenAt: record.last_seen_at,
    chosenAt: record.chosen_at,
  };
  const type = sourceTypeSchema.parse(record.type);
  if (type === "link") return { ...fields, type };
  if (record.host_id === null) {
    throw new Error("file source has no machine: " + record.target);
  }
  return {
    ...fields,
    type,
    file: {
      hostId: record.host_id,
      path: record.target,
      workspace:
        record.environment_id === null || record.environment_path === null
          ? null
          : {
              environmentId: record.environment_id,
              path: record.environment_path,
            },
    },
    exists: record.file_exists === null ? null : record.file_exists === 1,
  };
}

function existsValue(exists: boolean | null): number | null {
  return exists === null ? null : exists ? 1 : 0;
}

export type MovePinnedResult =
  | { kind: "moved" }
  | { kind: "not_pinned"; target: string };

export interface SourcesStore {
  cursor(threadId: string): number | null;
  trackingSince(now: number): number;
  record(threadId: string, refs: readonly SeenRef[], seq: number): boolean;
  list(threadId: string): StoredSource[];
  get(threadId: string, target: string): StoredSource | null;
  add(threadId: string, ref: SeenRef, pinned: boolean): StoredSource;
  save(threadId: string, ref: SeenRef): StoredSource | null;
  remove(threadId: string, target: string): boolean;
  setPinned(
    threadId: string,
    target: string,
    pinned: boolean,
  ): StoredSource | null;
  movePinned(
    threadId: string,
    target: string,
    before: string | null,
  ): MovePinnedResult;
  deleteThread(threadId: string): void;
}

const PINNED_ORDER =
  "pinned DESC, CASE WHEN pinned = 1 THEN pin_order END ASC NULLS LAST";

const COLUMNS =
  "target, type, host_id, environment_id, environment_path, file_exists," +
  " title, kinds, mentions, pinned, hidden, first_seen_at, last_seen_at, chosen_at";

export function createSourcesStore(db: PluginDatabase): SourcesStore {
  const selectCursor = db.prepare<[string], { seq: number }>(
    "SELECT seq FROM source_cursors WHERE thread_id = ?",
  );
  const upsertCursor = db.prepare<[string, number]>(
    "INSERT INTO source_cursors (thread_id, seq) VALUES (?, ?)" +
      " ON CONFLICT (thread_id) DO UPDATE SET seq = excluded.seq",
  );
  const selectRow = db.prepare<[string, string], SourceRecord>(
    "SELECT " + COLUMNS + " FROM sources WHERE thread_id = ? AND target = ?",
  );
  const selectVisible = db.prepare<[string], SourceRecord>(
    "SELECT " +
      COLUMNS +
      " FROM sources WHERE thread_id = ? AND hidden = 0" +
      " ORDER BY " +
      PINNED_ORDER +
      ", COALESCE(chosen_at, first_seen_at) DESC, rowid ASC",
  );
  const selectPinnedTargets = db.prepare<[string], { target: string }>(
    "SELECT target FROM sources" +
      " WHERE thread_id = ? AND hidden = 0 AND pinned = 1" +
      " ORDER BY " +
      PINNED_ORDER +
      ", first_seen_at DESC, rowid ASC",
  );
  const selectFirstPinOrder = db.prepare<[string], { first: number | null }>(
    "SELECT MIN(pin_order) AS first FROM sources" +
      " WHERE thread_id = ? AND hidden = 0 AND pinned = 1",
  );
  const insertRow = db.prepare<
    [
      string,
      string,
      string,
      string | null,
      string | null,
      string | null,
      number | null,
      string | null,
      string,
      number,
      number,
    ]
  >(
    "INSERT INTO sources" +
      " (thread_id, target, type, host_id, environment_id, environment_path," +
      " file_exists, title, kinds, mentions, first_seen_at, last_seen_at)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
  );
  const updateSeen = db.prepare<
    [string | null, string, number, number, number, string, string]
  >(
    "UPDATE sources SET title = ?, kinds = ?, mentions = ?," +
      " first_seen_at = ?, last_seen_at = ?" +
      " WHERE thread_id = ? AND target = ?",
  );
  const updateFile = db.prepare<
    [string, string | null, string | null, number | null, string, string]
  >(
    "UPDATE sources SET host_id = ?, environment_id = ?, environment_path = ?," +
      " file_exists = ? WHERE thread_id = ? AND target = ?",
  );
  const updateChosen = db.prepare<[number, string | null, string, string]>(
    "UPDATE sources SET hidden = 0, chosen_at = ?, title = COALESCE(?, title)" +
      " WHERE thread_id = ? AND target = ?",
  );
  const updateHidden = db.prepare<[number, string, string]>(
    "UPDATE sources SET hidden = ? WHERE thread_id = ? AND target = ?",
  );
  const updatePinned = db.prepare<[number, number | null, string, string]>(
    "UPDATE sources SET pinned = ?, pin_order = ?" +
      " WHERE thread_id = ? AND target = ? AND hidden = 0",
  );
  const updatePinOrder = db.prepare<[number, string, string]>(
    "UPDATE sources SET pin_order = ? WHERE thread_id = ? AND target = ?",
  );
  const deleteRows = db.prepare<[string]>(
    "DELETE FROM sources WHERE thread_id = ?",
  );
  const deleteCursor = db.prepare<[string]>(
    "DELETE FROM source_cursors WHERE thread_id = ?",
  );
  const insertMeta = db.prepare<[string, number]>(
    "INSERT OR IGNORE INTO source_meta (key, value) VALUES (?, ?)",
  );
  const selectMeta = db.prepare<[string], { value: number }>(
    "SELECT value FROM source_meta WHERE key = ?",
  );

  function see(threadId: string, ref: SeenRef): boolean {
    const existing = selectRow.get(threadId, ref.target);
    const file = ref.file;
    if (existing === undefined) {
      insertRow.run(
        threadId,
        ref.target,
        ref.type,
        file?.binding.hostId ?? null,
        file?.binding.workspace?.environmentId ?? null,
        file?.binding.workspace?.path ?? null,
        file === null ? null : existsValue(file.exists),
        ref.title,
        JSON.stringify([ref.kind]),
        ref.seenAt,
        ref.seenAt,
      );
      return true;
    }
    const kinds = sortKinds([
      ...storedKindsSchema.parse(JSON.parse(existing.kinds)),
      ref.kind,
    ]);
    updateSeen.run(
      existing.title ?? ref.title,
      JSON.stringify(kinds),
      existing.mentions + 1,
      Math.min(existing.first_seen_at, ref.seenAt),
      Math.max(existing.last_seen_at, ref.seenAt),
      threadId,
      ref.target,
    );
    if (file !== null && file.checked) {
      updateFile.run(
        file.binding.hostId,
        file.binding.workspace?.environmentId ?? null,
        file.binding.workspace?.path ?? null,
        existsValue(file.exists),
        threadId,
        ref.target,
      );
    }
    return existing.hidden === 0;
  }

  const recordTransaction = db.transaction(
    (threadId: string, refs: readonly SeenRef[], seq: number): boolean => {
      let changed = false;
      for (const ref of refs) {
        if (see(threadId, ref)) changed = true;
      }
      upsertCursor.run(threadId, seq);
      return changed;
    },
  );

  function pinFirst(threadId: string, target: string): void {
    const first = selectFirstPinOrder.get(threadId)?.first ?? null;
    updatePinned.run(1, first === null ? 0 : first - 1, threadId, target);
  }

  const addTransaction = db.transaction(
    (threadId: string, ref: SeenRef, pinned: boolean) => {
      see(threadId, ref);
      updateChosen.run(ref.seenAt, ref.title, threadId, ref.target);
      const row = selectRow.get(threadId, ref.target);
      if (pinned && row !== undefined && row.pinned === 0) {
        pinFirst(threadId, ref.target);
      }
    },
  );

  const saveTransaction = db.transaction(
    (threadId: string, ref: SeenRef): boolean => {
      const existing = selectRow.get(threadId, ref.target);
      if (existing !== undefined && existing.hidden === 1) return false;
      see(threadId, ref);
      updateChosen.run(ref.seenAt, ref.title, threadId, ref.target);
      return true;
    },
  );

  const setPinnedTransaction = db.transaction(
    (threadId: string, target: string, pinned: boolean) => {
      const existing = selectRow.get(threadId, target);
      if (existing === undefined || existing.hidden === 1) return;
      if (pinned === (existing.pinned === 1)) return;
      if (pinned) pinFirst(threadId, target);
      else updatePinned.run(0, null, threadId, target);
    },
  );

  const movePinnedTransaction = db.transaction(
    (
      threadId: string,
      target: string,
      before: string | null,
    ): MovePinnedResult => {
      const order = selectPinnedTargets.all(threadId).map((row) => row.target);
      if (!order.includes(target)) return { kind: "not_pinned", target };
      if (before === target) return { kind: "moved" };
      if (before !== null && !order.includes(before)) {
        return { kind: "not_pinned", target: before };
      }
      const rest = order.filter((item) => item !== target);
      const index = before === null ? rest.length : rest.indexOf(before);
      rest.splice(index, 0, target);
      rest.forEach((item, position) => {
        updatePinOrder.run(position, threadId, item);
      });
      return { kind: "moved" };
    },
  );

  function get(threadId: string, target: string): StoredSource | null {
    const record = selectRow.get(threadId, target);
    return record === undefined || record.hidden === 1
      ? null
      : toStored(record);
  }

  return {
    cursor(threadId) {
      return selectCursor.get(threadId)?.seq ?? null;
    },
    trackingSince(now) {
      insertMeta.run("tracking_since", now);
      return selectMeta.get("tracking_since")?.value ?? now;
    },
    record(threadId, refs, seq) {
      return recordTransaction(threadId, refs, seq);
    },
    list(threadId) {
      return selectVisible.all(threadId).map(toStored);
    },
    get,
    add(threadId, ref, pinned) {
      addTransaction(threadId, ref, pinned);
      const source = get(threadId, ref.target);
      if (source === null) throw new Error("added source is missing");
      return source;
    },
    save(threadId, ref) {
      return saveTransaction(threadId, ref) ? get(threadId, ref.target) : null;
    },
    remove(threadId, target) {
      return updateHidden.run(1, threadId, target).changes > 0;
    },
    setPinned(threadId, target, pinned) {
      setPinnedTransaction(threadId, target, pinned);
      return get(threadId, target);
    },
    movePinned(threadId, target, before) {
      return movePinnedTransaction(threadId, target, before);
    },
    deleteThread(threadId) {
      deleteRows.run(threadId);
      deleteCursor.run(threadId);
    },
  };
}
