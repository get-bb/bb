import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { DbConnection } from "../connection.js";
import { adoptConnection } from "../connection.js";
import * as schema from "../schema.js";
import {
  isPersonalProject,
  projectsOfSharedThreads,
  type Reach,
} from "./access-roles.js";
import { registerHostPathSqlFunctions } from "./host-path-sql.js";

const VIEWER_CACHE_SIZE_KIB = 8_192;
const MAX_VIEWERS = 24;

/**
 * A read-only connection on which some tables hold only what one person can
 * see. SQLite looks up a name in the temp schema first, so a temp view called
 * `threads` stands in for the table in every query on this connection. Lists,
 * counts and search therefore can't return a hidden thread, and a query that
 * someone adds later can't forget the check.
 *
 * The views also put in that person's own read state, pins and sections.
 */
export interface ViewerConnections {
  open(key: string, reach: Reach): DbConnection;
  close(): void;
}

interface Viewer {
  db: DbConnection;
  reach: Reach;
  /** One list asks about the same folder and machine for every thread. */
  seen: Map<string, boolean>;
}

function columnsOf(sqlite: Database.Database, table: string): string[] {
  return (
    sqlite.pragma(`main.table_info(${table})`) as { name: string }[]
  ).map(({ name }) => name);
}

function createViews(sqlite: Database.Database, main: DbConnection): void {
  const select = (
    table: string,
    alias: string,
    replaced: Readonly<Record<string, string>> = {},
  ) =>
    columnsOf(sqlite, table)
      .map((name) =>
        replaced[name] === undefined
          ? `${alias}."${name}"`
          : `${replaced[name]} AS "${name}"`,
      )
      .join(", ");
  const isOwner =
    "(bb_viewer() = (SELECT id FROM main.users WHERE is_owner = 1))";
  const own = (column: string) =>
    `CASE WHEN ${isOwner} THEN t."${column}" ELSE (SELECT s."${column}" FROM main.member_thread_state s WHERE s.user_id = bb_viewer() AND s.thread_id = t.id) END`;
  sqlite.exec(`
    CREATE TEMP VIEW threads AS SELECT ${select("threads", "t", {
      last_read_at: own("last_read_at"),
      pinned_at: own("pinned_at"),
      pin_sort_key: own("pin_sort_key"),
      section_id: own("section_id"),
    })} FROM main.threads t
      WHERE bb_sees_thread(t.id, t.project_id, t.parent_thread_id, t.is_private, t.created_by_user_id);
    CREATE TEMP VIEW projects AS SELECT ${select("projects", "p")}
      FROM main.projects p WHERE bb_sees_project(p.id);
    CREATE TEMP VIEW project_sources AS SELECT ${select("project_sources", "s")}
      FROM main.project_sources s WHERE bb_opens_project(s.project_id);
    CREATE TEMP VIEW project_execution_defaults AS SELECT ${select("project_execution_defaults", "d")}
      FROM main.project_execution_defaults d WHERE bb_opens_project(d.project_id);
    CREATE TEMP VIEW environments AS SELECT ${select("environments", "e")}
      FROM main.environments e WHERE bb_sees_environment(e.id, e.project_id);
    CREATE TEMP VIEW hosts AS SELECT ${select("hosts", "h")}
      FROM main.hosts h WHERE bb_sees_host(h.id, h.owner_user_id, h.is_shared);
    CREATE TEMP VIEW thread_sections AS
      SELECT id, name, created_at, updated_at FROM main.thread_sections WHERE ${isOwner}
      UNION ALL
      SELECT id, name, created_at, updated_at FROM main.member_thread_sections WHERE user_id = bb_viewer();
    CREATE TEMP VIEW thread_tabs AS
      SELECT thread_id, tabs_json, revision, updated_at FROM main.thread_tabs WHERE ${isOwner}
      UNION ALL
      SELECT thread_id, tabs_json, revision, updated_at FROM main.member_thread_tabs WHERE user_id = bb_viewer();
    CREATE TEMP VIEW ui_preferences AS
      SELECT key, value_json, revision, updated_at FROM main.ui_preferences WHERE ${isOwner}
      UNION ALL
      SELECT key, value_json, revision, updated_at FROM main.member_ui_preferences WHERE user_id = bb_viewer();
    CREATE TEMP VIEW queued_thread_messages AS SELECT ${select("queued_thread_messages", "q")}
      FROM main.queued_thread_messages q WHERE EXISTS (SELECT 1 FROM temp.threads t WHERE t.id = q.thread_id);
    CREATE TEMP VIEW pending_interactions AS SELECT ${select("pending_interactions", "i")}
      FROM main.pending_interactions i WHERE EXISTS (SELECT 1 FROM temp.threads t WHERE t.id = i.thread_id);
    CREATE TEMP VIEW terminal_sessions AS SELECT ${select("terminal_sessions", "s")}
      FROM main.terminal_sessions s WHERE CASE
        WHEN s.thread_id IS NOT NULL THEN EXISTS (SELECT 1 FROM temp.threads t WHERE t.id = s.thread_id)
        WHEN s.environment_id IS NOT NULL THEN EXISTS (SELECT 1 FROM temp.environments e WHERE e.id = s.environment_id)
        ELSE bb_owns_host(s.host_id) END;
  `);
}

