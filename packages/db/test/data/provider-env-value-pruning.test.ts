import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createConnection, type DbConnection } from "../../src/connection.js";
import { getThreadEventRewriteGeneration } from "../../src/data/event-rewrite-generation.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { advanceThreadPruning } from "../../src/data/thread-pruning.js";
import { createThread } from "../../src/data/threads.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { migrate } from "../../src/migrate.js";
import { noopNotifier } from "../../src/notifier.js";

const HUB_TOKEN = "hub-token-6b1f0c9e2d7a4f38a5c1e0b9d4f7a2c6";
const SHELL_ENTRIES = Array.from({ length: 200 }, (_, index) => ({
  name: `SHELL_VARIABLE_${index}`,
  source: "shell",
  value: `${HUB_TOKEN}-${index}`,
}));

function insertEvent(
  db: DbConnection,
  event: { threadId: string; sequence: number; type: string; data: string },
): void {
  db.$client
    .prepare(
      `INSERT INTO events (id, thread_id, scope_kind, provider_thread_id, sequence, type, data, created_at)
       VALUES (?, ?, 'thread', 'provider-thread', ?, ?, ?, 1)`,
    )
    .run(
      `${event.threadId}-${event.sequence}`,
      event.threadId,
      event.sequence,
      event.type,
      event.data,
    );
}

function readData(db: DbConnection, threadId: string, sequence: number) {
  return db.$client
    .prepare<[string, number], { data: string }>(
      "SELECT data FROM events WHERE thread_id = ? AND sequence = ?",
    )
    .get(threadId, sequence)?.data;
}

function pruneProviderEnvValues(db: DbConnection): number {
  let removed = 0;
  for (let pass = 0; pass < 100; pass += 1) {
    const result = advanceThreadPruning(db, "provider-env-values");
    removed += result.removed;
    if (result.action === "cycle-complete") return removed;
  }
  throw new Error("Pruning did not finish a cycle");
}

it("removes the values the old code recorded, from the rows and the database file, and keeps values a plugin opts in to", () => {
  const directory = mkdtempSync(join(tmpdir(), "bb-env-value-pruning-"));
  const path = join(directory, "bb.db");
  const db = createConnection(path);
  try {
    migrate(db);
    const host = upsertHost(db, noopNotifier, { name: "pruning" });
    const { project } = createProject(db, noopNotifier, {
      name: "pruning",
      source: { type: "local_path", hostId: host.id, path: "/work/app" },
    });
    const threadId = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      status: "idle",
      projectId: project.id,
      providerId: "claude-code",
    }).id;
    insertEvent(db, {
      threadId,
      sequence: 1,
      type: "provider.env-resolved",
      data: JSON.stringify({
        providerThreadId: "provider-thread",
        entries: [
          {
            name: "ANTHROPIC_AUTH_TOKEN",
            source: { plugin: "account-pool" },
            value: HUB_TOKEN,
            reason: "Route through the hub",
          },
          ...SHELL_ENTRIES,
          {
            name: "GH_TOKEN",
            source: { core: "machine-git" },
            value: { masked: true },
            reason: "Server gh login",
          },
        ],
      }),
    });
    const otherEvent = JSON.stringify({
      entries: [{ name: "NOT_ENV", source: "shell", value: "keep-me" }],
    });
    insertEvent(db, { threadId, sequence: 2, type: "system/error", data: otherEvent });
    const recordedEvent = JSON.stringify({
      providerThreadId: "provider-thread",
      entries: [
        { name: "PATH", source: "shell" },
        {
          name: "ANTHROPIC_BASE_URL",
          source: { plugin: "account-pool" },
          value: "http://127.0.0.1:3334/plugins/account-pool/anthropic",
          reason: "Route through the hub",
        },
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          source: { plugin: "account-pool" },
          reason: "Route through the hub",
        },
      ],
    });
    insertEvent(db, {
      threadId,
      sequence: 3,
      type: "provider.env-resolved",
      data: recordedEvent,
    });
    db.$client.pragma("wal_checkpoint(TRUNCATE)");
    expect(readFileSync(path).includes(HUB_TOKEN)).toBe(true);
    const generation = getThreadEventRewriteGeneration(threadId);

    expect(pruneProviderEnvValues(db)).toBe(1);
    db.$client.pragma("wal_checkpoint(TRUNCATE)");

    expect(JSON.parse(readData(db, threadId, 1) ?? "null")).toEqual({
      providerThreadId: "provider-thread",
      entries: [
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          source: { plugin: "account-pool" },
          reason: "Route through the hub",
        },
        ...SHELL_ENTRIES.map(({ name, source }) => ({ name, source })),
        {
          name: "GH_TOKEN",
          source: { core: "machine-git" },
          reason: "Server gh login",
        },
      ],
    });
    expect(readData(db, threadId, 2)).toBe(otherEvent);
    expect(readData(db, threadId, 3)).toBe(recordedEvent);
    expect(getThreadEventRewriteGeneration(threadId)).toBe(generation + 1);
    expect(db.$client.pragma("secure_delete", { simple: true })).toBe(0);
    expect(readFileSync(path).includes(HUB_TOKEN)).toBe(false);

    expect(pruneProviderEnvValues(db)).toBe(0);
  } finally {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
