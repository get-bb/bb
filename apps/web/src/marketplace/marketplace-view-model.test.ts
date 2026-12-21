import { describe, expect, it } from "vitest";

import {
  MARKETPLACE_STATS_FIXTURE,
  MARKETPLACE_V2_FIXTURE,
} from "./marketplace-v2.fixture.js";
import {
  filterMarketplaceCategory,
  formatInstalls,
  filterMarketplaceEntries,
  marketplaceAuthorEntries,
  marketplaceCategoryOptions,
  marketplaceRepositoryUrl,
  marketplaceShelves,
  moreInMarketplaceCategory,
  parseMarketplaceCategory,
  sortMarketplaceEntries,
} from "./marketplace-view-model.js";

describe("public marketplace view model", () => {
  it("keeps accent and case ties stable without install counts", () => {
    const first = MARKETPLACE_V2_FIXTURE.plugins[0];
    if (first === undefined) throw new Error("The fixture needs a plugin");
    const entries = ["Zulu", "Éclair", "beta", "eclair"].map((displayName) => ({
      ...first,
      displayName,
    }));
    expect(
      sortMarketplaceEntries(entries, "most-installed", null).map(
        (entry) => entry.displayName,
      ),
    ).toEqual(["beta", "Éclair", "eclair", "Zulu"]);
  });

  it("formats both small and compact install counts", () => {
    expect([75, 1250, 3000000].map(formatInstalls)).toEqual([
      "75",
      "1.3K",
      "3M",
    ]);
  });

  it("orders collections, document categories, and More plugins", () => {
    const shelves = marketplaceShelves(MARKETPLACE_V2_FIXTURE);
    expect(shelves.map((shelf) => shelf.label)).toEqual([
      "New & notable",
      "Thread Content",
      "Code & Reviews",
      "More plugins",
    ]);
    expect(shelves[0]?.entries.map((entry) => entry.id)).toEqual([
      "review-companion",
      "prompt-library",
    ]);
    expect(shelves.at(-1)?.entries.map((entry) => entry.id)).toEqual([
      "orphan-tool",
    ]);
  });

  it("sorts undated and uncounted entries last", () => {
    expect(
      sortMarketplaceEntries(
        MARKETPLACE_V2_FIXTURE.plugins,
        "recently-added",
        MARKETPLACE_STATS_FIXTURE,
      ).map((entry) => entry.id),
    ).toEqual([
      "review-companion",
      "prompt-library",
      "orphan-tool",
      "review-notes",
    ]);
    expect(
      sortMarketplaceEntries(
        MARKETPLACE_V2_FIXTURE.plugins,
        "most-installed",
        MARKETPLACE_STATS_FIXTURE,
      ).map((entry) => entry.id),
    ).toEqual([
      "prompt-library",
      "orphan-tool",
      "review-companion",
      "review-notes",
    ]);
  });

  it("sorts published dates by their actual time", () => {
    const first = MARKETPLACE_V2_FIXTURE.plugins[0];
    const second = MARKETPLACE_V2_FIXTURE.plugins[1];
    if (first === undefined || second === undefined) {
      throw new Error("The fixture needs two plugins");
    }
    expect(
      sortMarketplaceEntries(
        [
          { ...first, publishedAt: "2026-08-20T12:00:00+02:00" },
          { ...second, publishedAt: "2026-08-20T11:00:00Z" },
        ],
        "recently-added",
        MARKETPLACE_STATS_FIXTURE,
      ).map((entry) => entry.id),
    ).toEqual([second.id, first.id]);
  });

  it("searches copy and filters one category", () => {
    expect(
      filterMarketplaceEntries(
        MARKETPLACE_V2_FIXTURE,
        MARKETPLACE_V2_FIXTURE.plugins,
        "Code & Reviews",
      ).map((entry) => entry.id),
    ).toEqual(["review-companion", "review-notes"]);
    expect(
      filterMarketplaceCategory(
        MARKETPLACE_V2_FIXTURE,
        MARKETPLACE_V2_FIXTURE.plugins,
        "uncategorized",
      ).map((entry) => entry.id),
    ).toEqual(["orphan-tool"]);
    expect(
      filterMarketplaceCategory(
        MARKETPLACE_V2_FIXTURE,
        MARKETPLACE_V2_FIXTURE.plugins,
        undefined,
      ),
    ).toHaveLength(4);
  });

  it("adds category counts in document order", () => {
    expect(
      marketplaceCategoryOptions(
        MARKETPLACE_V2_FIXTURE,
        MARKETPLACE_V2_FIXTURE.plugins,
      ),
    ).toEqual([
      { id: "thread-content", label: "Thread Content", count: 1 },
      { id: "code-and-reviews", label: "Code & Reviews", count: 2 },
      { id: "uncategorized", label: "More plugins", count: 1 },
    ]);
  });

  it("keeps the first valid category parameter and finds an author", () => {
    expect(
      parseMarketplaceCategory([
        "Bad Category",
        "code-and-reviews",
        "thread-content",
      ]),
    ).toBe("code-and-reviews");
    expect(parseMarketplaceCategory("thread-content")).toBe("thread-content");
    expect(parseMarketplaceCategory(undefined)).toBeUndefined();
    expect(parseMarketplaceCategory("Bad Category")).toBeUndefined();
    expect(
      marketplaceAuthorEntries(MARKETPLACE_V2_FIXTURE, "ACME-TOOLS").map(
        (entry) => entry.id,
      ),
    ).toEqual(["review-companion", "review-notes"]);
    expect(marketplaceAuthorEntries(MARKETPLACE_V2_FIXTURE, "missing")).toEqual(
      [],
    );
  });

  it("builds the source repository link", () => {
    const npmEntry = MARKETPLACE_V2_FIXTURE.plugins[0];
    const gitEntry = MARKETPLACE_V2_FIXTURE.plugins[1];
    if (npmEntry === undefined || gitEntry === undefined) {
      throw new Error("The fixture needs two plugins");
    }
    expect(marketplaceRepositoryUrl(npmEntry)).toBe(
      "https://www.npmjs.com/package/@get-bb/plugin-prompt-library",
    );
    expect(
      marketplaceRepositoryUrl({
        ...npmEntry,
        source: {
          npm: {
            package: "custom-tool",
            registry: "https://npm.example.com/",
          },
        },
      }),
    ).toBe("https://npm.example.com/custom-tool");
    expect(marketplaceRepositoryUrl(gitEntry)).toBe(
      "https://github.com/acme/bb-plugins",
    );
    expect(
      marketplaceRepositoryUrl({
        ...npmEntry,
        source: { bundled: { plugin: "docs" } },
      }),
    ).toBe("https://github.com/get-bb/bb/tree/main/plugins/docs");
  });

  it("orders category recommendations by install count", () => {
    const current = MARKETPLACE_V2_FIXTURE.plugins[1];
    const prompt = MARKETPLACE_V2_FIXTURE.plugins[0];
    if (current === undefined || prompt === undefined) {
      throw new Error("The fixture needs two plugins");
    }
    const manifest = {
      ...MARKETPLACE_V2_FIXTURE,
      plugins: [
        current,
        { ...prompt, category: "code-and-reviews" },
        ...MARKETPLACE_V2_FIXTURE.plugins.slice(2),
      ],
    };
    expect(
      moreInMarketplaceCategory(
        manifest,
        current,
        MARKETPLACE_STATS_FIXTURE,
      ).map((entry) => entry.id),
    ).toEqual(["prompt-library", "review-notes"]);
  });
});
