import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doc } from "@bb-box/agents-plugin";
import type {
  SqliteDatabase,
  SqliteExecutor,
  SqliteValue,
} from "@bb-box/agents-runtime";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  Harness,
  type DocumentId,
  type StorageWrite,
  type ConversationId,
  type Seq,
  type TaskId,
} from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it } from "vitest";
import { checkpointStoredDocuments } from "../src/document-checkpoints.ts";
import { DocStore } from "../src/docs.ts";

/** A database that says how many rows, and how many characters of content, each replay page read. */
async function observedDatabase(path: string) {
  const raw = await openNodeSqliteDatabase(path);
  const pages: { rows: number; chars: number }[] = [];
  const observe = (db: SqliteExecutor): SqliteExecutor => ({
    exec: db.exec.bind(db),
    run: db.run.bind(db),
    runCounted: db.runCounted.bind(db),
    get: db.get.bind(db),
    all: async <T extends object>(
      query: string,
      ...params: SqliteValue[]
    ): Promise<T[]> => {
      const rows = await db.all<T>(query, ...params);
      if (query.includes("SELECT seq, kind, version, content"))
        pages.push({
          rows: rows.length,
          chars: rows.reduce(
            (sum, row) =>
              sum + String((row as { content: string }).content).length,
            0,
          ),
        });
      return rows;
    },
  });
  const sql: SqliteDatabase = {
    ...observe(raw),
    close: () => raw.close(),
    transaction: (run) => raw.transaction((tx) => run(observe(tx))),
  };
  return { sql, pages };
}

const MiB = 1024 * 1024;

it("recovers a large old outbox without losing pending deliveries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-checkpoints-"));
  const { sql, pages } = await observedDatabase(join(dir, "state.sqlite"));
  const storage = await SqliteStorage.open(sql);
  try {
    const id = await storage.mintId<DocumentId>();
    const payload = "x".repeat(32_768);
    const batches: StorageWrite[][] = [
      [
        {
          type: "document.create",
          record: { id, kind: "test.outbox", scope: { kind: "session" } },
          content: { kind: "base", version: 3, value: { items: [] } },
        },
      ],
    ];
    for (let n = 0; n < 1200; n++)
      batches.push([
        {
          type: "document.change",
          id,
          content: {
            kind: "delta",
            version: 3,
            ops: [["r", { items: [{ n, payload }] }]],
          },
        },
      ]);
    batches.push([
      {
        type: "document.change",
        id,
        content: {
          kind: "delta",
          version: 3,
          ops: [["r", { items: [{ n: 1200, payload: "pending" }] }]],
        },
      },
    ]);
    expect((await storage.commit(batches, () => {}, context)).stored).toBe(
      batches.length,
    );
    await checkpointStoredDocuments(sql, storage);
    expect(pages.length).toBeGreaterThan(0);
    expect(await storage.document(id, "current", context)).toMatchObject({
      version: 3,
      value: { items: [{ n: 1200, payload: "pending" }] },
      deltasSinceBase: 0,
    });
    const count = () =>
      sql.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM document_revisions WHERE document_id = ?",
        id,
      );
    expect((await count())?.n).toBe(1);
    await checkpointStoredDocuments(sql, storage);
    expect((await count())?.n).toBe(1);
  } finally {
    await storage.close(context);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it("keeps future plugin and revision-tracker replay bounded across repeated updates", async () => {
  const sql = await openNodeSqliteDatabase(":memory:");
  const storage = await SqliteStorage.open(sql);
  const harness = await Harness.open(
    storage,
    {
      models: createModels(),
      registry: createRegistry(),
      settings: { documentRetentionMs: 0 },
    },
    context,
  );
  try {
    const docs = new DocStore(async () => harness);
    const counter = docs.handle(doc("counter", () => ({ n: 0 })));
    for (let n = 0; n < 150; n++)
      await counter.update((state) => {
        state.n++;
      });
    expect(await counter.get()).toEqual({ n: 150 });
    const records = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current" },
      100,
      undefined,
      context,
    );
    for (const record of records.items.filter((r) =>
      ["counter", "agents.revisions"].includes(r.kind),
    )) {
      const stored = await storage.document(record.id, "current", context);
      expect(stored!.deltasSinceBase).toBeLessThan(64);
    }
    expect((await docs.read("counter")).rev).toBe(150);
  } finally {
    await harness.close(context);
  }
});

