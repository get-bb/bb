import {
  deleteAllPluginKvValues,
  deleteInstalledPlugin,
  getInstalledPlugin,
  getPluginSettingsValues,
  getUserPluginChoice,
  listInstalledPlugins,
  listPluginSourceInstalls,
  listUserPluginChoices,
  recordUserPluginEnabledChoice,
  setInstalledPluginEnabled,
  setPluginSettingsValues,
  upsertInstalledPlugin,
  upsertPluginSourceInstall,
  type InstalledPluginRow,
  type PluginInstalledBy,
} from "@bb/db";
import { builtinPluginSource } from "./builtin-registry.js";
import {
  bundledReleaseProvenance,
  type BundledPluginRelease,
  planPluginList,
  planRetirements,
  type PluginListState,
  type PluginListStep,
  type PluginOffer,
  type PluginOfferSource,
  type PluginRetirementStep,
} from "./plugin-list-plan.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

interface ReleaseWrite {
  sourceId: string;
  sourceName: string;
  pluginId: string;
  install: PluginOffer["install"];
  release: BundledPluginRelease;
  enabled: boolean;
  installedBy: PluginInstalledBy;
}

interface PluginListReconcilerContext {
  deps: Pick<PluginServiceDeps, "db" | "logger">;
  emptyPluginUpdateState: () => {
    readonly lastCheckAt: null;
    readonly availableCompatibleVersion: null;
    readonly newestIncompatibleVersion: null;
    readonly statusDetail: null;
  };
  removeInstalled: (row: InstalledPluginRow) => Promise<void>;
  deleteRetiredPluginData: (row: InstalledPluginRow) => Promise<void>;
}

function readState(deps: PluginListReconcilerContext["deps"]): PluginListState {
  return {
    installed: new Map(
      listInstalledPlugins(deps.db).map((row) => [row.id, row]),
    ),
    records: new Map(
      listPluginSourceInstalls(deps.db).map((row) => [row.pluginId, row]),
    ),
    choices: new Map(
      listUserPluginChoices(deps.db).map((row) => [row.pluginId, row]),
    ),
  };
}

export function createPluginListReconciler(
  context: PluginListReconcilerContext,
) {
  const { deps } = context;
  const logger = deps.logger;

  async function retire(step: PluginRetirementStep): Promise<void> {
    const { retirement } = step;
    const row = getInstalledPlugin(deps.db, retirement.pluginId);
    if (row === undefined) return;
    let enabledSuccessor = false;
    if (row.enabled) {
      const stored = getPluginSettingsValues(deps.db, row.id);
      const carried = Object.fromEntries(
        retirement.carriedSettings.flatMap((key) =>
          Object.hasOwn(stored, key) ? [[key, stored[key]]] : [],
        ),
      );
      if (Object.keys(carried).length > 0) {
        setPluginSettingsValues(deps.db, retirement.successorPluginId, carried);
      }
      const successor = getInstalledPlugin(
        deps.db,
        retirement.successorPluginId,
      );
      const choice = getUserPluginChoice(deps.db, retirement.successorPluginId);
      if (successor !== undefined) {
        if (!successor.enabled) {
          recordUserPluginEnabledChoice(
            deps.db,
            successor.id,
            true,
            Date.now(),
          );
          setInstalledPluginEnabled(deps.db, successor.id, true);
          enabledSuccessor = true;
        }
      } else if (choice?.removedAt != null) {
        recordUserPluginEnabledChoice(
          deps.db,
          retirement.successorPluginId,
          true,
          Date.now(),
        );
        const offer = step.successorOffer;
        if (offer !== undefined && offer.release.kind === "bundled") {
          writeRelease({
            sourceId: step.sourceId,
            sourceName: step.sourceName,
            pluginId: offer.pluginId,
            install: offer.install,
            release: offer.release,
            enabled: true,
            installedBy: offer.install === "automatic" ? "source" : "user",
          });
          enabledSuccessor = true;
        }
      }
    }
    await context.deleteRetiredPluginData(row);
    deleteAllPluginKvValues(deps.db, row.id);
    deleteInstalledPlugin(deps.db, row.id);
    logger.info(
      row.enabled
        ? `plugin ${row.id} retired; its settings moved to ${retirement.successorPluginId}${enabledSuccessor ? ", which is now enabled" : ""}`
        : `plugin ${row.id} retired; ${retirement.successorPluginId} replaces it`,
    );
  }

  function writeRelease(step: ReleaseWrite): void {
    upsertInstalledPlugin(deps.db, {
      id: step.pluginId,
      source: builtinPluginSource(step.release.name),
      provenance: bundledReleaseProvenance(
        step.release.name,
        step.install,
        getInstalledPlugin(deps.db, step.pluginId),
      ),
      sourceIntent: { kind: "builtin", name: step.release.name },
      exactResolution: { kind: "builtin" },
      updateState: context.emptyPluginUpdateState(),
      activeArtifactId: null,
      rootDir: step.release.rootDir,
      version: step.release.version,
      enabled: step.enabled,
    });
    upsertPluginSourceInstall(deps.db, {
      pluginId: step.pluginId,
      sourceId: step.sourceId,
      sourceName: step.sourceName,
      installedBy: step.installedBy,
      updatedAt: Date.now(),
    });
  }

  async function withdraw(
    step: Extract<PluginListStep, { kind: "withdraw" }>,
  ): Promise<void> {
    const row = getInstalledPlugin(deps.db, step.pluginId);
    if (row === undefined) return;
    await context.removeInstalled(row);
    logger.info(
      `plugin ${row.id} removed because source ${step.sourceId} no longer offers it; its settings, secrets, stored files, and schedules were deleted`,
    );
  }

  async function reconcileBeforeLoad(
    sources: readonly PluginOfferSource[],
  ): Promise<void> {
    for (const step of planRetirements(sources, readState(deps))) {
      await retire(step);
    }
    for (const step of planPluginList(sources, readState(deps))) {
      if (step.kind === "withdraw") {
        await withdraw(step);
        continue;
      }
      if (step.kind === "skip") {
        if (step.reason !== "removed-by-you") {
          logger.warn(
            `plugin ${step.pluginId} from source ${step.sourceId} skipped: ${step.detail}`,
          );
        }
        continue;
      }
      try {
        if (step.kind === "set-enabled") {
          setInstalledPluginEnabled(deps.db, step.pluginId, step.enabled);
        } else {
          writeRelease({
            ...step,
            installedBy: step.kind === "install" ? "source" : step.installedBy,
          });
        }
      } catch (error) {
        logger.warn(
          `plugin ${step.pluginId}: ${step.kind} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  return { reconcileBeforeLoad };
}
