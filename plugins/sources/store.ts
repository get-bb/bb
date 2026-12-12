import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  sameSourceRef,
  sourceKindSchema,
  sourceTypeSchema,
  type SourceKind,
  type SourceRef,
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
    " folder INTEGER NOT NULL DEFAULT 0," +
    " title TEXT," +
    " kinds TEXT NOT NULL," +
    " mentions INTEGER NOT NULL," +
    " pinned INTEGER NOT NULL DEFAULT 0," +
    " pin_order INTEGER," +
    " hidden INTEGER NOT NULL DEFAULT 0," +
    " first_seen_at INTEGER NOT NULL," +
    " last_seen_at INTEGER NOT NULL," +
    " chosen_at INTEGER" +
    ");" +
    " CREATE UNIQUE INDEX sources_links ON sources (thread_id, target)" +
    " WHERE type = 'link';" +
    " CREATE UNIQUE INDEX sources_files ON sources (thread_id, host_id, target)" +
    " WHERE type = 'file';" +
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
  folder: number;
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
      folder: boolean;
      exists: boolean | null;
    });

export interface FileSighting {
  binding: FileBinding;
  folder: boolean;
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
    folder: record.folder === 1,
    exists: record.file_exists === null ? null : record.file_exists === 1,
  };
}

export function seenRefKey(ref: SeenRef): SourceRef {
  return ref.file === null
    ? { target: ref.target, hostId: null }
    : { target: ref.target, hostId: ref.file.binding.hostId };
}

function existsValue(exists: boolean | null): number | null {
  return exists === null ? null : exists ? 1 : 0;
}

export type MovePinnedResult =
  | { kind: "moved" }
  | { kind: "not_pinned"; source: SourceRef };

export interface SourcesStore {
  cursor(threadId: string): number | null;
  trackingSince(now: number): number;
  record(threadId: string, refs: readonly SeenRef[], seq: number): boolean;
  list(threadId: string): StoredSource[];
  get(threadId: string, source: SourceRef): StoredSource | null;
  add(threadId: string, ref: SeenRef, pinned: boolean): StoredSource;
  save(threadId: string, ref: SeenRef): StoredSource | null;
  remove(threadId: string, source: SourceRef): boolean;
  setPinned(
    threadId: string,
    source: SourceRef,
    pinned: boolean,
  ): StoredSource | null;
  movePinned(
    threadId: string,
    source: SourceRef,
    before: SourceRef | null,
  ): MovePinnedResult;
  deleteThread(threadId: string): void;
}

const MATCH = " WHERE thread_id = ? AND target = ? AND host_id IS ?";

const PINNED_ORDER =
  "pinned DESC, CASE WHEN pinned = 1 THEN pin_order END ASC NULLS LAST";

const COLUMNS =
  "target, type, host_id, environment_id, environment_path, file_exists," +
  " folder, title, kinds, mentions, pinned, hidden, first_seen_at, last_seen_at, chosen_at";