it("keeps historical conversation reads correct across replay pages and skips their recovery", async () => {
  const sql = await openNodeSqliteDatabase(":memory:");
  const storage = await SqliteStorage.open(sql);
  try {
    const conversationId = await storage.mintId<ConversationId>();
    const id = await storage.mintId<DocumentId>();
    const batches: StorageWrite[][] = [
      [{ type: "conversation", value: { id: conversationId } }],
      [
        {
          type: "document.create",
          record: {
            id,
            kind: "history",
            scope: { kind: "conversation", conversationId },
            history: "rewindable",
            fork: "asOf",
          },
          content: { kind: "base", version: 1, value: { n: -1 } },
        },
      ],
    ];
    for (let n = 0; n < 400; n++)
      batches.push([
        {
          type: "document.change",
          id,
          content: { kind: "delta", version: 1, ops: [["r", { n }]] },
        },
      ]);
    let cutoff: Seq | undefined;
    expect(
      (
        await storage.commit(
          batches,
          (index, seq) => {
            if (index === 129) cutoff = seq;
          },
          context,
        )
      ).stored,
    ).toBe(batches.length);
    await checkpointStoredDocuments(sql, storage);
    expect(await storage.document(id, cutoff!, context)).toMatchObject({
      value: { n: 127 },
      deltasSinceBase: 128,
    });
    expect(await storage.document(id, "current", context)).toMatchObject({
      value: { n: 399 },
      deltasSinceBase: 400,
    });
  } finally {
    await storage.close(context);
  }
});

/** The stored changes after a document's newest base, and its current value, in characters. */
async function replaySize(sql: SqliteDatabase, id: DocumentId) {
  const tail = await sql.get<{ deltas: number; chars: number | null }>(
    `SELECT COUNT(*) AS deltas, SUM(length(content)) AS chars FROM document_revisions
     WHERE document_id = ? AND seq > (SELECT MAX(seq) FROM document_revisions
       WHERE document_id = ? AND kind = 'base')`,
    id,
    id,
  );
  const rows = await sql.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM document_revisions WHERE document_id = ?",
    id,
  );
  return {
    deltas: tail?.deltas ?? 0,
    chars: tail?.chars ?? 0,
    rows: rows?.n ?? 0,
  };
}

