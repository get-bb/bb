import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  createConnection,
  getUserPluginChoice,
  migrate,
  recordUserPluginEnabledChoice,
  recordUserPluginRemoval,
  type DbConnection,
} from "../src/index.js";

const PLUGIN_ID = "bb--mcp-gateway";
const migrationSql = readFileSync(
  new URL("../drizzle/0186_mcp_connections_plugin_choice.sql", import.meta.url),
  "utf8",
);

function setEarlyAdopter(db: DbConnection, value: boolean): void {
  db.$client
    .prepare(
      "INSERT INTO app_settings_values (key, value, updated_at) VALUES ('earlyAdopter', ?, 1)",
    )
    .run(String(value));
}

function setExperiment(db: DbConnection, value: boolean): void {
  db.$client
    .prepare(
      "INSERT INTO system_experiments (key, value, updated_at) VALUES ('mcpGateway', ?, 1)",
    )
    .run(value ? 1 : 0);
}

it.each<[string, (db: DbConnection) => void, boolean | undefined]>([
  ["an early adopter", (db) => setEarlyAdopter(db, true), true],
  ["the experiment on by hand", (db) => setExperiment(db, true), true],
  [
    "the experiment on by hand by someone who left early adopter",
    (db) => {
      setEarlyAdopter(db, false);
      setExperiment(db, true);
    },
    true,
  ],
  [
    "an early adopter who switched the experiment off",
    (db) => {
      setEarlyAdopter(db, true);
      setExperiment(db, false);
    },
    undefined,
  ],
  ["the experiment off by hand", (db) => setExperiment(db, false), undefined],
  ["neither", (db) => setEarlyAdopter(db, false), undefined],
  ["a fresh install", () => undefined, undefined],
  [
    "an early adopter who disabled the plugin",
    (db) => {
      setEarlyAdopter(db, true);
      recordUserPluginEnabledChoice(db, PLUGIN_ID, false, 5);
    },
    false,
  ],
])(
  "keeps the MCP connections plugin as it was for %s",
  (_label, prepare, expected) => {
    const db = createConnection(":memory:");
    try {
      migrate(db);
      prepare(db);
      db.$client.exec(migrationSql);
      expect(getUserPluginChoice(db, PLUGIN_ID)?.enabled).toBe(expected);
    } finally {
      db.$client.close();
    }
  },
);

it("does not bring back a removed plugin, and does not run again on the next start", () => {
  const db = createConnection(":memory:");
  try {
    migrate(db);
    setEarlyAdopter(db, true);
    recordUserPluginRemoval(db, PLUGIN_ID, 5);
    db.$client.exec(migrationSql);
    expect(getUserPluginChoice(db, PLUGIN_ID)).toMatchObject({
      removedAt: 5,
      enabled: null,
    });

    db.$client.exec("DELETE FROM user_plugin_choices");
    migrate(db);
    expect(getUserPluginChoice(db, PLUGIN_ID)).toBeUndefined();
  } finally {
    db.$client.close();
  }
});
