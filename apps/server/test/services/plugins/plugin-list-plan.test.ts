import { describe, expect, it } from "vitest";
import type {
  InstalledPluginRow,
  PluginSourceInstallRow,
  UserPluginChoiceRow,
} from "@bb/db";
import {
  planPluginList,
  type PluginOffer,
  type PluginOfferSource,
} from "../../../src/services/plugins/plugin-list-plan.js";

function gitOffer(
  pluginId: string,
  integrity: string,
  overrides: Partial<Pick<PluginOffer, "install" | "enabled">> = {},
): PluginOffer {
  return {
    pluginId,
    install: overrides.install ?? "automatic",
    enabled: overrides.enabled ?? true,
    release: {
      kind: "git",
      url: "https://example.com/team.git",
      subdirectory: `plugins/${pluginId}`,
      commit: `commit-${integrity}`,
      version: "1.0.0",
      integrity,
    },
  };
}

function source(id: string, offers: PluginOffer[]): PluginOfferSource {
  return { id, displayName: id, offers, retirements: [] };
}

function gitRow(
  id: string,
  commit: string,
  enabled = true,
): InstalledPluginRow {
  return {
    id,
    sourceKind: "git",
    sourceGitUrl: "https://example.com/team.git",
    sourceGitSubdirectory: `plugins/${id}`,
    gitResolvedCommit: commit,
    enabled,
    lastFailureVersion: null,
    lastFailureDetail: null,
    source: `git:https://example.com/team.git@${commit}`,
  } as InstalledPluginRow;
}

function record(
  pluginId: string,
  sourceId: string,
  integrity: string,
  installedBy: PluginSourceInstallRow["installedBy"] = "source",
): PluginSourceInstallRow {
  return {
    pluginId,
    sourceId,
    sourceName: sourceId,
    installedBy,
    releaseIntegrity: integrity,
    releaseCommit: `commit-${integrity}`,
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
  it("lets the first source install a plugin two sources offer, and keeps an owner that still offers it", () => {
    const sources = [
      source("first", [gitOffer("notes", "t1")]),
      source("second", [gitOffer("notes", "t2")]),
    ];

    expect(planPluginList(sources, state({}))).toMatchObject([
      { kind: "install", sourceId: "first", pluginId: "notes" },
    ]);
    expect(
      planPluginList(
        sources,
        state({
          installed: [gitRow("notes", "commit-t1")],
          records: [record("notes", "second", "t1")],
        }),
      ),
    ).toMatchObject([
      { kind: "change-release", sourceId: "second", pluginId: "notes" },
    ]);
  });

  it("follows the source's on/off default only for plugins it installed that the user never switched", () => {
    const sources = [
      source("team", [
        gitOffer("a", "t1", { enabled: false }),
        gitOffer("b", "t1", { enabled: false }),
        gitOffer("c", "t1", { enabled: false }),
      ]),
    ];
    const installed = [
      gitRow("a", "commit-t1"),
      gitRow("b", "commit-t1"),
      gitRow("c", "commit-t1"),
    ];

    expect(
      planPluginList(
        sources,
        state({
          installed,
          records: [
            record("a", "team", "t1"),
            record("b", "team", "t1"),
            record("c", "team", "t1", "user"),
          ],
          choices: [
            { pluginId: "b", removedAt: null, enabled: true, updatedAt: 1 },
          ],
        }),
      ),
    ).toEqual([
      { kind: "set-enabled", sourceId: "team", pluginId: "a", enabled: false },
    ]);
  });

  it("withdraws what a source stops offering: uninstalls its own installs and keeps the user's", () => {
    expect(
      planPluginList(
        [source("team", [])],
        state({
          installed: [gitRow("auto", "commit-t1"), gitRow("mine", "commit-t1")],
          records: [
            record("auto", "team", "t1"),
            record("mine", "team", "t1", "user"),
          ],
        }),
      ),
    ).toEqual([
      { kind: "withdraw", sourceId: "team", pluginId: "auto", uninstall: true },
      {
        kind: "withdraw",
        sourceId: "team",
        pluginId: "mine",
        uninstall: false,
      },
    ]);
  });
});
