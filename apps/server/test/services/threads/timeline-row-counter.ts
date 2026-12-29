import { setImmediate } from "node:timers";
import { createMigratedConnection } from "@bb/db/testing";

interface CountedStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  iterate(...params: unknown[]): IterableIterator<unknown>;
}

interface PreparingDatabase {
  prepare(source: string): CountedStatement;
}

export interface RowCounter {
  measure(work: () => Promise<void>): Promise<number>;
  measureLongestTurn(work: () => Promise<void>): Promise<number>;
  restore(): void;
}

export function installRowCounter(): RowCounter {
  const probe = createMigratedConnection().$client;
  const prototype: PreparingDatabase = Object.getPrototypeOf(probe);
  probe.close();
  const originalPrepare = prototype.prepare;
  let counting = false;
  let rows = 0;
  let rowsThisTurn = 0;
  let mostRowsInOneTurn = 0;
  const record = (count: number) => {
    if (!counting) return;
    rows += count;
    if (rowsThisTurn === 0) {
      setImmediate(() => {
        rowsThisTurn = 0;
      });
    }
    rowsThisTurn += count;
    mostRowsInOneTurn = Math.max(mostRowsInOneTurn, rowsThisTurn);
  };
  prototype.prepare = function prepare(
    this: PreparingDatabase,
    source: string,
  ) {
    const statement = originalPrepare.call(this, source);
    const all = statement.all.bind(statement);
    const get = statement.get.bind(statement);
    const iterate = statement.iterate.bind(statement);
    Object.defineProperty(statement, "all", {
      configurable: true,
      writable: true,
      value: (...params: unknown[]) => {
        const result = all(...params);
        record(result.length);
        return result;
      },
    });
    Object.defineProperty(statement, "get", {
      configurable: true,
      writable: true,
      value: (...params: unknown[]) => {
        const result = get(...params);
        record(result === undefined ? 0 : 1);
        return result;
      },
    });
    Object.defineProperty(statement, "iterate", {
      configurable: true,
      writable: true,
      value: function* (...params: unknown[]) {
        for (const row of iterate(...params)) {
          record(1);
          yield row;
        }
      },
    });
    return statement;
  };
  const count = async (work: () => Promise<void>): Promise<void> => {
    rows = 0;
    mostRowsInOneTurn = 0;
    counting = true;
    try {
      await work();
    } finally {
      counting = false;
    }
  };
  return {
    async measure(work) {
      await count(work);
      return rows;
    },
    async measureLongestTurn(work) {
      await count(work);
      return mostRowsInOneTurn;
    },
    restore() {
      prototype.prepare = originalPrepare;
    },
  };
}
