import {
  deleteAllPluginKvValues,
  deleteInstalledPlugin,
  deletePluginSourceInstall,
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
} from "@bb/db";
import { builtinPluginSource } from "./builtin-registry.js";
import { parsePluginSource } from "./install-sources.js";
import type { InstallContext } from "./managed-plugin-artifacts.js";
import type { PluginStabilization } from "./plugin-activation.js";
import {
  bundledReleaseProvenance,
  planPluginList,
  planRetirements,
  type PluginListState,
  type PluginListStep,
  type PluginOfferSource,
} from "./plugin-list-plan.js";
import type { PluginServiceDeps } from "./plugin-service-internal.js";

export interface PluginListOutcome {
  pluginId: string;
  sourceId: string;
  action: Exclude<PluginListStep["kind"], "skip"> | "skipped";
  detail: string | null;
  problem: string | null;
}

type StagedGitCandidate =
  | { outcome: "valid" }
  | { outcome: "incompatible"; reasons: readonly { message: string }[] }
  | { outcome: "invalid"; detail: string };

interface PluginListReconcilerContext {
  deps: Pick<PluginServiceDeps, "db" | "logger">;
  withLifecycleLock: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  disposeOne: (id: string) => Promise<void>;
  loadOne: (row: InstalledPluginRow) => Promise<string | null>;
  emptyPluginUpdateState: () => {
    readonly lastCheckAt: null;
    readonly availableCompatibleVersion: null;
    readonly newestIncompatibleVersion: null;
    readonly statusDetail: null;
  };
  installGitSource: (
    parsed: Extract<ReturnType<typeof parsePluginSource>, { kind: "git" }>,
    source: string,
    selection: { kind: "root" } | { kind: "subdirectory"; path: string },
    context: InstallContext,
  ) => Promise<unknown>;
  stageGitCandidate: (args: {
    row: InstalledPluginRow;
    commit: string;
    promote: boolean;
    stabilization: PluginStabilization;
    activationSelector: {
      kind: "ref";
      ref: string;
      refKind: "commit";
    };
    activationSource: string;
  }) => Promise<StagedGitCandidate>;
  applyEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  removeInstalled: (row: InstalledPluginRow) => Promise<void>;
  deleteRetiredPluginData: (row: InstalledPluginRow) => Promise<void>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  async function retire(
    step: Extract<PluginListStep, { kind: "retire" }>,
    live: boolean,
  ): Promise<string | null> {
    const { retirement } = step;
    const row = getInstalledPlugin(deps.db, retirement.pluginId);
    if (row === undefined) return null;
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
      if (
        (successor === undefined && choice?.removedAt != null) ||
        (successor !== undefined && !successor.enabled)
      ) {
        recordUserPluginEnabledChoice(
          deps.db,
          retirement.successorPluginId,
          true,
          Date.now(),
        );
        if (successor !== undefined) {
          if (live) await context.applyEnabled(successor.id, true);
          else setInstalledPluginEnabled(deps.db, successor.id, true);
        }
        enabledSuccessor = true;
      }
    }
    if (live)
      await context.withLifecycleLock(row.id, () => context.disposeOne(row.id));
    await context.deleteRetiredPluginData(row);
    deleteAllPluginKvValues(deps.db, row.id);
    deleteInstalledPlugin(deps.db, row.id);
    const detail = row.enabled
      ? `retired; its settings moved to ${retirement.successorPluginId}${enabledSuccessor ? ", which is now enabled" : ""}`
      : `retired; ${retirement.successorPluginId} replaces it`;
    logger.info(`plugin ${row.id} ${detail}`);
    return detail;
  }

  async function applyBundledRelease(
    step: Extract<PluginListStep, { kind: "install" | "change-release" }> & {
      release: { kind: "bundled" };
    },
    live: boolean,
  ): Promise<void> {
    const existing = getInstalledPlugin(deps.db, step.pluginId);
    const write = () => {
      upsertInstalledPlugin(deps.db, {
        id: step.pluginId,
        source: builtinPluginSource(step.release.name),
        provenance: bundledReleaseProvenance(
          step.release.name,
          step.install,
          existing,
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
        installedBy: step.kind === "install" ? "source" : step.installedBy,
        releaseIntegrity: null,
        releaseCommit: null,
        updatedAt: Date.now(),
      });
    };
    if (!live) {
      write();
      return;
    }
    await context.withLifecycleLock(step.pluginId, async () => {
      await context.disposeOne(step.pluginId);
      write();
      const row = getInstalledPlugin(deps.db, step.pluginId);
      if (row !== undefined) await context.loadOne(row);
    });
  }

  async function applyGitRelease(
    step: Extract<PluginListStep, { kind: "install" | "change-release" }> & {
      release: { kind: "git" };
    },
  ): Promise<string | null> {
    const { release } = step;
    const source = `git:${release.url}@${release.commit}`;
    if (step.kind === "install") {
      const parsed = parsePluginSource(source);
      if (parsed.kind !== "git") {
        throw new Error(`release source ${source} is not a git source`);
      }
      await context.installGitSource(
        parsed,
        source,
        release.subdirectory === null
          ? { kind: "root" }
          : { kind: "subdirectory", path: release.subdirectory },
        {
          provenance: { kind: "direct" },
          offeredBy: {
            sourceId: step.sourceId,
            sourceName: step.sourceName,
            installedBy: "source",
            releaseIntegrity: release.integrity,
            releaseCommit: release.commit,
          },
          expectedPluginId: step.pluginId,
          expectedGitCommit: release.commit,
        },
      );
      if (!step.enabled) await context.applyEnabled(step.pluginId, false);
      return null;
    }
    const row = getInstalledPlugin(deps.db, step.pluginId);
    if (row === undefined) return `plugin "${step.pluginId}" disappeared`;
    if (
      row.sourceKind !== "git" ||
      row.sourceGitUrl !== release.url ||
      row.sourceGitSubdirectory !== release.subdirectory
    ) {
      return `the release moved from ${row.source} to ${source}; remove the plugin to let ${step.sourceId} install it again`;
    }
    if (row.gitResolvedCommit !== release.commit) {
      const staged = await context.stageGitCandidate({
        row,
        commit: release.commit,
        promote: true,
        stabilization: "watch",
        activationSelector: {
          kind: "ref",
          ref: release.commit,
          refKind: "commit",
        },
        activationSource: source,
      });
      if (staged.outcome === "invalid") return staged.detail;
      if (staged.outcome === "incompatible") {
        return staged.reasons.map((reason) => reason.message).join("; ");
      }
    }
    upsertPluginSourceInstall(deps.db, {
      pluginId: step.pluginId,
      sourceId: step.sourceId,
      sourceName: step.sourceName,
      installedBy: step.installedBy,
      releaseIntegrity: release.integrity,
      releaseCommit: release.commit,
      updatedAt: Date.now(),
    });
    const current = getInstalledPlugin(deps.db, step.pluginId);
    if (current !== undefined && current.enabled !== step.enabled) {
      await context.applyEnabled(step.pluginId, step.enabled);
    }
    return null;
  }

  async function applyStep(
    step: Exclude<PluginListStep, { kind: "skip" | "retire" }>,
    live: boolean,
  ): Promise<string | null> {
    if (step.kind === "set-enabled") {
      if (live) await context.applyEnabled(step.pluginId, step.enabled);
      else setInstalledPluginEnabled(deps.db, step.pluginId, step.enabled);
      return null;
    }
    if (step.kind === "withdraw") {
      const row = getInstalledPlugin(deps.db, step.pluginId);
      if (row === undefined) return null;
      if (!step.uninstall) {
        deletePluginSourceInstall(deps.db, step.pluginId);
        return null;
      }
      await context.removeInstalled(row);
      logger.info(
        `plugin ${row.id} removed because source ${step.sourceId} no longer offers it; its settings, secrets, stored files, and schedules were deleted`,
      );
      return null;
    }
    if (step.release.kind === "bundled") {
      await applyBundledRelease({ ...step, release: step.release }, live);
      return null;
    }
    return applyGitRelease({ ...step, release: step.release });
  }

  async function reconcile(
    sources: readonly PluginOfferSource[],
    options: { live: boolean },
  ): Promise<PluginListOutcome[]> {
    const outcomes: PluginListOutcome[] = [];
    for (const step of planRetirements(sources, readState(deps))) {
      outcomes.push({
        pluginId: step.retirement.pluginId,
        sourceId: step.sourceId,
        action: "retire",
        detail: await retire(step, options.live),
        problem: null,
      });
    }
    for (const step of planPluginList(sources, readState(deps))) {
      if (step.kind === "skip") {
        if (step.reason !== "removed-by-you") {
          logger.warn(
            `plugin ${step.pluginId} from source ${step.sourceId} skipped: ${step.detail}`,
          );
        }
        outcomes.push({
          pluginId: step.pluginId,
          sourceId: step.sourceId,
          action: "skipped",
          detail: step.detail,
          problem: null,
        });
        continue;
      }
      if (step.kind === "retire") continue;
      let problem: string | null;
      try {
        problem = await applyStep(step, options.live);
      } catch (error) {
        if (step.kind === "withdraw") throw error;
        problem = errorText(error);
      }
      if (problem !== null) {
        logger.warn(`plugin ${step.pluginId}: ${step.kind} failed: ${problem}`);
      }
      outcomes.push({
        pluginId: step.pluginId,
        sourceId: step.sourceId,
        action: step.kind,
        detail: null,
        problem,
      });
    }
    return outcomes;
  }

  return { reconcile };
}
