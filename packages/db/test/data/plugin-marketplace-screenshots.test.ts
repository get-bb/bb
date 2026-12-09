import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPluginMarketplaceScreenshot,
  listPluginMarketplaceScreenshots,
  replacePluginMarketplaceScreenshots,
  upsertPluginMarketplace,
  type UpsertPluginMarketplaceScreenshotInput,
} from "../../src/data/plugin-marketplaces.js";
import type { DbConnection } from "../../src/index.js";
import { createMigratedConnection } from "../../src/testing.js";

const MARKETPLACE = "acme-plugins";

function screenshot(
  entryId: string,
  position: number,
  content: string,
): UpsertPluginMarketplaceScreenshotInput {
  return {
    marketplaceName: MARKETPLACE,
    entryId,
    position,
    sourceUrl: `./screenshots/${entryId}/${position}.png`,
    contentType: "image/png",
    contentHash: `hash-${content}`,
    bytes: Buffer.from(content),
  };
}

function storedKeys(db: DbConnection): string[] {
  return listPluginMarketplaceScreenshots(db, MARKETPLACE).map(
    (row) => `${row.entryId}/${row.position}`,
  );
}

describe("replacePluginMarketplaceScreenshots", () => {
  let db: DbConnection;

  beforeEach(() => {
    db = createMigratedConnection();
    upsertPluginMarketplace(db, {
      name: MARKETPLACE,
      sourceKind: "git",
      manifestUrl: "https://git.acme.test/plugins.git",
      sourceGitRef: "main",
      sourceGitSubdirectory: null,
      sourceGitCommit: null,
      manifestJson: "{}",
      statsJson: null,
      etag: null,
      lastModified: null,
      lastSuccessfulRefreshAt: null,
      lastAttemptedRefreshAt: null,
      lastError: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    db.$client.close();
  });

  it("writes only the screenshots that changed, and drops the ones no longer listed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    replacePluginMarketplaceScreenshots(db, MARKETPLACE, [
      screenshot("notes", 0, "board"),
      screenshot("notes", 1, "editor"),
      screenshot("tasks", 0, "list"),
    ]);
    expect(storedKeys(db)).toEqual(["notes/0", "notes/1", "tasks/0"]);

    vi.setSystemTime(2_000);
    replacePluginMarketplaceScreenshots(db, MARKETPLACE, [
      screenshot("notes", 0, "board"),
      screenshot("notes", 1, "editor-v2"),
      screenshot("tasks", 1, "detail"),
    ]);

    expect(storedKeys(db)).toEqual(["notes/0", "notes/1", "tasks/1"]);
    const unchanged = getPluginMarketplaceScreenshot(db, MARKETPLACE, "notes", 0);
    expect(unchanged?.updatedAt).toBe(1_000);
    expect(unchanged?.bytes.toString()).toBe("board");
    const changed = getPluginMarketplaceScreenshot(db, MARKETPLACE, "notes", 1);
    expect(changed?.updatedAt).toBe(2_000);
    expect(changed?.contentHash).toBe("hash-editor-v2");
    expect(changed?.bytes.toString()).toBe("editor-v2");
    expect(
      getPluginMarketplaceScreenshot(db, MARKETPLACE, "tasks", 1)?.updatedAt,
    ).toBe(2_000);
    expect(
      getPluginMarketplaceScreenshot(db, MARKETPLACE, "tasks", 0),
    ).toBeUndefined();
  });

  it("rewrites a screenshot whose source or type changed under the same bytes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    replacePluginMarketplaceScreenshots(db, MARKETPLACE, [
      screenshot("notes", 0, "board"),
    ]);

    vi.setSystemTime(2_000);
    replacePluginMarketplaceScreenshots(db, MARKETPLACE, [
      {
        ...screenshot("notes", 0, "board"),
        sourceUrl: "./screenshots/notes/renamed.png",
      },
    ]);

    const stored = getPluginMarketplaceScreenshot(db, MARKETPLACE, "notes", 0);
    expect(stored?.sourceUrl).toBe("./screenshots/notes/renamed.png");
    expect(stored?.updatedAt).toBe(2_000);
  });

  it("leaves another marketplace's screenshots alone", () => {
    upsertPluginMarketplace(db, {
      name: "other",
      sourceKind: "path",
      manifestUrl: "file:///other",
      sourceGitRef: null,
      sourceGitSubdirectory: null,
      sourceGitCommit: null,
      manifestJson: "{}",
      statsJson: null,
      etag: null,
      lastModified: null,
      lastSuccessfulRefreshAt: null,
      lastAttemptedRefreshAt: null,
      lastError: null,
    });
    replacePluginMarketplaceScreenshots(db, "other", [
      { ...screenshot("notes", 0, "board"), marketplaceName: "other" },
    ]);
    replacePluginMarketplaceScreenshots(db, MARKETPLACE, [
      screenshot("notes", 0, "board"),
    ]);

    replacePluginMarketplaceScreenshots(db, MARKETPLACE, []);

    expect(storedKeys(db)).toEqual([]);
    expect(
      listPluginMarketplaceScreenshots(db, "other").map((row) => row.entryId),
    ).toEqual(["notes"]);
  });
});
