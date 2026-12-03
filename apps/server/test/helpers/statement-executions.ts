import type Database from "better-sqlite3";

export interface StatementExecution {
  sql: string;
  rows: number;
}

const EXECUTE_METHODS = ["all", "get", "run", "iterate"] as const;

type ExecuteMethod = (
  this: Database.Statement,
  ...params: unknown[]
) => unknown;

export function startStatementRecording(database: Database.Database): {
  executions: StatementExecution[];
  stop(): void;
} {
  const prototype: Database.Statement = Object.getPrototypeOf(
    database.prepare("SELECT 1"),
  );
  const executions: StatementExecution[] = [];
  const originals = EXECUTE_METHODS.map((method) => {
    const original = prototype[method] as ExecuteMethod;
    Object.defineProperty(prototype, method, {
      configurable: true,
      writable: true,
      value: function (this: Database.Statement, ...params: unknown[]) {
        const result = original.apply(this, params);
        if (this.database === database) {
          executions.push({
            sql: this.source,
            rows:
              method === "all" && Array.isArray(result)
                ? result.length
                : method === "get" && result !== undefined
                  ? 1
                  : 0,
          });
        }
        return result;
      },
    });
    return { method, original };
  });
  return {
    executions,
    stop() {
      for (const { method, original } of originals) {
        Object.defineProperty(prototype, method, {
          configurable: true,
          writable: true,
          value: original,
        });
      }
    },
  };
}

export function recordStatementExecutions(
  database: Database.Database,
  work: () => void,
): StatementExecution[] {
  const recording = startStatementRecording(database);
  try {
    work();
  } finally {
    recording.stop();
  }
  return recording.executions;
}

export async function recordStatementExecutionsAsync(
  database: Database.Database,
  work: () => Promise<unknown>,
): Promise<StatementExecution[]> {
  const recording = startStatementRecording(database);
  try {
    await work();
  } finally {
    recording.stop();
  }
  return recording.executions;
}
