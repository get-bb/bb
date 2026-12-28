import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { createConnection, migrate } from "../../src/index.js";
import { threadPluginMetadata } from "../../src/schema.js";
import { withWriteAfterFirstRead } from "../helpers/interleave.js";
import { createProject } from "../../src/data/projects.js";
import {
  archiveThread,
  createThread,
  deleteThread,
  markThreadDeleted,
  searchThreadsWithPendingInteractionState,
} from "../../src/data/threads.js";
import {
  getThreadPluginMetadata,
  environmentRequiresProviderRoute,
  insertThreadPluginMetadata,
  listRequiredProviderRouteMetadata,
  listThreadPluginMetadataRows,
  patchThreadPluginMetadata,
} from "../../src/data/thread-plugin-metadata.js";
import { noopNotifier } from "../../src/notifier.js";
import { listHosts, upsertHost } from "../../src/data/hosts.js";
import { createEnvironment } from "../../src/data/environments.js";
import { createMigratedConnection } from "../../src/testing.js";

import { getOwnerUserId } from "../../src/data/users.js";
function setup(name: string) {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, {
    name: `${name}-host`,
    type: "persistent",
  });
  const { project } = createProject(db, noopNotifier, {
    name: `${name}-project`,
    source: { type: "local_path", hostId: host.id, path: `/tmp/${name}` },
  });
  return { db, project };
}

