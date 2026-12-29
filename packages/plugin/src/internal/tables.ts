// Opens a plugin's tables in bb's database. The server and the test host share this.
import { getTableName, is, SQL, sql, type AnyColumn } from "drizzle-orm";
import {
  getTableConfig,
  SQLiteSyncDialect,
  type SQLiteColumn,
  type SQLiteTable,
} from "drizzle-orm/sqlite-core";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { DatabaseApi, PluginDatabase } from "../bb-only/tables.js";
import { tablePrefix } from "./table-names.js";

type Connection = BetterSQLite3Database<Record<string, unknown>>;
type Config = ReturnType<typeof getTableConfig>;

export interface TablesOptions {
  readonly pluginId: string;
  readonly database: Connection;
  /** Tables that bb made before the plugin took them over. They keep their name. */
  readonly adopted?: readonly string[];
  /** Throws once the plugin has stopped. */
  assertLive(): void;
}

const dialect = new SQLiteSyncDialect();
const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const list = (columns: readonly { name: string }[]) =>
  "(" + columns.map(({ name }) => quoted(name)).join(", ") + ")";
const rendered = (value: SQL) =>
  dialect.sqlToQuery(value.inlineParams(), "indexes").sql;

function defaultOf(column: SQLiteColumn): string {
  if (column.default === undefined) return "";
  const value = is(column.default, SQL)
    ? column.default
    : sql`${column.mapToDriverValue(column.default)}`;
  return " DEFAULT " + rendered(value);
}

function describeColumn(column: SQLiteColumn, { foreignKeys }: Config): string {
  if (column.generated !== undefined)
    throw new Error(
      `"${column.name}" is a generated column, which bb does not support in a plugin's table`,
    );
  const references = foreignKeys.flatMap((key) => {
    const { columns, foreignColumns, foreignTable } = key.reference();
    return columns.length === 1 && columns[0]!.name === column.name
      ? [
          ` REFERENCES ${quoted(getTableName(foreignTable))}${list(foreignColumns)}` +
            (key.onUpdate ? " ON UPDATE " + key.onUpdate.toUpperCase() : "") +
            (key.onDelete ? " ON DELETE " + key.onDelete.toUpperCase() : ""),
        ]
      : [];
  });
  return (
    quoted(column.name) +
    " " +
    column.getSQLType() +
    (column.primary ? " PRIMARY KEY" : "") +
    (column.notNull ? " NOT NULL" : "") +
    (column.isUnique ? " UNIQUE" : "") +
    defaultOf(column) +
    references.join("")
  );
}

function createTable(table: Config): string {
  const lines = [
    ...table.columns.map((column) => describeColumn(column, table)),
    ...table.primaryKeys.map(({ columns }) => "PRIMARY KEY " + list(columns)),
    ...table.uniqueConstraints.map(({ columns }) => "UNIQUE " + list(columns)),
    ...table.checks.map(
      ({ name, value }) =>
        `CONSTRAINT ${quoted(name)} CHECK (${rendered(value)})`,
    ),
  ];
  return `CREATE TABLE ${quoted(table.name)} (\n  ${lines.join(",\n  ")}\n) STRICT`;
}

type IndexConfig = Config["indexes"][number]["config"];
const indexColumns = ({ columns }: IndexConfig) =>
  columns.map((column) => (is(column, SQL) ? null : column.name));
function createIndex(table: Config, index: IndexConfig): string {
  const columns = index.columns.map((column) =>
    is(column, SQL) ? rendered(column) : quoted(column.name),
  );
  return (
    `CREATE ${index.unique ? "UNIQUE " : ""}INDEX ${quoted(index.name)} ON ${quoted(table.name)} (${columns.join(", ")})` +
    (index.where ? " WHERE " + rendered(index.where) : "")
  );
}

/** What would only show up later, when a thread is deleted. */
function checkReferences(table: Config, own: ReadonlySet<string>) {
  for (const key of table.foreignKeys) {
    const { columns, foreignTable } = key.reference();
    const names = columns.map(({ name }) => name).join(", ");
    const target = getTableName(foreignTable);
    if (
      !own.has(target) &&
      key.onDelete !== "cascade" &&
      key.onDelete !== "set null"
    )
      throw new Error(
        `"${table.name}.${names}" would stop bb from deleting rows of "${target}". Add { onDelete: "cascade" } or { onDelete: "set null" } to its reference.`,
      );
    const [first] = columns as readonly AnyColumn[];
    const indexed =
      (first as SQLiteColumn).primary ||
      (first as SQLiteColumn).isUnique ||
      table.primaryKeys.some((it) => it.columns[0]?.name === first!.name) ||
      table.uniqueConstraints.some(
        (it) => it.columns[0]?.name === first!.name,
      ) ||
      table.indexes.some(
        ({ config }) =>
          !config.where && indexColumns(config)[0] === first!.name,
      );
    if (!indexed)
      throw new Error(
        `"${table.name}.${names}" needs an index that starts with it. Without one, deleting a row of "${target}" reads this whole table.`,
      );
  }
}

