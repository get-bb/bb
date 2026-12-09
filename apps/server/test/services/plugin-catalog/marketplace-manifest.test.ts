import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  catalogRangeForInstalledSource,
  entryOverview,
  entryScreenshotUrls,
  resolveEntryScreenshots,
  entryRepositoryUrl,
  entrySourceDisplay,
  marketplaceEntryCategory,
  marketplaceEntryCollections,
  marketplaceCollections,
  parseMarketplaceManifest,
  resolveEntryIcon,
  resolvedEntrySource,
  type MarketplaceEntry,
} from "../../../src/services/plugin-catalog/marketplace-manifest.js";

const MANIFEST_URL = "https://getbb.app/marketplace/v1/marketplace.json";
const MANIFEST_V2_URL = "https://getbb.app/marketplace/v2/marketplace.json";

const publishedSchemaShape = z.object({
  $defs: z.object({
    gitRangeSource: z.object({
      properties: z.object({
        git: z.object({
          properties: z.object({
            tagPrefix: z.object({ pattern: z.string() }),
          }),
        }),
      }),
    }),
  }),
});

const publishedTagPrefixPattern = new RegExp(
  publishedSchemaShape.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../web/public/schemas/marketplace.schema.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  ).$defs.gitRangeSource.properties.git.properties.tagPrefix.pattern,
  "u",
);

function entry(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "widgets",
    displayName: "Acme Widgets",
    description: "Widgets for threads.",
    icon: "Zap",
    author: { name: "Acme" },
    source: {
      git: { url: "https://github.com/acme/plugins.git", ref: "v1.0.0" },
    },
    ...overrides,
  };
}

function manifest(plugins: unknown[]): unknown {
  return {
    schemaVersion: 1,
    name: "bb-community",
    displayName: "BB Community",
    plugins,
  };
}

function manifestV2(
  plugins: unknown[],
  overrides: Record<string, unknown> = {},
): unknown {
  return {
    schemaVersion: 2,
    name: "bb-community",
    displayName: "BB Community",
    plugins,
    ...overrides,
  };
}

function parse(plugins: unknown[]) {
  return parseMarketplaceManifest(manifest(plugins), "manifest");
}

function firstEntry(plugins: unknown[]): MarketplaceEntry {
  const parsed = parse(plugins).plugins[0];
  if (parsed === undefined) throw new Error("entry missing");
  return parsed;
}