describe("required provider routes", () => {
  const metadata = {
    accountBinding: { accountId: "work" },
    "bb.requiredProviderRoute": { providerId: "codex" },
  };

  function seedSource(name: string) {
    const { db, project } = setup(name);
    const create = (input: Partial<Parameters<typeof createThread>[2]>) =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        ...input,
      });
    const source = create({
      originPluginId: "pool",
      pluginMetadata: { pluginId: "pool", metadata },
    });
    insertThreadPluginMetadata(db, {
      threadId: source.id,
      pluginId: "notes",
      metadata: { note: "source only" },
    });
    return { db, project, create, source };
  }

  it("copies only the required route to a fork, whoever starts it", () => {
    const { db, create, source } = seedSource("fork-route");
    const fork = { originKind: "fork", sourceThreadId: source.id } as const;
    const appFork = create(fork);
    const sideChat = create({
      ...fork,
      originPluginId: "side-chat",
      pluginMetadata: { pluginId: "side-chat", metadata: { anchor: "a" } },
    });
    const forkOfFork = create({ ...fork, sourceThreadId: sideChat.id });
    for (const thread of [appFork, sideChat, forkOfFork]) {
      expect(listRequiredProviderRouteMetadata(db, thread.id)).toEqual([
        { pluginId: "pool", metadata, corrupt: false },
      ]);
      expect(getThreadPluginMetadata(db, thread.id, "notes").metadata).toEqual(
        {},
      );
    }
    expect(
      getThreadPluginMetadata(db, sideChat.id, "side-chat").metadata,
    ).toEqual({ anchor: "a" });
    expect(listRequiredProviderRouteMetadata(db, create({}).id)).toEqual([]);
  });

  it("keeps the inherited route when its own plugin adds metadata to the fork", () => {
    const { db, create, source } = seedSource("fork-merge");
    const fork = create({
      originKind: "fork",
      sourceThreadId: source.id,
      originPluginId: "pool",
      pluginMetadata: { pluginId: "pool", metadata: { extra: true } },
    });
    expect(getThreadPluginMetadata(db, fork.id, "pool").metadata).toEqual({
      ...metadata,
      extra: true,
    });
  });

  it("gives a child the account of its parent and of the agent starting it", () => {
    const { db, create, source } = seedSource("child-route");
    const plain = create({});
    for (const input of [
      { parentThreadId: source.id },
      { senderThreadId: source.id },
      { parentThreadId: plain.id, senderThreadId: source.id },
      { parentThreadId: source.id, senderThreadId: source.id },
    ]) {
      expect(
        listRequiredProviderRouteMetadata(db, create(input).id),
      ).toEqual([{ pluginId: "pool", metadata, corrupt: false }]);
    }
    expect(
      listRequiredProviderRouteMetadata(
        db,
        create({ parentThreadId: plain.id }).id,
      ),
    ).toEqual([]);
  });

  it("refuses conflicting accounts unless the new thread names its own", () => {
    const { db, create, source } = seedSource("child-conflict");
    const personal = {
      accountBinding: { accountId: "personal" },
      "bb.requiredProviderRoute": { providerId: "codex", personal: true },
    };
    const pluginMetadata = { pluginId: "pool", metadata: personal };
    const other = create({ originPluginId: "pool", pluginMetadata });
    const both = { parentThreadId: source.id, senderThreadId: other.id };
    expect(() => create(both)).toThrow("different provider accounts");
    for (const input of [both, { parentThreadId: source.id }]) {
      const child = create({ ...input, originPluginId: "pool", pluginMetadata });
      expect(getThreadPluginMetadata(db, child.id, "pool").metadata).toEqual(
        personal,
      );
    }
  });

  it("finds a required route among an environment's threads until they are deleted", () => {
    const { db, project, create } = seedSource("environment-route");
    const environment = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: listHosts(db)[0]!.id,
      providerOwnsPath: false,
      path: "/tmp/environment-route",
    });
    create({ environmentId: environment.id });
    expect(environmentRequiresProviderRoute(db, environment.id)).toBe(false);
    const required = create({
      environmentId: environment.id,
      pluginMetadata: { pluginId: "pool", metadata },
    });
    archiveThread(db, noopNotifier, required.id);
    expect(environmentRequiresProviderRoute(db, environment.id)).toBe(true);
    markThreadDeleted(db, noopNotifier, { threadId: required.id });
    expect(environmentRequiresProviderRoute(db, environment.id)).toBe(false);
  });

  it("reports corrupt requirements and refuses to fork them", () => {
    const { db, create } = seedSource("fork-corrupt");
    const corrupt = (metadataJson: string) => {
      const thread = create({ originPluginId: "pool" });
      db.insert(threadPluginMetadata)
        .values([
          { threadId: thread.id, pluginId: "pool", metadataJson },
          { threadId: thread.id, pluginId: "notes", metadataJson: "{" },
        ])
        .run();
      return thread;
    };
    for (const json of ["{", '{"bb.requiredProviderRoute":']) {
      const source = corrupt(json);
      expect(listRequiredProviderRouteMetadata(db, source.id)).toEqual([
        { pluginId: "pool", metadata: {}, corrupt: true },
      ]);
      expect(() =>
        create({ originKind: "fork", sourceThreadId: source.id }),
      ).toThrow("could not be read");
    }
  });
});

