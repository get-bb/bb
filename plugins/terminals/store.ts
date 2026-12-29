import type { Client, Storage } from "@get-bb/plugin";
import type {
  TerminalEnd,
  TerminalPlace,
  TerminalRecord,
  TerminalScope,
  TerminalSize,
  TerminalStarted,
} from "@get-bb/plugin/experimental";

type Database = ReturnType<Client<typeof Storage>["sqlite"]>;
type ListScope =
  | Exclude<TerminalScope, { kind: "host_path" }>
  | {
      readonly kind: "host_path";
      readonly hostId: string;
      readonly cwd?: string | null;
    };
export type TerminalOwner =
  | { readonly threadId: string }
  | { readonly environmentId: string }
  | { readonly hostId: string };

export const migrations = [
  `CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    thread_id TEXT,
    environment_id TEXT,
    host_id TEXT NOT NULL,
    connection_id TEXT,
    title TEXT NOT NULL,
    cwd TEXT NOT NULL,
    cols INTEGER NOT NULL,
    rows INTEGER NOT NULL,
    status TEXT NOT NULL,
    exit_code INTEGER,
    close_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_user_input_at INTEGER
  )`,
  "CREATE INDEX terminals_open ON terminals (created_at, id) WHERE status <> 'exited'",
  "CREATE INDEX terminals_exited ON terminals (updated_at) WHERE status = 'exited'",
  "CREATE INDEX terminals_thread ON terminals (thread_id)",
  "CREATE INDEX terminals_environment ON terminals (environment_id)",
  "CREATE INDEX terminals_host ON terminals (host_id)",
  "CREATE TABLE imports (id INTEGER PRIMARY KEY CHECK (id = 1), through INTEGER NOT NULL)",
];

const COLUMNS = `id, thread_id AS threadId, environment_id AS environmentId,
  host_id AS hostId, connection_id AS connectionId, title, cwd AS initialCwd,
  cols, rows, status, exit_code AS exitCode, close_reason AS closeReason,
  created_at AS createdAt, updated_at AS updatedAt,
  last_user_input_at AS lastUserInputAt`;
const OPEN = "status <> 'exited'";

export type TerminalStore = ReturnType<typeof createTerminalStore>;