describe("marketplace manifest schema", () => {
  it("parses a fully populated v1 fixture without changes", () => {
    const fixture = manifest([
      entry({
        icon: { url: "./icons/widgets.svg" },
        tags: ["interface", "threads"],
        author: {
          name: "Acme",
          github: "acme-co",
          url: "https://acme.example",
        },
      }),
    ]);
    expect(parseMarketplaceManifest(fixture, "manifest")).toEqual(fixture);
  });

  it("rejects a schemaVersion it does not implement", () => {
    expect(() =>
      parseMarketplaceManifest(
        { ...(manifest([entry()]) as object), schemaVersion: 3 },
        "manifest",
      ),
    ).toThrow(/unknown schemaVersion 3/);
  });

  describe("version 2", () => {
    it("parses all discovery fields", () => {
      const parsed = parseMarketplaceManifest(
        manifestV2(
          [
            entry({
              category: "thread-content",
              screenshots: ["./screenshots/widgets/widgets.png"],
              publishedAt: "2026-08-20T11:47:04-07:00",
              updatedAt: "2026-08-27T16:12:00Z",
            }),
          ],
          {
            categories: [
              {
                id: "thread-content",
                displayName: "Document thread tools",
                description: "Tools for an open thread.",
              },
            ],
            collections: [
              {
                id: "new-and-notable",
                displayName: "New & notable",
                pluginIds: ["missing-plugin", "widgets"],
              },
            ],
          },
        ),
        "manifest",
      );
      const parsedEntry = parsed.plugins[0];
      if (parsedEntry === undefined) throw new Error("entry missing");
      expect(marketplaceEntryCategory(parsed, parsedEntry)).toMatchObject({
        id: "thread-content",
        displayName: "Document thread tools",
      });
      expect(marketplaceEntryCollections(parsed, parsedEntry.id)).toEqual([
        { id: "new-and-notable", rank: 0 },
      ]);
      expect(marketplaceEntryCollections(parsed, "missing-plugin")).toEqual([]);
      expect(marketplaceCollections(parsed)).toEqual([
        {
          id: "new-and-notable",
          displayName: "New & notable",
          pluginIds: ["widgets"],
        },
      ]);
      expect(
        entryScreenshotUrls(parsedEntry, {
          kind: "url",
          manifestUrl: MANIFEST_V2_URL,
        }),
      ).toEqual([
        "https://getbb.app/marketplace/v2/screenshots/widgets/widgets.png",
      ]);
    });

    it("keeps an overview text at the cap and drops a longer one with a warning", () => {
      const warnings: string[] = [];
      const atCap = `${"é".repeat(4000)}\n`;
      const parsed = parseMarketplaceManifest(
        manifestV2([
          entry({ overview: atCap }),
          entry({ id: "long", overview: `${"a".repeat(4001)}\n` }),
        ]),
        "manifest",
      );
      const [capped, long] = parsed.plugins;
      if (capped === undefined || long === undefined) {
        throw new Error("entries missing");
      }
      expect(entryOverview(capped, (message) => warnings.push(message))).toBe(
        atCap,
      );
      expect(entryOverview(long, (message) => warnings.push(message))).toBe(
        undefined,
      );
      expect(warnings).toEqual([
        expect.stringContaining('entry "long" overview text was skipped'),
      ]);
    });

    it("accepts omitted discovery fields and ignores unknown keys", () => {
      const parsed = parseMarketplaceManifest(
        manifestV2(
          [
            entry({
              futureEntryField: true,
              icon: { url: "./icons/widgets.svg", futureIconField: true },
              author: { name: "Acme", futureAuthorField: true },
            }),
          ],
          { futureManifestField: true },
        ),
        "manifest",
      );
      expect(parsed).not.toHaveProperty("futureManifestField");
      expect(parsed).not.toHaveProperty("categories");
      expect(parsed).not.toHaveProperty("collections");
      expect(parsed.plugins[0]).not.toHaveProperty("futureEntryField");
      expect(parsed.plugins[0]?.icon).toEqual({ url: "./icons/widgets.svg" });
      expect(parsed.plugins[0]?.author).toEqual({ name: "Acme" });
    });

    it("skips an invalid semver entry with a warning", () => {
      const warnings: string[] = [];
      const parsed = parseMarketplaceManifest(
        manifestV2([
          entry({
            id: "invalid-range",
            source: {
              npm: { package: "bb-plugin-invalid", range: "not-semver" },
            },
          }),
          entry(),
        ]),
        "manifest",
        (message) => warnings.push(message),
      );

      expect(parsed.plugins.map((plugin) => plugin.id)).toEqual(["widgets"]);
      expect(warnings).toEqual([
        expect.stringContaining('entry "invalid-range" was skipped'),
      ]);
    });

    it("serves a git or path marketplace's relative screenshot from the stored copy", () => {
      const warnings: string[] = [];
      const parsed = parseMarketplaceManifest(
        manifestV2([
          entry({
            screenshots: [
              "./screenshots/widgets/widgets.png",
              "./screenshots/widgets/settings.png",
              "https://example.com/widgets/remote.png",
            ],
          }),
        ]),
        "manifest",
      );
      const parsedEntry = parsed.plugins[0];
      if (parsedEntry === undefined) throw new Error("entry missing");
      const base = {
        kind: "dir",
        root: "/tmp/marketplace",
        marketplaceName: "acme",
      } as const;

      expect(resolveEntryScreenshots(parsedEntry, base)).toEqual([
        {
          kind: "local",
          position: 0,
          path: join(
            "/tmp/marketplace",
            "screenshots",
            "widgets",
            "widgets.png",
          ),
          relativePath: "screenshots/widgets/widgets.png",
        },
        {
          kind: "local",
          position: 1,
          path: join(
            "/tmp/marketplace",
            "screenshots",
            "widgets",
            "settings.png",
          ),
          relativePath: "screenshots/widgets/settings.png",
        },
        {
          kind: "remote",
          position: 2,
          url: "https://example.com/widgets/remote.png",
        },
      ]);

      expect(
        entryScreenshotUrls(parsedEntry, base, (message) =>
          warnings.push(message),
        ),
      ).toEqual(["https://example.com/widgets/remote.png"]);
      expect(warnings).toEqual([
        expect.stringContaining("is not stored yet"),
        expect.stringContaining("is not stored yet"),
      ]);

      expect(
        entryScreenshotUrls(
          parsedEntry,
          base,
          undefined,
          new Map([[1, { contentHash: "abc123" }]]),
        ),
      ).toEqual([
        "/api/v1/plugin-catalog/screenshots/acme/widgets/1?h=abc123",
        "https://example.com/widgets/remote.png",
      ]);
    });
    it("rejects a relative screenshot that leaves the marketplace", () => {
      const parsed = parseMarketplaceManifest(
        manifestV2([entry({ screenshots: ["./screenshots/widgets/a.png"] })]),
        "manifest",
      );
      const parsedEntry = parsed.plugins[0];
      if (parsedEntry === undefined) throw new Error("entry missing");

      expect(() =>
        resolveEntryScreenshots(
          { ...parsedEntry, screenshots: ["./screenshots/x/..%2F..%2Fetc"] },
          { kind: "dir", root: "/tmp/marketplace", marketplaceName: "acme" },
        ),
      ).toThrow();
    });
  });

  it("rejects unknown fields anywhere in the document", () => {
    expect(() => parse([entry({ category: "Interface" })])).toThrow(
      /unrecognized key/iu,
    );
    expect(() =>
      parseMarketplaceManifest(
        { ...(manifest([entry()]) as object), extra: true },
        "manifest",
      ),
    ).toThrow(/unrecognized key/iu);
  });

  it("rejects duplicate entry ids", () => {
    expect(() => parse([entry(), entry()])).toThrow(
      /duplicate plugin id "widgets"/,
    );
  });

  it("rejects ids that are not lowercase kebab", () => {
    expect(() => parse([entry({ id: "Widgets" })])).toThrow();
    expect(() => parse([entry({ id: "-widgets" })])).toThrow();
  });

  describe("icons", () => {
    it("accepts a host icon name, https URL, or relative URL", () => {
      expect(() => parse([entry({ icon: "ZoomIn" })])).not.toThrow();
      expect(() =>
        parse([entry({ icon: { url: "https://cdn.example/icon.png" } })]),
      ).not.toThrow();
      expect(() =>
        parse([entry({ icon: { url: "./icons/widgets.webp" } })]),
      ).not.toThrow();
    });

    it("rejects http URLs and unsupported formats", () => {
      expect(() =>
        parse([entry({ icon: { url: "http://cdn.example/icon.png" } })]),
      ).toThrow(/https/);
      expect(() =>
        parse([entry({ icon: { url: "https://cdn.example/icon.gif" } })]),
      ).toThrow(/\.svg/);
      expect(() => parse([entry({ icon: "./icons/widgets.svg" })])).toThrow();
    });

    it("resolves a relative URL against the manifest URL", () => {
      expect(
        resolveEntryIcon(
          firstEntry([entry({ icon: { url: "./icons/widgets.svg" } })]),
          { kind: "url", manifestUrl: MANIFEST_URL },
        ),
      ).toEqual({
        kind: "remote",
        url: "https://getbb.app/marketplace/v1/icons/widgets.svg",
      });
      expect(
        resolveEntryIcon(firstEntry([entry()]), {
          kind: "url",
          manifestUrl: MANIFEST_URL,
        }),
      ).toBe(null);
    });

    it("reads a relative URL beside the manifest for a local marketplace", () => {
      expect(
        resolveEntryIcon(
          firstEntry([entry({ icon: { url: "./icons/widgets.svg" } })]),
          { kind: "dir", root: "/checkout", marketplaceName: "acme" },
        ),
      ).toEqual({
        kind: "local",
        path: join("/checkout", "icons", "widgets.svg"),
        relativePath: "icons/widgets.svg",
      });
      expect(
        resolveEntryIcon(
          firstEntry([
            entry({ icon: { url: "https://cdn.example/widgets.svg" } }),
          ]),
          { kind: "dir", root: "/checkout", marketplaceName: "acme" },
        ),
      ).toEqual({ kind: "remote", url: "https://cdn.example/widgets.svg" });
    });
  });

  describe("tags", () => {
    it("rejects more than ten tags, long tags, and non-kebab tags", () => {
      expect(() =>
        parse([entry({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })]),
      ).toThrow();
      expect(() => parse([entry({ tags: ["a".repeat(33)] })])).toThrow();
      expect(() => parse([entry({ tags: ["Interface"] })])).toThrow();
      expect(() => parse([entry({ tags: ["two--dashes"] })])).toThrow();
    });
  });

  describe("author", () => {
    it("requires a name and validates github and url", () => {
      expect(() => parse([entry({ author: {} })])).toThrow();
      expect(() =>
        parse([entry({ author: { name: "Acme", github: "not a login" } })]),
      ).toThrow();
      expect(() =>
        parse([
          entry({ author: { name: "Acme", url: "http://acme.example" } }),
        ]),
      ).toThrow(/https/);
      expect(() =>
        parse([entry({ author: { name: "Acme", email: "a@b.test" } })]),
      ).toThrow(/unrecognized key/iu);
    });
  });

  describe("sources", () => {
    it("rejects npm package names the install pipeline cannot parse", () => {
      for (const packageName of ["../plugin", "name@version", "--registry"]) {
        expect(() =>
          parse([
            entry({
              source: { npm: { package: packageName, range: "^1.0.0" } },
            }),
          ]),
        ).toThrow(/npm package|ambiguous/);
      }
    });

    it("rejects an npm entry that sets both range and tag", () => {
      expect(() =>
        parse([
          entry({
            source: {
              npm: {
                package: "bb-plugin-widgets",
                range: "^1.0.0",
                tag: "beta",
              },
            },
          }),
        ]),
      ).toThrow(/mutually exclusive/);
    });

    it("rejects a git subdir that escapes the repository", () => {
      for (const subdir of ["../evil", "/abs/path", "plugins/../../evil"]) {
        expect(() =>
          parse([
            entry({
              source: {
                git: {
                  url: "https://github.com/acme/plugins.git",
                  ref: "v1",
                  subdir,
                },
              },
            }),
          ]),
        ).toThrow();
      }
    });

    it("rejects git refs that change meaning in an install source", () => {
      for (const ref of ["release@other", "-upload-pack", "release..next"]) {
        expect(() =>
          parse([
            entry({
              source: {
                git: {
                  url: "https://github.com/acme/plugins.git",
                  ref,
                },
              },
            }),
          ]),
        ).toThrow(/git ref/);
      }
    });

    it("follows a catalog range only for the installed repository, subdirectory, and tag prefix", () => {
      const ranged = firstEntry([
        entry({
          source: {
            git: {
              url: "https://github.com/acme/plugins.git",
              range: ">=0.2.0 <0.4.0",
              tagPrefix: "widgets/",
              subdir: "./plugins/widgets",
            },
          },
        }),
      ]);
      const installed = {
        sourceKind: "git" as const,
        sourceNpmPackage: null,
        sourceGitUrl: "https://github.com/acme/plugins.git",
        sourceGitSubdirectory: "plugins/widgets",
        sourceGitTagPrefix: "widgets/",
      };

      expect(catalogRangeForInstalledSource(ranged, installed)).toBe(
        ">=0.2.0 <0.4.0",
      );
      for (const moved of [
        { sourceGitUrl: "https://github.com/someone-else/plugins.git" },
        { sourceGitSubdirectory: "plugins/other" },
        { sourceGitTagPrefix: "" },
      ]) {
        expect(
          catalogRangeForInstalledSource(ranged, { ...installed, ...moved }),
        ).toBeNull();
      }
    });

    it("accepts a git range entry and rejects one that also names a ref", () => {
      const ranged = firstEntry([
        entry({
          source: {
            git: {
              url: "https://github.com/acme/plugins.git",
              range: "^1.0.0",
              tagPrefix: "widgets/",
              subdir: "plugins/widgets",
            },
          },
        }),
      ]);
      expect(resolvedEntrySource(ranged)).toEqual({
        source:
          "git:https://github.com/acme/plugins.git@semver:widgets/:^1.0.0",
        selection: { kind: "subdirectory", path: "plugins/widgets" },
      });
      expect(entrySourceDisplay(ranged)).toBe(
        "git:https://github.com/acme/plugins.git@^1.0.0#plugins/widgets (tags widgets/vX.Y.Z)",
      );

      for (const git of [
        {
          url: "https://github.com/acme/plugins.git",
          ref: "v1.0.0",
          range: "^1.0.0",
        },
        { url: "https://github.com/acme/plugins.git" },
        { url: "https://github.com/acme/plugins.git", range: "not a range" },
        {
          url: "https://github.com/acme/plugins.git",
          range: "^1.0.0",
          tagPrefix: "../evil/",
        },
        {
          url: "https://github.com/acme/plugins.git",
          range: "^1.0.0",
          tagPrefix: "widgets/.hidden/",
        },
        {
          url: "https://github.com/acme/plugins.git",
          range: "^1.0.0",
          tagPrefix: "widgets.lock/",
        },
        {
          url: "https://github.com/acme/plugins.git",
          ref: "v1.0.0",
          tagPrefix: "widgets/",
        },
      ]) {
        expect(() => parse([entry({ source: { git } })])).toThrow();
      }
      expect(publishedTagPrefixPattern.test("widgets/.hidden/")).toBe(false);
      expect(publishedTagPrefixPattern.test("widgets.lock/")).toBe(false);
      expect(publishedTagPrefixPattern.test("widgets./")).toBe(true);
    });

    it("translates entries into install-pipeline inputs", () => {
      const git = firstEntry([
        entry({
          source: {
            git: {
              url: "https://github.com/acme/plugins.git",
              ref: "v1.0.0",
              subdir: "plugins/widgets",
            },
          },
        }),
      ]);
      expect(resolvedEntrySource(git)).toEqual({
        source: "git:https://github.com/acme/plugins.git@v1.0.0",
        selection: { kind: "subdirectory", path: "plugins/widgets" },
      });
      expect(entrySourceDisplay(git)).toBe(
        "git:https://github.com/acme/plugins.git@v1.0.0#plugins/widgets",
      );

      const npm = firstEntry([
        entry({
          source: {
            npm: {
              package: "bb-plugin-widgets",
              range: "^1.0.0",
              registry: "https://npm.acme.test",
            },
          },
        }),
      ]);
      expect(resolvedEntrySource(npm)).toEqual({
        source: "npm:bb-plugin-widgets@^1.0.0",
        selection: { kind: "root" },
        npmRegistry: "https://npm.acme.test",
      });
    });
  });

  describe("repository url", () => {
    it("links a GitHub subdirectory to its tree, other hosts to the root", () => {
      const github = firstEntry([
        entry({
          source: {
            git: {
              url: "https://github.com/acme/plugins.git",
              ref: "v1.0.0",
              subdir: "plugins/widgets",
            },
          },
        }),
      ]);
      expect(entryRepositoryUrl(github)).toBe(
        "https://github.com/acme/plugins/tree/HEAD/plugins/widgets",
      );
      const gitlab = firstEntry([
        entry({
          source: {
            git: {
              url: "https://gitlab.com/acme/plugins",
              ref: "v1.0.0",
              subdir: "plugins/widgets",
            },
          },
        }),
      ]);
      expect(entryRepositoryUrl(gitlab)).toBe(
        "https://gitlab.com/acme/plugins",
      );
      const reserved = firstEntry([
        entry({
          source: {
            git: {
              url: "https://github.com/acme/plugins",
              ref: "v1.0.0",
              subdir: "plugins/c#/what?",
            },
          },
        }),
      ]);
      expect(entryRepositoryUrl(reserved)).toBe(
        "https://github.com/acme/plugins/tree/HEAD/plugins/c%23/what%3F",
      );
    });

    it("links the public npm page only for the default registry", () => {
      const publicPackage = firstEntry([
        entry({
          source: { npm: { package: "@acme/widgets", range: "^1.0.0" } },
        }),
      ]);
      expect(entryRepositoryUrl(publicPackage)).toBe(
        "https://www.npmjs.com/package/@acme/widgets",
      );
      const privatePackage = firstEntry([
        entry({
          source: {
            npm: {
              package: "bb-plugin-widgets",
              range: "^1.0.0",
              registry: "https://npm.acme.test",
            },
          },
        }),
      ]);
      expect(entryRepositoryUrl(privatePackage)).toBeNull();
    });
  });

  describe("engines policy", () => {
    it("refuses an entry that declares engine ranges", () => {
      for (const engines of [
        { bb: ">=1.0.0" },
        { bbPluginSdk: "^0.5.0" },
        { bb: ">=1.0.0", bbPluginSdk: "^0.5.0" },
      ]) {
        expect(() => parse([entry({ engines })])).toThrow(/engines/u);
      }
    });
  });
});
