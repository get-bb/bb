import type {
  InstalledPluginRow,
  PluginInstalledBy,
  PluginProvenance,
  PluginSourceInstallRow,
  UserPluginChoiceRow,
} from "@bb/db";
import { CURATED_PLUGIN_MARKETPLACE_NAME } from "@bb/server-contract";
import { BUNDLED_MARKETPLACE_NAME } from "../plugin-catalog/marketplace-manifest.js";

export type PluginRelease =
  | { kind: "bundled"; name: string; rootDir: string; version: string }
  | { kind: "unavailable"; detail: string };

export type BundledPluginRelease = Extract<PluginRelease, { kind: "bundled" }>;

export interface PluginOffer {
  pluginId: string;
  install: "automatic" | "manual";
  enabled: boolean;
  release: PluginRelease;
}

export interface PluginRetirement {
  pluginId: string;
  successorPluginId: string;
  carriedSettings: readonly string[];
}

export interface PluginOfferSource {
  id: string;
  displayName: string;
  offers: readonly PluginOffer[];
  retirements: readonly PluginRetirement[];
}

export interface PluginRetirementStep {
  sourceId: string;
  sourceName: string;
  retirement: PluginRetirement;
  successorOffer: PluginOffer | undefined;
}

export type PluginListStep =
  | {
      kind: "install";
      sourceId: string;
      sourceName: string;
      pluginId: string;
      install: PluginOffer["install"];
      release: BundledPluginRelease;
      enabled: boolean;
    }
  | {
      kind: "change-release";
      sourceId: string;
      sourceName: string;
      pluginId: string;
      install: PluginOffer["install"];
      installedBy: PluginInstalledBy;
      release: BundledPluginRelease;
      enabled: boolean;
    }
  | {
      kind: "set-enabled";
      sourceId: string;
      pluginId: string;
      enabled: boolean;
    }
  | { kind: "withdraw"; sourceId: string; pluginId: string }
  | {
      kind: "skip";
      sourceId: string;
      pluginId: string;
      reason:
        | "removed-by-you"
        | "installed-elsewhere"
        | "offered-by-another-source"
        | "release-unavailable";
      detail: string;
    };

export interface PluginListState {
  installed: ReadonlyMap<string, InstalledPluginRow>;
  records: ReadonlyMap<string, PluginSourceInstallRow>;
  choices: ReadonlyMap<string, UserPluginChoiceRow>;
}

export function bundledReleaseProvenance(
  pluginName: string,
  install: PluginOffer["install"],
  existing: InstalledPluginRow | undefined,
): PluginProvenance {
  const catalog: PluginProvenance = {
    kind: "catalog",
    marketplace: BUNDLED_MARKETPLACE_NAME,
    entryId: pluginName,
  };
  if (
    existing?.provenance === "catalog" &&
    (existing.catalogMarketplaceName === CURATED_PLUGIN_MARKETPLACE_NAME ||
      existing.catalogMarketplaceName === BUNDLED_MARKETPLACE_NAME)
  ) {
    return catalog;
  }
  return install === "automatic" ? { kind: "builtin" } : catalog;
}

function releaseIsActive(
  row: InstalledPluginRow,
  install: PluginOffer["install"],
  release: BundledPluginRelease,
): boolean {
  const provenance = bundledReleaseProvenance(release.name, install, row);
  return (
    row.provenance === provenance.kind &&
    (provenance.kind !== "catalog" ||
      (row.catalogMarketplaceName === provenance.marketplace &&
        row.catalogEntryId === provenance.entryId)) &&
    row.sourceKind === "builtin" &&
    row.sourceBuiltinName === release.name &&
    row.rootDir === release.rootDir &&
    row.version === release.version
  );
}

export function planRetirements(
  sources: readonly PluginOfferSource[],
  state: PluginListState,
): PluginRetirementStep[] {
  const steps: PluginRetirementStep[] = [];
  for (const source of sources) {
    const offered = new Set(source.offers.map((offer) => offer.pluginId));
    for (const retirement of source.retirements) {
      const record = state.records.get(retirement.pluginId);
      if (
        offered.has(retirement.pluginId) ||
        record?.sourceId !== source.id ||
        !state.installed.has(retirement.pluginId)
      ) {
        continue;
      }
      steps.push({
        sourceId: source.id,
        sourceName: source.displayName,
        retirement,
        successorOffer: source.offers.find(
          (offer) => offer.pluginId === retirement.successorPluginId,
        ),
      });
    }
  }
  return steps;
}

export function planPluginList(
  sources: readonly PluginOfferSource[],
  state: PluginListState,
): PluginListStep[] {
  const steps: PluginListStep[] = [];
  const offers = new Map<string, Map<string, PluginOffer>>();
  for (const source of sources) {
    const bySource = new Map<string, PluginOffer>();
    for (const offer of source.offers) bySource.set(offer.pluginId, offer);
    offers.set(source.id, bySource);
  }
  const handled = new Set<string>();

  for (const source of sources) {
    for (const offer of source.offers) {
      if (handled.has(offer.pluginId)) continue;
      const record = state.records.get(offer.pluginId);
      if (
        record !== undefined &&
        record.sourceId !== source.id &&
        offers.get(record.sourceId)?.has(offer.pluginId) === true
      ) {
        continue;
      }
      handled.add(offer.pluginId);
      const skip = (
        reason: Extract<PluginListStep, { kind: "skip" }>["reason"],
        detail: string,
      ) =>
        steps.push({
          kind: "skip",
          sourceId: source.id,
          pluginId: offer.pluginId,
          reason,
          detail,
        });
      if (offer.release.kind === "unavailable") {
        skip("release-unavailable", offer.release.detail);
        continue;
      }
      const release = offer.release;
      const row = state.installed.get(offer.pluginId);
      const choice = state.choices.get(offer.pluginId);
      if (row === undefined) {
        if (choice?.removedAt != null) {
          skip("removed-by-you", "you removed it; bb will not reinstall it");
        } else if (offer.install === "automatic") {
          steps.push({
            kind: "install",
            sourceId: source.id,
            sourceName: source.displayName,
            pluginId: offer.pluginId,
            install: offer.install,
            release,
            enabled: choice?.enabled ?? offer.enabled,
          });
        }
        continue;
      }
      if (record === undefined) {
        skip("installed-elsewhere", `installed from ${row.source}`);
        continue;
      }
      if (record.sourceId !== source.id) {
        skip(
          "offered-by-another-source",
          `installed from source ${record.sourceId}`,
        );
        continue;
      }
      const enabled =
        record.installedBy === "source" && (choice?.enabled ?? null) === null
          ? offer.enabled
          : row.enabled;
      if (!releaseIsActive(row, offer.install, release)) {
        steps.push({
          kind: "change-release",
          sourceId: source.id,
          sourceName: source.displayName,
          pluginId: offer.pluginId,
          install: offer.install,
          installedBy: record.installedBy,
          release,
          enabled,
        });
        continue;
      }
      if (row.enabled !== enabled) {
        steps.push({
          kind: "set-enabled",
          sourceId: source.id,
          pluginId: offer.pluginId,
          enabled,
        });
      }
    }
  }

  const givenSourceIds = new Set(sources.map((source) => source.id));
  for (const record of state.records.values()) {
    if (
      handled.has(record.pluginId) ||
      !givenSourceIds.has(record.sourceId) ||
      !state.installed.has(record.pluginId)
    ) {
      continue;
    }
    steps.push({
      kind: "withdraw",
      sourceId: record.sourceId,
      pluginId: record.pluginId,
    });
  }
  return steps;
}
