import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createEnvironment } from "../../src/data/environments.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  archiveThread,
  createThread,
  listArchivedThreadsPendingTeardown,
} from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { threads } from "../../src/schema.js";
import { createMigratedConnection } from "../../src/testing.js";
import type { ThreadStatus } from "@bb/domain";

import { getOwnerUserId } from "../../src/data/users.js";
function setup(status: ThreadStatus) {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "test-host" });
  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });
  const environment = createEnvironment(db, noopNotifier, {
    projectId: project.id,
    hostId: host.id,
    path: "/tmp/environment",
    providerOwnsPath: false,
    status: "ready",
    environmentProvider: null,
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
    environmentId: environment.id,
    status,
  });
  return { db, environment, host, thread };
}

describe("listArchivedThreadsPendingTeardown", () => {
  it("returns an archived thread whose status still holds host work", () => {
    const { db, thread } = setup("active");

    expect(listArchivedThreadsPendingTeardown(db, [])).toEqual([]);

    archiveThread(db, noopNotifier, thread.id);
    for (const withTerminals of [[], [thread.id]])
      expect(
        listArchivedThreadsPendingTeardown(db, withTerminals),
      ).toMatchObject([{ id: thread.id, status: "active" }]);

    db.update(threads).set({ deletedAt: 1 }).where(eq(threads.id, thread.id)).run();
    expect(listArchivedThreadsPendingTeardown(db, [thread.id])).toEqual([]);
  });

  it("returns an archived idle thread only while it has an open terminal", () => {
    const { db, thread } = setup("active");
    archiveThread(db, noopNotifier, thread.id);
    db.update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, thread.id))
      .run();

    expect(listArchivedThreadsPendingTeardown(db, [])).toEqual([]);
    expect(listArchivedThreadsPendingTeardown(db, [thread.id])).toMatchObject([
      { id: thread.id, status: "idle" },
    ]);

    db.update(threads).set({ archivedAt: null }).run();
    expect(listArchivedThreadsPendingTeardown(db, [thread.id])).toEqual([]);
  });
});