export function createTerminalStore(db: Database, now = Date.now) {
  const insert = db.prepare(`INSERT INTO terminals (
      id, thread_id, environment_id, host_id, connection_id, title, cwd, cols,
      rows, status, exit_code, close_reason, created_at, updated_at,
      last_user_input_at
    ) VALUES (
      @id, @threadId, @environmentId, @hostId, @connectionId, @title,
      @initialCwd, @cols, @rows, @status, @exitCode, @closeReason, @createdAt,
      @updatedAt, @lastUserInputAt
    )
    ON CONFLICT (id) DO UPDATE SET
      connection_id = excluded.connection_id, title = excluded.title,
      cwd = excluded.cwd, cols = excluded.cols, rows = excluded.rows,
      status = excluded.status, exit_code = excluded.exit_code,
      close_reason = excluded.close_reason, updated_at = excluded.updated_at,
      last_user_input_at = excluded.last_user_input_at
      WHERE excluded.updated_at > terminals.updated_at`);
  const byId = db.prepare(`SELECT ${COLUMNS} FROM terminals WHERE id = ?`);
  const open = db.prepare(
    `SELECT ${COLUMNS} FROM terminals WHERE ${OPEN} ORDER BY created_at, id`,
  );

  function update(set: string, where = "") {
    const statement = db.prepare(
      `UPDATE terminals SET ${set}, updated_at = @now WHERE id = @id${where} RETURNING ${COLUMNS}`,
    );
    return (id: string, values: object = {}) =>
      (statement.get({ ...values, id, now: now() }) as
        | TerminalRecord
        | undefined) ?? null;
  }
  const start = update(
    "status = 'running', cols = @cols, rows = @rows, cwd = @cwd, title = @title",
    " AND status = 'starting' AND connection_id = @connectionId",
  );
  const exit = update(
    "status = 'exited', connection_id = NULL, exit_code = @exitCode, close_reason = @reason",
    ` AND ${OPEN}`,
  );
  const lose = update(
    "connection_id = CASE status WHEN 'running' THEN connection_id END, status = 'disconnected'",
    " AND status IN ('starting', 'running')",
  );
  const resume = update(
    "status = 'running', connection_id = @connectionId",
    " AND status = 'disconnected'",
  );
  const rename = update("title = @title");
  const resize = update(
    "cols = @cols, rows = @rows",
    " AND (cols <> @cols OR rows <> @rows)",
  );
  const type = update(
    "last_user_input_at = @now",
    " AND last_user_input_at IS NULL",
  );

  function within(scope: ListScope): { where: string; values: unknown[] } {
    switch (scope.kind) {
      case "thread":
        return { where: "thread_id = ?", values: [scope.threadId] };
      case "environment":
        return {
          where: "environment_id = ? AND thread_id IS NULL",
          values: [scope.environmentId],
        };
      case "host_path": {
        const where =
          "host_id = ? AND thread_id IS NULL AND environment_id IS NULL";
        return scope.cwd === undefined || scope.cwd === null
          ? { where, values: [scope.hostId] }
          : {
              where: `${where} AND cwd = ?`,
              values: [scope.hostId, scope.cwd],
            };
      }
    }
  }

  return {
    find: (id: string) => (byId.get(id) as TerminalRecord | undefined) ?? null,
    open: () => open.all() as TerminalRecord[],
    all: () =>
      db
        .prepare(`SELECT ${COLUMNS} FROM terminals ORDER BY created_at, id`)
        .all() as TerminalRecord[],
    list(scope: ListScope) {
      const { where, values } = within(scope);
      return db
        .prepare(
          `SELECT ${COLUMNS} FROM terminals WHERE ${where} AND ${OPEN} ORDER BY created_at, id`,
        )
        .all(...values) as TerminalRecord[];
    },
    count(scope: ListScope): number {
      const { where, values } = within(scope);
      const only = scope.kind === "host_path" ? ` AND ${OPEN}` : "";
      return db
        .prepare(`SELECT COUNT(*) FROM terminals WHERE ${where}${only}`)
        .pluck()
        .get(...values) as number;
    },
    create(place: TerminalPlace, title: string, size: TerminalSize) {
      const at = now();
      const terminal: TerminalRecord = {
        id: place.terminalId,
        threadId: place.threadId,
        environmentId: place.environmentId,
        hostId: place.hostId,
        connectionId: place.connectionId,
        title,
        initialCwd: place.cwd,
        cols: size.cols,
        rows: size.rows,
        status: "starting",
        exitCode: null,
        closeReason: null,
        createdAt: at,
        updatedAt: at,
        lastUserInputAt: null,
      };
      insert.run(terminal);
      return terminal;
    },
    started: (id: string, connectionId: string, started: TerminalStarted) =>
      start(id, { ...started, connectionId }),
    exit: (
      id: string,
      { reason, exitCode }: Pick<TerminalEnd, "reason" | "exitCode">,
    ) => exit(id, { reason, exitCode }),
    lose: (id: string) => lose(id),
    resume: (id: string, connectionId: string) => resume(id, { connectionId }),
    rename: (id: string, title: string) => rename(id, { title }),
    resize: (id: string, { cols, rows }: TerminalSize) =>
      resize(id, { cols, rows }),
    type: (id: string) => type(id),
    import(earlier: (since: number) => readonly TerminalRecord[]) {
      const since =
        (db.prepare("SELECT through FROM imports").pluck().get() as
          | number
          | undefined) ?? 0;
      const terminals = earlier(since);
      if (!terminals.length) return 0;
      db.transaction(() => {
        let through = -Infinity;
        for (const terminal of terminals) {
          insert.run(terminal);
          through = Math.max(through, terminal.updatedAt);
        }
        db.prepare(
          "INSERT INTO imports VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET through = excluded.through",
        ).run(through);
      })();
      return terminals.length;
    },
    forget(owner: TerminalOwner) {
      const [column, id] =
        "threadId" in owner
          ? ["thread_id", owner.threadId]
          : "environmentId" in owner
            ? ["environment_id", owner.environmentId]
            : ["host_id", owner.hostId];
      db.prepare(
        `DELETE FROM terminals WHERE ${column} = ? AND status = 'exited'`,
      ).run(id);
    },
    prune: (before: number) =>
      db
        .prepare(
          "DELETE FROM terminals WHERE status = 'exited' AND updated_at < ?",
        )
        .run(before).changes,
  };
}