describe("thread plugin metadata persistence", () => {
  it("seeds one namespace and returns {} when absent", () => {
    const { db, project } = setup("seed");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      pluginMetadata: { pluginId: "alpha", metadata: { a: 1, nullable: null } },
    });
    expect(getThreadPluginMetadata(db, thread.id, "alpha")).toEqual({
      metadata: { a: 1, nullable: null },
      corrupt: false,
    });
    expect(getThreadPluginMetadata(db, thread.id, "missing")).toEqual({
      metadata: {},
      corrupt: false,
    });
    insertThreadPluginMetadata(db, {
      threadId: thread.id,
      pluginId: "beta",
      metadata: { b: 2 },
    });
    expect(
      listThreadPluginMetadataRows(db, thread.id, ["alpha", "beta", "gamma"]),
    ).toEqual(
      expect.arrayContaining([
        { pluginId: "alpha", metadataJson: '{"a":1,"nullable":null}' },
        { pluginId: "beta", metadataJson: '{"b":2}' },
      ]),
    );
    expect(listThreadPluginMetadataRows(db, thread.id, ["beta"])).toEqual([
      { pluginId: "beta", metadataJson: '{"b":2}' },
    ]);
    expect(listThreadPluginMetadataRows(db, thread.id, [])).toEqual([]);
  });

  it("stores no row for an empty seed", () => {
    const { db, project } = setup("empty-seed");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      pluginMetadata: { pluginId: "alpha", metadata: {} },
    });
    expect(listThreadPluginMetadataRows(db, thread.id, ["alpha"])).toEqual([]);
  });

  it("shallow sets then removes atomically, including null and empty deletion", () => {
    const { db, project } = setup("patch");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    insertThreadPluginMetadata(db, {
      threadId: thread.id,
      pluginId: "p",
      metadata: { nested: { old: true }, keep: 1 },
    });
    expect(
      patchThreadPluginMetadata(db, {
        threadId: thread.id,
        pluginId: "p",
        set: { nested: { next: true }, nullable: null },
        remove: ["keep"],
      }),
    ).toEqual({
      ok: true,
      metadata: { nested: { next: true }, nullable: null },
      replacedCorrupt: false,
    });
    expect(
      patchThreadPluginMetadata(db, {
        threadId: thread.id,
        pluginId: "p",
        set: {},
        remove: ["missing"],
      }),
    ).toEqual({
      ok: true,
      metadata: { nested: { next: true }, nullable: null },
      replacedCorrupt: false,
    });
    expect(
      patchThreadPluginMetadata(db, {
        threadId: thread.id,
        pluginId: "p",
        set: {},
        remove: ["nested", "nullable"],
      }),
    ).toEqual({ ok: true, metadata: {}, replacedCorrupt: false });
    expect(listThreadPluginMetadataRows(db, thread.id, ["p"])).toEqual([]);
  });

  it("reports an oversized merge without changing the stored namespace", () => {
    const { db, project } = setup("oversized");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    insertThreadPluginMetadata(db, {
      threadId: thread.id,
      pluginId: "p",
      metadata: { preserved: "x".repeat(200 * 1024) },
    });
    expect(
      patchThreadPluginMetadata(db, {
        threadId: thread.id,
        pluginId: "p",
        set: { extra: "y".repeat(100 * 1024) },
        remove: [],
      }),
    ).toEqual({ ok: false, reason: "too_large" });
    expect(getThreadPluginMetadata(db, thread.id, "p")).toEqual({
      metadata: { preserved: "x".repeat(200 * 1024) },
      corrupt: false,
    });
  });

  it("reports a corrupt row as {} and lets a patch replace it", () => {
    const { db, project } = setup("corrupt");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
    });
    for (const metadataJson of ["not-json", "[1,2]", "null"]) {
      db.delete(threadPluginMetadata).run();
      db.insert(threadPluginMetadata)
        .values({ threadId: thread.id, pluginId: "p", metadataJson })
        .run();
      expect(getThreadPluginMetadata(db, thread.id, "p")).toEqual({
        metadata: {},
        corrupt: true,
      });
      expect(
        patchThreadPluginMetadata(db, {
          threadId: thread.id,
          pluginId: "p",
          set: { repaired: true },
          remove: [],
        }),
      ).toEqual({
        ok: true,
        metadata: { repaired: true },
        replacedCorrupt: true,
      });
      expect(getThreadPluginMetadata(db, thread.id, "p")).toEqual({
        metadata: { repaired: true },
        corrupt: false,
      });
    }
  });

  it("rejects a competing file-backed write after the first read while immediate holds the lock", () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-thread-plugin-metadata-"));
    const path = join(directory, "db.sqlite");
    const first = createConnection(path);
    const second = createConnection(path);
    try {
      migrate(first);
      const threadId = "thread-concurrency";
      first.$client.pragma("foreign_keys = OFF");
      first
        .insert(threadPluginMetadata)
        .values({
          threadId,
          pluginId: "p",
          metadataJson: JSON.stringify({ initial: true }),
        })
        .run();
      second.$client.pragma("busy_timeout = 0");
      let secondWrites = 0;
      const secondPatch = () => {
        secondWrites += 1;
        expect(() =>
          patchThreadPluginMetadata(second, {
            threadId,
            pluginId: "p",
            set: { competing: true },
            remove: [],
          }),
        ).toThrow(/locked|busy/u);
      };
      const transactionProxy = new Proxy(first, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (property !== "transaction" || typeof value !== "function") {
            return value;
          }
          return (callback: (tx: unknown) => unknown, options?: unknown) =>
            Reflect.apply(value, target, [
              (tx: unknown) =>
                callback(withWriteAfterFirstRead(tx as object, secondPatch)),
              options,
            ]);
        },
      });
      expect(
        patchThreadPluginMetadata(transactionProxy, {
          threadId,
          pluginId: "p",
          set: { first: true },
          remove: [],
        }),
      ).toEqual({
        ok: true,
        metadata: { initial: true, first: true },
        replacedCorrupt: false,
      });
      expect(secondWrites).toBe(1);
      expect(getThreadPluginMetadata(first, threadId, "p")).toEqual({
        metadata: { initial: true, first: true },
        corrupt: false,
      });
    } finally {
      first.$client.close();
      second.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rolls back thread and search state when initial metadata insertion fails", () => {
    const { db, project } = setup("rollback");
    db.$client.exec(`
      CREATE TRIGGER thread_plugin_metadata_before_insert_abort
      BEFORE INSERT ON thread_plugin_metadata
      BEGIN
        SELECT RAISE(ABORT, 'thread plugin metadata insert aborted');
      END;
    `);

    expect(() =>
      createThread(db, noopNotifier, {
        createdByUserId: getOwnerUserId(db),
        projectId: project.id,
        providerId: "codex",
        title: "rollback-metadata-title",
        pluginMetadata: { pluginId: "alpha", metadata: { seeded: true } },
      }),
    ).toThrow(/thread plugin metadata insert aborted/u);
    expect(
      db.$client
        .prepare<[], { count: number }>(
          "SELECT COUNT(*) AS count FROM threads WHERE title = 'rollback-metadata-title'",
        )
        .get(),
    ).toEqual({ count: 0 });
    expect(
      db.$client
        .prepare<[], { count: number }>(
          "SELECT COUNT(*) AS count FROM thread_search_segments WHERE text = 'rollback-metadata-title'",
        )
        .get(),
    ).toEqual({ count: 0 });
  });

  it("keeps metadata out of thread search while retaining title discovery", () => {
    const { db, project } = setup("search");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      title: "discoverable-metadata-title",
      pluginMetadata: {
        pluginId: "alpha",
        metadata: { marker: "metadata-only-search-marker" },
      },
    });
    expect(
      searchThreadsWithPendingInteractionState(db, {
        query: "discoverable-metadata-title",
        limitPerGroup: 20,
      }).active.results.map((result) => result.thread.id),
    ).toEqual([thread.id]);
    const privateResults = searchThreadsWithPendingInteractionState(db, {
      query: "metadata-only-search-marker",
      limitPerGroup: 20,
    });
    expect(privateResults.active.total).toBe(0);
    expect(privateResults.archived.total).toBe(0);
  });

  it("cascades metadata when its thread is deleted", () => {
    const { db, project } = setup("cascade");
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "codex",
      pluginMetadata: { pluginId: "p", metadata: { seeded: true } },
    });
    expect(listThreadPluginMetadataRows(db, thread.id, ["p"])).toHaveLength(1);
    expect(deleteThread(db, noopNotifier, thread.id)).toBe(true);
    expect(listThreadPluginMetadataRows(db, thread.id, ["p"])).toEqual([]);
  });
});
