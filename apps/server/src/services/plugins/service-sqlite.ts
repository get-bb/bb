import type { ServiceCaller } from "@bb/plugin-runtime";
import type { PluginSqlite, SqliteStatement } from "@get-bb/plugin/storage";
import type { PluginStorage } from "@get-bb/plugin-sdk";
import { z } from "zod";

const declarations = z.array(z.string().min(1)).optional();

export function stageSqlite(
  storage: Pick<PluginStorage, "database" | "migrate">,
) {
  let migrate: (() => void) | undefined;
  return {
    beforeCommit() {
      migrate?.();
    },
    open(caller: ServiceCaller, args: unknown[]): PluginSqlite {
      if (migrate) throw Error("Register SQLite once per activation");
      if (args.length > 1) throw Error("Expected a list of SQLite migrations");
      const changes = declarations.parse(args[0]);
      migrate = () => {
        caller.signal.throwIfAborted();
        const db = storage.database();
        if (changes?.length) storage.migrate(db, changes);
      };
      function check() {
        caller.signal.throwIfAborted();
        if (!caller.committed)
          throw Error("SQLite requires a committed service");
      }
      return Object.freeze({
        prepare(sql: string): SqliteStatement {
          check();
          const statement = storage.database().prepare(sql);
          return Object.freeze({
            get(...values: unknown[]) {
              check();
              return statement.get(...values);
            },
            all(...values: unknown[]) {
              check();
              return statement.all(...values);
            },
            run(...values: unknown[]) {
              check();
              return statement.run(...values);
            },
          });
        },
        transaction<T>(work: () => T) {
          check();
          if (typeof work !== "function")
            throw Error("Expected a transaction callback");
          const execute = storage.database().transaction(() => work());
          return () => {
            check();
            return execute();
          };
        },
      });
    },
  };
}
