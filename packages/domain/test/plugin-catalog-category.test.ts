import { describe, expect, it } from "vitest";
import {
  pluginCatalogCategoryIdSchema,
  pluginMarketplaceCategorySchema,
  pluginMarketplaceCollectionIdSchema,
  pluginMarketplaceCollectionPluginIdSchema,
  pluginMarketplaceCollectionSchema,
} from "../src/plugin-catalog-category.js";

describe("plugin catalog categories", () => {
  it("accepts marketplace-defined category and collection IDs", () => {
    expect(pluginCatalogCategoryIdSchema.parse("acme-tools")).toBe(
      "acme-tools",
    );
    expect(pluginCatalogCategoryIdSchema.safeParse("Acme tools").success).toBe(
      false,
    );
    expect(pluginMarketplaceCollectionIdSchema.parse("featured")).toBe(
      "featured",
    );
    expect(pluginMarketplaceCollectionPluginIdSchema.parse("acme-one")).toBe(
      "acme-one",
    );
    expect(
      pluginMarketplaceCategorySchema.parse({
        id: "acme-tools",
        displayName: "Acme tools",
        description: "Tools from Acme.",
        futureField: true,
      }),
    ).toEqual({
      id: "acme-tools",
      displayName: "Acme tools",
      description: "Tools from Acme.",
    });
    expect(
      pluginMarketplaceCollectionSchema.parse({
        id: "featured",
        displayName: "Featured",
        pluginIds: ["acme-one"],
        futureField: true,
      }),
    ).toEqual({
      id: "featured",
      displayName: "Featured",
      pluginIds: ["acme-one"],
    });
    expect(
      pluginMarketplaceCollectionSchema.safeParse({
        id: "featured",
        displayName: "Featured",
        pluginIds: ["acme-one", "acme-one"],
      }).success,
    ).toBe(false);
  });
});
