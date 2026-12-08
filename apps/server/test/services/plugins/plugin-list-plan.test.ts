import { describe, expect, it } from "vitest";
import type {
  InstalledPluginRow,
  PluginSourceInstallRow,
  UserPluginChoiceRow,
} from "@bb/db";
import {
  planPluginList,
  planRetirements,
  type PluginOffer,
  type PluginOfferSource,
} from "../../../src/services/plugins/plugin-list-plan.js";

function bundledOffer(
  pluginId: string,
  overrides: Partial<Pick<PluginOffer, "install" | "enabled">> & {
    version?: string;
  } = {},
): PluginOffer {
  return {
    pluginId,
    install: overrides.install ?? "automatic",
    enabled: overrides.enabled ?? true,
    release: {
      kind: "bundled",
      name: pluginId,
      rootDir: `/bundled/${pluginId}`,
      version: overrides.version ?? "1.0.0",
    },
  };
}

function source(
  id: string,
  offers: PluginOffer[],
  retirements: PluginOfferSource["retirements"] = [],
): PluginOfferSource {
  return { id, displayName: id, offers, retirements };
}

function bundledRow(
  id: string,
  args: { enabled?: boolean; version?: string } = {},
): InstalledPluginRow {
  return {
    id,
    source: `builtin:${id}`,
    provenance: "builtin",
    catalogEntryId: null,
    catalogMarketplaceName: null,
    sourceKind: "builtin",
    sourcePath: null,
    sourceBuiltinName: id,
    sourceNpmPackage: null,
    sourceNpmRegistry: null,
    sourceNpmRequestedSpec: null,
    sourceNpmSpecKind: null,
    sourceGitUrl: null,
    sourceGitSubdirectory: null,
    sourceGitRequestedRef: null,
    sourceGitRefKind: null,
    sourceGitRange: null,
    sourceGitTagPrefix: null,
    sourceGitResolvedTag: null,
    npmResolvedVersion: null,
    npmIntegrity: null,
    gitResolvedCommit: null,
    lastUpdateCheckAt: null,
    availableCompatibleVersion: null,
    newestIncompatibleVersion: null,
    updateStatusDetail: null,
    lastFailureVersion: null,
    lastFailureAt: null,
    lastFailureDetail: null,
    lastFailureLabel: null,
    activeArtifactId: null,
    normalizationVersion: 1,
    rootDir: `/bundled/${id}`,
    version: args.version ?? "1.0.0",
    enabled: args.enabled ?? true,
    installedAt: 1,
    updatedAt: 1,
  };
}

function record(
  pluginId: string,
  sourceId: string,
  installedBy: PluginSourceInstallRow["installedBy"] = "source",
): PluginSourceInstallRow {
  return {
    pluginId,
    sourceId,
    sourceName: sourceId,
    installedBy,
    updatedAt: 1,
  };
}

function state(args: {
  installed?: InstalledPluginRow[];
  records?: PluginSourceInstallRow[];
  choices?: UserPluginChoiceRow[];
}) {
  return {
    installed: new Map((args.installed ?? []).map((row) => [row.id, row])),
    records: new Map((args.records ?? []).map((row) => [row.pluginId, row])),
    choices: new Map((args.choices ?? []).map((row) => [row.pluginId, row])),
  };
}

describe("planPluginList", () => {
  it("touches nothing installed by a source it was not given", () => {
    const installed = state({
      installed: [
        bundledRow("bb--git"),
        bundledRow("inline-vis", { enabled: false }),
        bundledRow("retired-builtin"),
        bundledRow("notes", { version: "1.0.0" }),
      ],
      records: [
        record("bb--git", "bb"),
        record("inline-vis", "bb"),
        record("retired-builtin", "bb"),
        record("notes", "team"),
      ],
    });
    const builtins = source(
      "bb",
      [bundledOffer("bb--git"), bundledOffer("inline-vis")],
      [
        {
          pluginId: "retired-builtin",
          successorPluginId: "bb--git",
          carriedSettings: [],
        },
      ],
    );
    const team = source("team", [bundledOffer("notes", { version: "2.0.0" })]);

    expect(planPluginList([team], installed)).toEqual([
      expect.objectContaining({
        kind: "change-release",
        sourceId: "team",
        pluginId: "notes",
      }),
    ]);
    expect(planRetirements([team], installed)).toEqual([]);
    expect(planPluginList([source("team", [])], installed)).toEqual([
      { kind: "withdraw", sourceId: "team", pluginId: "notes" },
    ]);

    const builtinSteps = planPluginList([builtins], installed);
    expect(builtinSteps.map((step) => step.pluginId)).not.toContain("notes");
    expect(builtinSteps).toEqual([
      {
        kind: "set-enabled",
        sourceId: "bb",
        pluginId: "inline-vis",
        enabled: true,
      },
      { kind: "withdraw", sourceId: "bb", pluginId: "retired-builtin" },
    ]);
  });

  it("lets the first source install a plugin two sources offer, and keeps an owner that still offers it", () => {
    const sources = [
      source("first", [bundledOffer("notes")]),
      source("second", [bundledOffer("notes", { version: "2.0.0" })]),
    ];

    expect(planPluginList(sources, state({}))).toMatchObject([
      { kind: "install", sourceId: "first", pluginId: "notes" },
    ]);
    expect(
      planPluginList(
        sources,
        state({
          installed: [bundledRow("notes")],
          records: [record("notes", "second")],
        }),
      ),
    ).toMatchObject([
      { kind: "change-release", sourceId: "second", pluginId: "notes" },
    ]);
  });

  it("follows the source's on/off default only for plugins it installed that the user never switched", () => {
    const sources = [
      source("bb", [
        bundledOffer("a", { enabled: false }),
        bundledOffer("b", { enabled: false }),
        bundledOffer("c", { enabled: false }),
      ]),
    ];

    expect(
      planPluginList(
        sources,
        state({
          installed: [bundledRow("a"), bundledRow("b"), bundledRow("c")],
          records: [
            record("a", "bb"),
            record("b", "bb"),
            record("c", "bb", "user"),
          ],
          choices: [
            { pluginId: "b", removedAt: null, enabled: true, updatedAt: 1 },
          ],
        }),
      ),
    ).toEqual([
      { kind: "set-enabled", sourceId: "bb", pluginId: "a", enabled: false },
    ]);
  });
});
