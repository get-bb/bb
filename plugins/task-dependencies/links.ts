import type { ServerContext } from "@get-bb/plugin/server";
import type { Storage } from "@get-bb/plugin";

type Database = ReturnType<
  ServerContext<readonly [typeof Storage]>["storage"]["sqlite"]
>;
interface Link {
  taskId: string;
  blockerId: string;
}

export function createLinks(database: Database) {
  database.exec(
    `CREATE TABLE IF NOT EXISTS links (
      task_id TEXT NOT NULL,
      blocker_id TEXT NOT NULL,
      PRIMARY KEY (task_id, blocker_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS links_by_blocker ON links (blocker_id);`,
  );
  const ids = (sql: string) => {
    const statement = database.prepare(sql).pluck();
    return (taskId: string) => statement.all(taskId) as string[];
  };
  const reaches = database
    .prepare(
      `WITH RECURSIVE upstream(id) AS (
        SELECT ?
        UNION
        SELECT blocker_id FROM links JOIN upstream ON links.task_id = upstream.id
      )
      SELECT 1 FROM upstream WHERE id = ?`,
    )
    .pluck();
  const all = database.prepare(
    `SELECT task_id AS taskId, blocker_id AS blockerId FROM links`,
  );
  const insert = database.prepare(
    `INSERT OR IGNORE INTO links (task_id, blocker_id) VALUES (?, ?)`,
  );
  const remove = database.prepare(
    `DELETE FROM links WHERE task_id = ? AND blocker_id = ?`,
  );
  const forget = database.prepare(
    `DELETE FROM links WHERE task_id = ? OR blocker_id = ?`,
  );
  return {
    all: () => all.all() as Link[],
    blockersOf: ids(`SELECT blocker_id FROM links WHERE task_id = ?`),
    blockedBy: ids(`SELECT task_id FROM links WHERE blocker_id = ?`),
    dependsOn: (taskId: string, otherId: string) =>
      reaches.get(taskId, otherId) !== undefined,
    add: (taskId: string, blockerId: string) => insert.run(taskId, blockerId),
    remove: (taskId: string, blockerId: string) =>
      remove.run(taskId, blockerId),
    forget: (taskId: string) => forget.run(taskId, taskId),
  };
}