interface StoredColumn {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: string | null;
  readonly pk: number;
}

function update(database: Connection, table: Config) {
  const all = <T>(statement: string) => database.all<T>(sql.raw(statement));
  const run = (statement: string) => void database.run(sql.raw(statement));
  const stored = all<StoredColumn>(
    `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('${table.name}')`,
  );
  if (!stored.length) run(createTable(table));
  else {
    const byName = new Map(stored.map((column) => [column.name, column]));
    const declared = new Set(table.columns.map(({ name }) => name));
    for (const column of table.columns) {
      const old = byName.get(column.name);
      const where = `"${table.name}.${column.name}"`;
      if (old) {
        if (
          old.type.toLowerCase() !== column.getSQLType().toLowerCase() ||
          (old.pk === 0 && (old.notnull === 1) !== column.notNull)
        )
          throw new Error(
            `${where} changed, and bb keeps a column as it was made. Add a new column instead.`,
          );
        continue;
      }
      if (column.primary || column.isUnique)
        throw new Error(
          `${where} is new, so it cannot be a key. Add a unique index for it.`,
        );
      if (column.notNull && column.default === undefined)
        throw new Error(
          `${where} is new, so it needs a default, or it must allow null.`,
        );
      run(
        `ALTER TABLE ${quoted(table.name)} ADD COLUMN ${describeColumn(column, table)}`,
      );
    }
    for (const { name, notnull, dflt_value: value, pk } of stored)
      if (!declared.has(name) && (pk || (notnull && value === null)))
        throw new Error(
          `"${table.name}.${name}" is required, and this version of the plugin does not know it. Keep the column in its definition.`,
        );
  }
  const indexes = new Map(
    all<{ name: string; unique: number }>(
      `SELECT name, "unique" FROM pragma_index_list('${table.name}')`,
    ).map((index) => [index.name, index.unique === 1]),
  );
  for (const { config } of table.indexes) {
    if (!indexes.has(config.name)) {
      run(createIndex(table, config));
      continue;
    }
    const columns = all<{ name: string | null }>(
      `SELECT name FROM pragma_index_info('${config.name.replaceAll("'", "''")}') ORDER BY seqno`,
    ).map(({ name }) => name);
    if (
      indexes.get(config.name) !== config.unique ||
      columns.join("\n") !== indexColumns(config).join("\n")
    )
      throw new Error(
        `The index "${config.name}" changed. Give the new one another name.`,
      );
  }
}

function writer(
  { pluginId, assertLive }: TablesOptions,
  database: Connection,
  own: ReadonlySet<string>,
): PluginDatabase {
  const read =
    <Args extends unknown[], T>(call: (...args: Args) => T) =>
    (...args: Args) => {
      assertLive();
      return call(...args);
    };
  const write =
    <Table extends SQLiteTable, T>(call: (table: Table) => T) =>
    (table: Table) => {
      assertLive();
      const name = getTableName(table);
      if (!own.has(name))
        throw new Error(
          `The plugin "${pluginId}" cannot write to "${name}". Only the owner of a table writes to it, so call a service of the owner.`,
        );
      return call(table);
    };
  return Object.freeze({
    select: read(database.select.bind(database)),
    selectDistinct: read(database.selectDistinct.bind(database)),
    insert: write(database.insert.bind(database)),
    update: write(database.update.bind(database)),
    delete: write(database.delete.bind(database)),
    transaction: read(<T>(work: (tx: PluginDatabase) => T) =>
      database.transaction(
        (tx) =>
          work(
            writer(
              { pluginId, database, assertLive },
              tx as unknown as Connection,
              own,
            ),
          ),
        { behavior: "immediate" },
      ),
    ),
  }) as PluginDatabase;
}

export function openTables(options: TablesOptions): DatabaseApi {
  const { pluginId, database, adopted = [], assertLive } = options;
  const prefix = tablePrefix(pluginId);
  return {
    open(...tables) {
      assertLive();
      const configs = tables.map(getTableConfig);
      for (const { name } of configs)
        if (
          !name.startsWith(prefix) ||
          !/^[a-z0-9]+(_[a-z0-9]+)*$/.test(name.slice(prefix.length))
        )
          if (!adopted.includes(name))
            throw new Error(
              `"${name}" is not a table of the plugin "${pluginId}". Make it with tablesOf("${pluginId}").`,
            );
      const own = new Set(tables.map((table) => getTableName(table)));
      database.transaction(
        (tx) => {
          for (const config of configs) {
            checkReferences(config, own);
            update(tx as unknown as Connection, config);
          }
        },
        { behavior: "immediate" },
      );
      return writer(options, database, own);
    },
  };
}