export function createSourcesStore(db: PluginDatabase): SourcesStore {
  const selectCursor = db.prepare<[string], { seq: number }>(
    "SELECT seq FROM source_cursors WHERE thread_id = ?",
  );
  const upsertCursor = db.prepare<[string, number]>(
    "INSERT INTO source_cursors (thread_id, seq) VALUES (?, ?)" +
      " ON CONFLICT (thread_id) DO UPDATE SET seq = excluded.seq",
  );
  const selectRow = db.prepare<[string, string, string | null], SourceRecord>(
    "SELECT " + COLUMNS + " FROM sources" + MATCH,
  );
  const selectVisible = db.prepare<[string], SourceRecord>(
    "SELECT " +
      COLUMNS +
      " FROM sources WHERE thread_id = ? AND hidden = 0" +
      " ORDER BY " +
      PINNED_ORDER +
      ", COALESCE(chosen_at, first_seen_at) DESC, rowid ASC",
  );
  const selectPinned = db.prepare<
    [string],
    { target: string; host_id: string | null }
  >(
    "SELECT target, host_id FROM sources" +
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
      number,
      string | null,
      string,
      number,
      number,
    ]
  >(
    "INSERT INTO sources" +
      " (thread_id, target, type, host_id, environment_id, environment_path," +
      " file_exists, folder, title, kinds, mentions, first_seen_at, last_seen_at)" +
      " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
  );
  type Match = [string, string, string | null];
  const updateSeen = db.prepare<
    [string | null, string, number, number, number, number, ...Match]
  >(
    "UPDATE sources SET title = ?, kinds = ?, mentions = ?," +
      " first_seen_at = ?, last_seen_at = ?, folder = MAX(folder, ?)" +
      MATCH,
  );
  const updateExists = db.prepare<[number | null, ...Match]>(
    "UPDATE sources SET file_exists = ?" + MATCH,
  );
  const updateChosen = db.prepare<[number, string | null, ...Match]>(
    "UPDATE sources SET hidden = 0, chosen_at = ?, title = COALESCE(?, title)" +
      MATCH,
  );
  const updateHidden = db.prepare<[number, ...Match]>(
    "UPDATE sources SET hidden = ?" + MATCH,
  );
  const updatePinned = db.prepare<[number, number | null, ...Match]>(
    "UPDATE sources SET pinned = ?, pin_order = ?" + MATCH + " AND hidden = 0",
  );
  const updatePinOrder = db.prepare<[number, ...Match]>(
    "UPDATE sources SET pin_order = ?" + MATCH,
  );

  function match(threadId: string, source: SourceRef): Match {
    return [threadId, source.target, source.hostId];
  }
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
    const key = match(threadId, seenRefKey(ref));
    const existing = selectRow.get(...key);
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
        file?.folder === true ? 1 : 0,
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
      file?.folder === true ? 1 : 0,
      ...key,
    );
    if (file !== null && file.checked) {
      updateExists.run(existsValue(file.exists), ...key);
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

  function pinFirst(threadId: string, source: SourceRef): void {
    const first = selectFirstPinOrder.get(threadId)?.first ?? null;
    updatePinned.run(
      1,
      first === null ? 0 : first - 1,
      ...match(threadId, source),
    );
  }

  const addTransaction = db.transaction(
    (threadId: string, ref: SeenRef, pinned: boolean) => {
      const key = seenRefKey(ref);
      see(threadId, ref);
      updateChosen.run(ref.seenAt, ref.title, ...match(threadId, key));
      const row = selectRow.get(...match(threadId, key));
      if (pinned && row !== undefined && row.pinned === 0) {
        pinFirst(threadId, key);
      }
    },
  );

  const saveTransaction = db.transaction(
    (threadId: string, ref: SeenRef): boolean => {
      const key = match(threadId, seenRefKey(ref));
      const existing = selectRow.get(...key);
      if (existing !== undefined && existing.hidden === 1) return false;
      see(threadId, ref);
      updateChosen.run(ref.seenAt, ref.title, ...key);
      return true;
    },
  );

  const setPinnedTransaction = db.transaction(
    (threadId: string, source: SourceRef, pinned: boolean) => {
      const existing = selectRow.get(...match(threadId, source));
      if (existing === undefined || existing.hidden === 1) return;
      if (pinned === (existing.pinned === 1)) return;
      if (pinned) pinFirst(threadId, source);
      else updatePinned.run(0, null, ...match(threadId, source));
    },
  );

  const movePinnedTransaction = db.transaction(
    (
      threadId: string,
      source: SourceRef,
      before: SourceRef | null,
    ): MovePinnedResult => {
      const order: SourceRef[] = selectPinned
        .all(threadId)
        .map((row) => ({ target: row.target, hostId: row.host_id }));
      const has = (ref: SourceRef) =>
        order.some((item) => sameSourceRef(item, ref));
      if (!has(source)) return { kind: "not_pinned", source };
      if (before !== null && sameSourceRef(before, source)) {
        return { kind: "moved" };
      }
      if (before !== null && !has(before)) {
        return { kind: "not_pinned", source: before };
      }
      const rest = order.filter((item) => !sameSourceRef(item, source));
      const index =
        before === null
          ? rest.length
          : rest.findIndex((item) => sameSourceRef(item, before));
      rest.splice(index, 0, source);
      rest.forEach((item, position) => {
        updatePinOrder.run(position, ...match(threadId, item));
      });
      return { kind: "moved" };
    },
  );

  function get(threadId: string, source: SourceRef): StoredSource | null {
    const record = selectRow.get(...match(threadId, source));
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
      const source = get(threadId, seenRefKey(ref));
      if (source === null) throw new Error("added source is missing");
      return source;
    },
    save(threadId, ref) {
      return saveTransaction(threadId, ref)
        ? get(threadId, seenRefKey(ref))
        : null;
    },
    remove(threadId, source) {
      return updateHidden.run(1, ...match(threadId, source)).changes > 0;
    },
    setPinned(threadId, source, pinned) {
      setPinnedTransaction(threadId, source, pinned);
      return get(threadId, source);
    },
    movePinned(threadId, source, before) {
      return movePinnedTransaction(threadId, source, before);
    },
    deleteThread(threadId) {
      deleteRows.run(threadId);
      deleteCursor.run(threadId);
    },
  };
}