function openViewer(main: DbConnection, reach: Reach): Viewer {
  const source = main.$client;
  // A database in memory can't be opened twice, so tests read a copy.
  const sqlite = source.memory
    ? new Database(source.serialize())
    : new Database(source.name, { readonly: true });
  sqlite.pragma(`cache_size = -${VIEWER_CACHE_SIZE_KIB}`);
  sqlite.pragma("busy_timeout = 5000");
  registerHostPathSqlFunctions(sqlite);
  const db = adoptConnection(drizzle({ client: sqlite, schema }));
  const viewer: Viewer = { db, reach, seen: new Map() };
  const once = (id: string, check: () => boolean): boolean => {
    let answer = viewer.seen.get(id);
    if (answer === undefined) viewer.seen.set(id, (answer = check()));
    return answer;
  };
  const sees = (name: string, check: (...values: never[]) => boolean) =>
    sqlite.function(name, { varargs: true }, (...values: unknown[]) =>
      check(...(values as never[])) ? 1 : 0,
    );
  sqlite.function("bb_viewer", () => viewer.reach.userId);
  sees(
    "bb_sees_thread",
    (
      id: string,
      projectId: string,
      parentThreadId: string | null,
      isPrivate: number,
      createdByUserId: string,
    ) =>
      viewer.reach.everything ||
      viewer.reach.thread({
        id,
        projectId,
        parentThreadId,
        isPrivate: isPrivate !== 0,
        createdByUserId,
      }) !== null,
  );
  // A shared thread shows the name of its project, not where its files are.
  sees(
    "bb_opens_project",
    (id: string) =>
      viewer.reach.everything ||
      viewer.reach.project(id) !== null ||
      isPersonalProject(main, id),
  );
  // The personal project is only a folder for threads outside projects. Its
  // threads are still checked one by one.
  sees(
    "bb_sees_project",
    (id: string) =>
      viewer.reach.everything ||
      viewer.reach.project(id) !== null ||
      isPersonalProject(main, id) ||
      projectsOfSharedThreads(main, viewer.reach.userId).has(id),
  );
  sees(
    "bb_sees_environment",
    (id: string, projectId: string) =>
      viewer.reach.everything ||
      once(id, () => viewer.reach.seesEnvironment({ id, projectId })),
  );
  sees(
    "bb_sees_host",
    (id: string, ownerUserId: string | null, isShared: number) =>
      viewer.reach.everything ||
      once(
        id,
        () =>
          viewer.reach.host({ id, ownerUserId, isShared: isShared !== 0 }) !==
          null,
      ),
  );
  sees("bb_owns_host", (id: string) => {
    if (viewer.reach.everything) return true;
    const host = main.$client
      .prepare("SELECT owner_user_id AS owner FROM main.hosts WHERE id = ?")
      .get(id) as { owner: string | null } | undefined;
    return host !== undefined && host.owner === viewer.reach.userId;
  });
  createViews(sqlite, main);
  return viewer;
}

export function createViewerConnections(main: DbConnection): ViewerConnections {
  const viewers = new Map<string, Viewer>();
  const drop = (key: string) => {
    const viewer = viewers.get(key);
    viewers.delete(key);
    viewer?.db.$client.close();
  };
  return {
    open(key, reach) {
      if (main.$client.memory) drop(key);
      let viewer = viewers.get(key);
      if (viewer === undefined) viewer = openViewer(main, reach);
      else {
        viewer.reach = reach;
        viewer.seen.clear();
      }
      // Kept in the order of use, so the one that waited longest goes first.
      viewers.delete(key);
      viewers.set(key, viewer);
      if (viewers.size > MAX_VIEWERS) drop(viewers.keys().next().value!);
      return viewer.db;
    },
    close() {
      for (const key of [...viewers.keys()]) drop(key);
    },
  };
}
