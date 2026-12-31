import { createTerminalSessionId, type DbConnection } from "@bb/db";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type { TerminalRecord } from "@get-bb/plugin-sdk/internal/graph-types";
import { Terminals } from "@get-bb/plugin";
import { createTerminalList } from "bb-plugin-bb--terminals/list";
import {
  createTerminalStore,
  migrations,
  type TerminalStore,
} from "bb-plugin-bb--terminals/store";
import Database from "better-sqlite3";
import {
  TerminalSessions,
  type TerminalSessionsOptions,
} from "../../src/services/terminals/terminal-sessions.js";

const PLUGIN_ID = "bb--terminals";
const terminals = new WeakMap<
  DbConnection,
  { plugin: TestTerminalPlugin; store: TerminalStore }
>();

export interface TestTerminalPlugin {
  stop(): void;
}

export function startTestTerminalPlugin(
  sessions: TerminalSessions,
  store: TerminalStore,
  closeTimeoutMs?: number,
): TestTerminalPlugin {
  const lifetime = new AbortController();
  const disposals: (() => void)[] = [];
  const shells = sessions.shellsFor(PLUGIN_ID, (dispose) =>
    disposals.push(dispose),
  );
  const { api, keeper } = createTerminalList({
    store,
    shells,
    log: { warn: () => {} },
    signal: lifetime.signal,
    typed: (terminal) => void provided.emit("typed", { terminal }),
    ...(closeTimeoutMs === undefined ? {} : { closeTimeoutMs }),
  });
  const { provider, provided } = createProvider(
    Terminals as unknown as GraphService,
    api,
    {
      plugin: PLUGIN_ID,
      signal: lifetime.signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  shells.keep(keeper);
  sessions.connect(provider, PLUGIN_ID);
  return {
    stop() {
      sessions.connect(undefined, undefined);
      lifetime.abort();
      for (const dispose of disposals) dispose();
    },
  };
}

export function createTestTerminalStore(): TerminalStore {
  const database = new Database(":memory:");
  for (const statement of migrations) database.exec(statement);
  return createTerminalStore(database);
}

export function createTestTerminalSessions({
  closeTimeoutMs,
  ...options
}: TerminalSessionsOptions & { closeTimeoutMs?: number }): TerminalSessions {
  const sessions = new TerminalSessions(options);
  const store = createTestTerminalStore();
  terminals.set(options.db, {
    plugin: startTestTerminalPlugin(sessions, store, closeTimeoutMs),
    store,
  });
  return sessions;
}

function terminalsOf(db: DbConnection) {
  const found = terminals.get(db);
  if (found === undefined) throw new Error("No terminals for this database");
  return found;
}

export function stopTestTerminalPlugin(db: DbConnection): void {
  terminalsOf(db).plugin.stop();
}

export function restartTestTerminalPlugin(
  db: DbConnection,
  sessions: TerminalSessions,
): void {
  const found = terminalsOf(db);
  found.plugin = startTestTerminalPlugin(sessions, found.store);
}

export type TestTerminal = Omit<TerminalRecord, "connectionId"> & {
  daemonSessionId: string | null;
};
type Status = TerminalRecord["status"];
type Scope = { statuses?: readonly Status[] } & (
  | { kind: "all" }
  | { daemonSessionId: string; kind: "daemon" }
  | { kind: "terminal"; terminalId: string }
  | { kind: "thread"; threadId: string }
);
type Update =
  | { kind: "disconnect"; retainDaemonSession: boolean }
  | {
      closeReason: NonNullable<TerminalRecord["closeReason"]>;
      exitCode?: number | null;
      kind: "exit";
    }
  | { kind: "user-input" };

function toTestTerminal({
  connectionId,
  ...terminal
}: TerminalRecord): TestTerminal {
  return { ...terminal, daemonSessionId: connectionId };
}

function save(
  db: DbConnection,
  { daemonSessionId, ...terminal }: TestTerminal,
): TestTerminal {
  const record = { ...terminal, connectionId: daemonSessionId };
  terminalsOf(db).store.import(() => [record]);
  return toTestTerminal(record);
}

export function createTerminalSession(
  db: DbConnection,
  input: Pick<
    TestTerminal,
    | "cols"
    | "daemonSessionId"
    | "environmentId"
    | "hostId"
    | "initialCwd"
    | "rows"
    | "status"
    | "threadId"
    | "title"
  > & { id?: string },
): TestTerminal {
  const now = Date.now();
  return save(db, {
    closeReason: null,
    createdAt: now,
    exitCode: null,
    lastUserInputAt: null,
    updatedAt: now,
    ...input,
    id: input.id ?? createTerminalSessionId(),
  });
}

export function getTerminalSession(
  db: DbConnection,
  { terminalId }: { kind: "terminal"; terminalId: string },
): TestTerminal | null {
  const terminal = terminalsOf(db).store.find(terminalId);
  return terminal && toTestTerminal(terminal);
}

export function listTerminalSessions(
  db: DbConnection,
  { scope }: { scope: Scope },
): TestTerminal[] {
  return terminalsOf(db)
    .store.all()
    .map(toTestTerminal)
    .filter(
      (terminal) =>
        (scope.statuses?.includes(terminal.status) ?? true) &&
        (scope.kind === "all" ||
          (scope.kind === "daemon" &&
            terminal.daemonSessionId === scope.daemonSessionId) ||
          (scope.kind === "terminal" && terminal.id === scope.terminalId) ||
          (scope.kind === "thread" && terminal.threadId === scope.threadId)),
    );
}

export function updateTerminalSessions(
  db: DbConnection,
  { now, scope, update }: { now?: number; scope: Scope; update: Update },
): TestTerminal[] {
  return listTerminalSessions(db, { scope }).map((terminal) => {
    const updatedAt = Math.max(now ?? Date.now(), terminal.updatedAt + 1);
    switch (update.kind) {
      case "disconnect":
        return save(db, {
          ...terminal,
          daemonSessionId: update.retainDaemonSession
            ? terminal.daemonSessionId
            : null,
          status: "disconnected",
          updatedAt,
        });
      case "exit":
        return save(db, {
          ...terminal,
          closeReason: update.closeReason,
          daemonSessionId: null,
          exitCode: update.exitCode ?? terminal.exitCode,
          status: "exited",
          updatedAt,
        });
      case "user-input":
        return save(db, {
          ...terminal,
          lastUserInputAt: now ?? updatedAt,
          updatedAt,
        });
    }
  });
}

export function updateTerminalSession(
  db: DbConnection,
  args: Parameters<typeof updateTerminalSessions>[1],
): TestTerminal | null {
  return updateTerminalSessions(db, args)[0] ?? null;
}