it("checkpoints a document with a few large old deltas, by their size and not their count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-checkpoints-"));
  const { sql } = await observedDatabase(join(dir, "state.sqlite"));
  const storage = await SqliteStorage.open(sql);
  try {
    const id = await storage.mintId<DocumentId>();
    const big = "y".repeat(MiB / 2);
    const batches: StorageWrite[][] = [
      [
        {
          type: "document.create",
          record: { id, kind: "test.outbox", scope: { kind: "session" } },
          content: { kind: "base", version: 1, value: { items: [] } },
        },
      ],
    ];
    // Fewer changes than a checkpoint interval, but 3 MiB of them, read again on every read.
    for (let n = 0; n < 6; n++)
      batches.push([
        {
          type: "document.change",
          id,
          content: {
            kind: "delta",
            version: 1,
            ops: [["r", { items: [{ n, big }] }]],
          },
        },
      ]);
    batches.push([
      {
        type: "document.change",
        id,
        content: {
          kind: "delta",
          version: 1,
          ops: [["r", { items: [{ n: 6, big: "kept" }] }]],
        },
      },
    ]);
    expect((await storage.commit(batches, () => {}, context)).stored).toBe(
      batches.length,
    );
    await checkpointStoredDocuments(sql, storage);
    expect(await storage.document(id, "current", context)).toMatchObject({
      version: 1,
      value: { items: [{ n: 6, big: "kept" }] },
      deltasSinceBase: 0,
    });
    expect(await replaySize(sql, id)).toEqual({ deltas: 0, chars: 0, rows: 1 });
  } finally {
    await storage.close(context);
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

it("checkpoints a document whose changes rewrite most of it, by size and not only count", async () => {
  const { sql } = await observedDatabase(":memory:");
  const storage = await SqliteStorage.open(sql);
  const harness = await Harness.open(
    storage,
    {
      models: createModels(),
      registry: createRegistry(),
      settings: { documentRetentionMs: 0 },
    },
    context,
  );
  try {
    const docs = new DocStore(async () => harness);
    type Item = { n: number; payload: string };
    // As an outbox does once full: push one, then keep the newest 100 by
    // assigning a new list, so that each change stores the whole list again.
    const outbox = docs.handle(
      doc<{ items: Item[] }>("outbox", () => ({ items: [] })),
    );
    const payload = "z".repeat(2048);
    for (let n = 0; n < 300; n++)
      await outbox.update((state) => {
        state.items.push({ n, payload });
        if (state.items.length > 100) state.items = state.items.slice(-100);
      });
    const value = await outbox.get();
    expect(value.items.map((item) => item.n)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 200),
    );
    const records = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: "outbox" },
      10,
      undefined,
      context,
    );
    const id = records.items[0]!.id;
    const valueChars = JSON.stringify(value).length;
    const replay = await replaySize(sql, id);
    // Replay reads at most a few copies of the document, not 63 of them.
    expect(replay.chars).toBeLessThanOrEqual(4 * valueChars + 64 * 1024);
    // Superseded revisions are let go of as bases are written.
    expect(replay.rows).toBeLessThan(64);

    // Small changes to a large document stay deltas until the interval.
    const big = docs.handle(
      doc<{ items: Item[]; n: number }>("big", () => ({ items: [], n: 0 })),
    );
    await big.update((state) => {
      for (let n = 0; n < 100; n++) state.items.push({ n, payload });
    });
    for (let n = 0; n < 20; n++)
      await big.update((state) => {
        state.n++;
      });
    const bigId = (
      await storage.scanDocuments(
        { scope: { kind: "session" }, at: "current", kind: "big" },
        10,
        undefined,
        context,
      )
    ).items[0]!.id;
    expect((await replaySize(sql, bigId)).deltas).toBe(20);
    expect((await big.get()).n).toBe(20);
  } finally {
    await harness.close(context);
  }
});

it("recovers task and latest conversation documents, preserving their values", async () => {
  const { sql } = await observedDatabase(":memory:");
  const storage = await SqliteStorage.open(sql);
  try {
    const conversationId = await storage.mintId<ConversationId>();
    const latest = await storage.mintId<DocumentId>();
    const task = await storage.mintId<DocumentId>();
    const taskId = await storage.mintId<TaskId>();
    const batches: StorageWrite[][] = [
      [{ type: "conversation", value: { id: conversationId } }],
      [
        {
          type: "document.create",
          record: {
            id: task,
            kind: "journal-like",
            scope: { kind: "task", taskId },
          },
          content: { kind: "base", version: 1, value: { entries: [] } },
        },
      ],
      [
        {
          type: "document.create",
          record: {
            id: latest,
            kind: "inbox-like",
            scope: { kind: "conversation", conversationId },
            history: "latest",
            fork: "initial",
          },
          content: { kind: "base", version: 1, value: { items: [] } },
        },
      ],
    ];
    for (let n = 0; n < 300; n++)
      batches.push([
        {
          type: "document.change",
          id: latest,
          content: {
            kind: "delta",
            version: 1,
            ops: [["r", { items: [{ n }] }]],
          },
        },
        {
          type: "document.change",
          id: task,
          content: {
            kind: "delta",
            version: 1,
            ops: [["p", ["entries"], n, 0, [n]]],
          },
        },
      ]);
    expect((await storage.commit(batches, () => {}, context)).stored).toBe(
      batches.length,
    );
    await checkpointStoredDocuments(sql, storage);
    expect(await storage.document(task, "current", context)).toMatchObject({
      value: { entries: Array.from({ length: 300 }, (_, n) => n) },
      deltasSinceBase: 0,
    });
    expect(await replaySize(sql, task)).toEqual({
      deltas: 0,
      chars: 0,
      rows: 1,
    });
    expect(await storage.document(latest, "current", context)).toMatchObject({
      value: { items: [{ n: 299 }] },
      deltasSinceBase: 0,
    });
    expect(await replaySize(sql, latest)).toEqual({
      deltas: 0,
      chars: 0,
      rows: 1,
    });
  } finally {
    await storage.close(context);
  }
});
