import { expect, it } from "vitest";
import {
  createConnection,
  listInstalledPlugins,
  listPluginSourceInstalls,
  listUserPluginChoices,
  migrate,
} from "../src/index.js";
import {
  dropProviderModelCatalogEmptyReasoningColumn,
  rewindHostMachineKindColumns,
  dropThreadEnvironmentLinksTable,
  rewindPluginSourceInstalls,
} from "./helpers/rewind.js";

const PLUGIN_SOURCE_INSTALLS_MIGRATION_TIMESTAMP = 1796430744417;

it("records bundled installs, including rows written before source columns existed, turns switched defaults and tombstones into user choices, and drops tombstone rows", () => {
  const db = createConnection(":memory:");
  try {
    migrate(db);
    db.$client
      .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
      .run(PLUGIN_SOURCE_INSTALLS_MIGRATION_TIMESTAMP);
    dropProviderModelCatalogEmptyReasoningColumn(db);
    rewindPluginSourceInstalls(db);
    rewindHostMachineKindColumns(db);
    dropThreadEnvironmentLinksTable(db);
    const insert = db.$client.prepare(
      `INSERT INTO plugins
       (id, source, root_dir, version, enabled, enabled_follows_default, removed_at,
        installed_at, updated_at, provenance, catalog_entry_id, catalog_marketplace_name,
        source_kind, source_builtin_name, normalization_version)
       VALUES (?, ?, '/bundled', '1.0.0', ?, ?, ?, 1, 7, ?, ?, ?, ?, ?, 1)`,
    );
    insert.run(
      "following",
      "builtin:following",
      1,
      1,
      null,
      "builtin",
      null,
      null,
      "builtin",
      "following",
    );
    insert.run(
      "switched-off",
      "builtin:switched-off",
      0,
      0,
      null,
      "builtin",
      null,
      null,
      "builtin",
      "switched-off",
    );
    insert.run(
      "from-store",
      "builtin:from-store",
      1,
      0,
      null,
      "catalog",
      "from-store",
      "bb-official",
      "builtin",
      "from-store",
    );
    insert.run(
      "removed",
      "builtin:removed",
      0,
      0,
      5,
      "builtin",
      null,
      null,
      "builtin",
      "removed",
    );
    insert.run(
      "direct",
      "path:/plugins/direct",
      1,
      0,
      null,
      "direct",
      null,
      null,
      "path",
      null,
    );

    db.$client
      .prepare(
        `INSERT INTO plugins
         (id, source, root_dir, version, enabled, enabled_follows_default, removed_at,
          installed_at, updated_at, provenance, source_kind, normalization_version)
         VALUES ('legacy', 'builtin:legacy', '/bundled', '1.0.0', 1, 0, NULL, 1, 7,
                 'direct', 'path', 0)`,
      )
      .run();

    migrate(db);

    expect(
      listInstalledPlugins(db)
        .map((row) => row.id)
        .sort(),
    ).toEqual(["direct", "following", "from-store", "legacy", "switched-off"]);
    expect(
      listPluginSourceInstalls(db).sort((a, b) =>
        a.pluginId.localeCompare(b.pluginId),
      ),
    ).toEqual([
      expect.objectContaining({
        pluginId: "following",
        sourceId: "bb",
        installedBy: "source",
      }),
      expect.objectContaining({
        pluginId: "from-store",
        sourceId: "bb",
        installedBy: "user",
      }),
      expect.objectContaining({
        pluginId: "legacy",
        sourceId: "bb",
        installedBy: "source",
      }),
      expect.objectContaining({
        pluginId: "switched-off",
        sourceId: "bb",
        installedBy: "source",
      }),
    ]);
    expect(
      listUserPluginChoices(db).sort((a, b) =>
        a.pluginId.localeCompare(b.pluginId),
      ),
    ).toEqual([
      { pluginId: "legacy", removedAt: null, enabled: true, updatedAt: 7 },
      { pluginId: "removed", removedAt: 5, enabled: null, updatedAt: 7 },
      {
        pluginId: "switched-off",
        removedAt: null,
        enabled: false,
        updatedAt: 7,
      },
    ]);
  } finally {
    db.$client.close();
  }
});
