import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replacePluginMarketplaceIcons, upsertPluginMarketplace } from "@bb/db";
import { createMigratedConnection } from "@bb/db/testing";
import { expect, it } from "vitest";
import { createPluginCatalogService } from "../../../src/services/plugin-catalog/plugin-catalog-service.js";

it("searches installed state and marketplace icons with a fixed query budget", async () => {
  const queries = { plugins: 0, plugin_marketplace_icons: 0 };
  const db = createMigratedConnection({
    queryPlanObserver: () => ({
      observeFirstExecution(sql) {
        if (/^select\b.*\bfrom "plugins"/is.test(sql)) queries.plugins++;
        if (/^select\b.*\bfrom "plugin_marketplace_icons"/is.test(sql)) {
          queries.plugin_marketplace_icons++;
        }
      },
    }),
  });
  const dataDir = await mkdtemp(join(tmpdir(), "bb-catalog-query-budget-"));
  const unexpectedCall = async (): Promise<never> => {
    throw new Error("search must use the local catalog");
  };
  try {
    const catalog = createPluginCatalogService({
      db,
      appVersion: "1.0.0",
      dataDir,
      marketplaceUrl: "https://catalog-fixture.test/marketplace.json",
      fetch: unexpectedCall,
      plugins: {
        installOfficialPlugin: unexpectedCall,
        installCatalogPlugin: unexpectedCall,
        resolveCatalogNpmSource: unexpectedCall,
      },
    });
    for (const name of ["sample-svg", "sample-png"]) {
      const manifestUrl = `https://${name}.test/marketplace.json`;
      upsertPluginMarketplace(db, {
        name,
        sourceKind: "https",
        manifestUrl,
        sourceGitRef: null,
        sourceGitSubdirectory: null,
        sourceGitCommit: null,
        manifestJson: JSON.stringify({
          schemaVersion: 1,
          name,
          displayName: name,
          plugins: Array.from({ length: 4 }, (_, index) => ({
            id: `budget-${index}`,
            displayName: `Budget fixture ${index}`,
            description: "A catalog fixture.",
            icon: { url: `./icon.${name === "sample-svg" ? "svg" : "png"}` },
            author: { name },
            source: {
              git: {
                url: `https://github.com/${name}/fixture-${index}.git`,
                ref: "v1.0.0",
              },
            },
          })),
        }),
        statsJson: null,
        etag: null,
        lastModified: null,
        lastSuccessfulRefreshAt: null,
        lastAttemptedRefreshAt: null,
        lastError: null,
      });
      replacePluginMarketplaceIcons(db, name, [
        {
          marketplaceName: name,
          entryId: "budget-0",
          sourceUrl: `https://${name}.test/icon`,
          contentType: name === "sample-svg" ? "image/svg+xml" : "image/png",
          etag: null,
          contentHash: name,
          bytes: Buffer.from(name),
        },
      ]);
    }

    const results = await catalog.search("budget fixture");
    expect(results).toHaveLength(8);
    expect(results.filter(({ entryId }) => entryId === "budget-0")).toEqual([
      expect.objectContaining({
        iconUrl:
          "/api/v1/plugin-catalog/icons/sample-png/budget-0?h=sample-png",
        iconTinted: false,
      }),
      expect.objectContaining({
        iconUrl:
          "/api/v1/plugin-catalog/icons/sample-svg/budget-0?h=sample-svg",
        iconTinted: true,
      }),
    ]);
    expect(queries).toEqual({ plugins: 1, plugin_marketplace_icons: 1 });
  } finally {
    db.$client.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
