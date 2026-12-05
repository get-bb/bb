import { expect, it } from "vitest";
import {
  createConnection,
  createEnvironment,
  createProject,
  createThread,
  listWorkEnvironmentIdsByThreadIds,
  migrate,
  noopNotifier,
  upsertHost,
  getOwnerUserId,
} from "../src/index.js";
import {
  dropThreadEnvironmentLinksTable,
  rewindHostMachineKindColumns,
  rewindIncomingMessageDisplayColumns,
} from "./helpers/rewind.js";

const THREAD_ENVIRONMENT_LINKS_MIGRATION_TIMESTAMP = 1796490493748;

it("links every environment a thread holds to that thread as one it made, and leaves out destroyed ones and holders that are gone", () => {
  const db = createConnection(":memory:");
  try {
    migrate(db);
    const host = upsertHost(db, noopNotifier, { name: "test-host" });
    const { project } = createProject(db, noopNotifier, {
      name: "test-project",
      source: { type: "local_path", hostId: host.id, path: "/work/app" },
    });
    const thread = createThread(db, noopNotifier, {
      createdByUserId: getOwnerUserId(db),
      projectId: project.id,
      providerId: "bb-harness",
    });
    const create = (path: string) =>
      createEnvironment(db, noopNotifier, {
        projectId: project.id,
        hostId: host.id,
        path,
        providerOwnsPath: false,
        status: "ready",
        environmentProvider: null,
      });
    const held = create("/work/held");
    const destroyed = create("/work/destroyed");
    const orphan = create("/work/orphan");
    const userHeld = create("/work/user-held");
    create("/work/unheld");
    db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(THREAD_ENVIRONMENT_LINKS_MIGRATION_TIMESTAMP);
    rewindHostMachineKindColumns(db);
    rewindIncomingMessageDisplayColumns(db);
    dropThreadEnvironmentLinksTable(db);
    const hold = db.$client.prepare(
      "UPDATE environments SET held_by = ?, created_at = ? WHERE id = ?",
    );
    hold.run(`thread:${thread.id}`, 41, held.id);
    hold.run(`thread:${thread.id}`, 42, destroyed.id);
    hold.run("thread:thr_gone", 43, orphan.id);
    hold.run("user", 44, userHeld.id);
    db.$client
      .prepare("UPDATE environments SET status = 'destroyed' WHERE id = ?")
      .run(destroyed.id);

    migrate(db);

    expect(
      db.$client
        .prepare(
          "SELECT thread_id, environment_id, origin, created_at FROM thread_environment_links",
        )
        .all(),
    ).toEqual([
      {
        thread_id: thread.id,
        environment_id: held.id,
        origin: "made",
        created_at: 41,
      },
    ]);
    expect(
      listWorkEnvironmentIdsByThreadIds(db, { threadIds: [thread.id] }),
    ).toEqual(new Map([[thread.id, [held.id]]]));
  } finally {
    db.$client.close();
  }
});
