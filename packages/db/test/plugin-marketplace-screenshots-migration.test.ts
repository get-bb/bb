import { describe, expect, it } from "vitest";
import { createConnection, migrate, type DbConnection } from "../src/index.js";
import { rewindPluginMarketplaceScreenshots } from "./helpers/rewind.js";

function insertMarketplace(
  db: DbConnection,
  name: string,
  sourceKind: string,
  sourceGitCommit: string | null,
): void {
  db.$client
    .prepare(
      `INSERT INTO plugin_marketplaces (
        name, source_kind, manifest_url, source_git_ref, source_git_subdirectory,
        source_git_commit, manifest_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '{}', 1000, 1000)`,
    )
    .run(
      name,
      sourceKind,
      sourceKind === "https"
        ? "https://acme.test/marketplace.json"
        : "https://git.acme.test/plugins.git",
      sourceKind === "git" ? "main" : null,
      null,
      sourceGitCommit,
    );
}

function cachedCommits(db: DbConnection): Record<string, string | null> {
  return Object.fromEntries(
    db.$client
      .prepare<[], { name: string; cached: string | null }>(
        "SELECT name, source_git_commit AS cached FROM plugin_marketplaces ORDER BY name",
      )
      .all()
      .map((row) => [row.name, row.cached]),
  );
}

describe("plugin marketplace screenshots migration", () => {
  it("forgets each git marketplace's cached commit so its next refresh reads the screenshots", () => {
    const db = createConnection(":memory:");
    migrate(db);
    rewindPluginMarketplaceScreenshots(db);
    insertMarketplace(
      db,
      "acme-git",
      "git",
      "0123456789abcdef0123456789abcdef01234567",
    );
    insertMarketplace(db, "acme-https", "https", null);
    try {
      migrate(db);
      expect(cachedCommits(db)).toEqual({
        "acme-git": null,
        "acme-https": null,
      });
      expect(
        db.$client
          .prepare("SELECT count(*) AS n FROM plugin_marketplace_screenshots")
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      db.$client.close();
    }
  });
});
