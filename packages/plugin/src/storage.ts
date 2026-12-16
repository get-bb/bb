import { defineService, local } from "./contract.js";

type Value =
  | string
  | boolean
  | number
  | null
  | Value[]
  | { [key: string]: Value };

export const StorageKv = defineService("storage/kv", {
  get: local<(key: string) => Promise<unknown>>(),
  set: local<(key: string, value: Value) => Promise<void>>(),
  delete: local<(key: string) => Promise<void>>(),
  list: local<(prefix?: string) => Promise<string[]>>(),
});

export interface SqliteStatement {
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
  run(...args: unknown[]): {
    changes: number;
    lastInsertRowid: number | bigint;
  };
}

export interface PluginSqlite {
  prepare(sql: string): SqliteStatement;
  transaction<T>(work: () => T): () => T;
}

export const Storage = defineService("storage", {
  sqlite: local<(migrations?: readonly string[]) => PluginSqlite>(),
});

export const StorageFiles = defineService("storage/files", {
  directory: local<() => string>(),
});
