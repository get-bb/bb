import { createHash } from "node:crypto";
import {
  deleteStoredProviderModelCatalogsForHost,
  getHost,
  getStoredProviderModelCatalog,
  replaceStoredProviderModelCatalog,
  type ProviderModelCatalogRowKey,
} from "@bb/db";
import {
  availableModelSchema,
  providerModelCatalogDependsOnWorkspace,
  type AvailableModel,
  type ProviderInfo,
} from "@bb/domain";
import type {
  HostDaemonBridgeLaunch,
  HostDaemonContributedEnvEntry,
} from "@bb/host-daemon-contract";
import type { SystemExecutionOptionsModelLoadErrorCode } from "@bb/server-contract";
import { z } from "zod";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { ApiError } from "../../errors.js";
import type { WorkSessionDeps } from "../../types.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";
import {
  callHostOnlineRpc,
  isHostUnavailableApiError,
} from "../hosts/online-rpc.js";
import {
  expectedFallbackErrorLogFields,
  runtimeErrorLogFields,
} from "../lib/error-log-fields.js";
import { resolveHostProviderEnv } from "../plugins/plugin-agent-contributions.js";
import {
  requireBridgeLaunchForProviderId,
  resolveBridgeLaunchForProviderId,
} from "../system/provider-bridge-launch.js";
import { sliceUtf16Head } from "@bb/text-utils";

export const PROVIDER_MODEL_CATALOG_PUSH_COALESCE_MS = 250;
export const PROVIDER_MODEL_CATALOG_MEMORY_ENTRY_LIMIT = 256;
const FRESH_MS = 60_000;
const FAILURE_TTL_MS = 30_000;
const FAILURE_DETAIL_MAX_LENGTH = 300;
const PREWARM_MIN_AGE_MS = 4 * 60 * 60_000;
const WORKSPACE_ROW_RETENTION_MS = 7 * 24 * 60 * 60_000;

type ProviderModelCatalogFailureCode = Exclude<
  SystemExecutionOptionsModelLoadErrorCode,
  "provider_unavailable"
>;

export type ProviderModelCatalogAccess =
  | { kind: "picker"; selectedModel?: string }
  | {
      kind: "validation";
      requiredModel: string | null;
      selectedModel?: string;
    };

type ProviderModelCatalogReadResult =
  | {
      kind: "catalog";
      models: AvailableModel[];
      selectedOnlyModels: AvailableModel[];
    }
  | {
      kind: "error";
      code: ProviderModelCatalogFailureCode;
      detail: string | null;
    };

export interface ProviderModelCatalogStore {
  remember(
    deps: WorkSessionDeps,
    args: {
      hostId: string;
      provider: ProviderInfo;
      cwd: string | null;
      models: AvailableModel[];
      selectedOnlyModels: AvailableModel[];
    },
  ): Promise<void>;
  getCachedModel(
    deps: Pick<WorkSessionDeps, "db" | "providerRegistry">,
    args: {
      hostId: string;
      providerId: string;
      workspacePaths: readonly string[];
      model: string;
    },
  ): AvailableModel | null;
  read(
    deps: WorkSessionDeps,
    args: {
      hostId: string;
      provider: ProviderInfo;
      cwd: string | null;
      access: ProviderModelCatalogAccess;
    },
  ): Promise<ProviderModelCatalogReadResult>;
  refreshForPrewarm(
    deps: WorkSessionDeps,
    args: { hostId: string; provider: ProviderInfo },
  ): Promise<void>;
  clearFailure(hostId: string, providerId: string): void;
  markAllStale(): void;
  markHostStale(hostId: string): void;
  forgetHost(deps: WorkSessionDeps, hostId: string): void;
}

interface CatalogGood {
  fingerprint: string;
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
  modelsJson: string;
  selectedOnlyModelsJson: string;
  fetchedAt: number;
}

interface CatalogFailure {
  fingerprint: string;
  code: ProviderModelCatalogFailureCode;
  detail: string | null;
  failedAt: number;
}

interface CatalogRefresh {
  fingerprint: string;
  sessionId: string | null;
  startedAt: number;
  markedStale: boolean;
  promise: Promise<void>;
}

interface CatalogEntry {
  key: ProviderModelCatalogRowKey;
  good: CatalogGood | null;
  failure: CatalogFailure | null;
  unavailableDetail: string | null;
  refresh: CatalogRefresh | null;
  selectedModels: Map<string, CatalogRefresh & { expiresAt: number }>;
}

type RefreshSettlement =
  | { ok: true; models: AvailableModel[]; selectedOnlyModels: AvailableModel[] }
  | { ok: false; error: unknown };

type CatalogDecision =
  | {
      kind: "serve";
      result: ProviderModelCatalogReadResult;
      backgroundRefresh: boolean;
    }
  | { kind: "wait" };

const storedModelListSchema = z.array(availableModelSchema);

export function toProviderModelCatalogFailureCode(
  error: ApiError,
): ProviderModelCatalogFailureCode {
  switch (error.body.code) {
    case "command_timeout":
      return "timeout";
    case "missing_executable":
      return "missing_executable";
    case "auth_required":
      return "auth_required";
    default:
      return "failed";
  }
}

export function toProviderModelCatalogFailureDetail(
  error: unknown,
): string | null {
  if (!(error instanceof ApiError)) {
    return null;
  }
  const collapsed = error.body.message.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    return null;
  }
  return collapsed.length > FAILURE_DETAIL_MAX_LENGTH
    ? `${sliceUtf16Head(collapsed, FAILURE_DETAIL_MAX_LENGTH - 1).trimEnd()}\u2026`
    : collapsed;
}

interface CatalogLaunch {
  bridgeLaunch: HostDaemonBridgeLaunch;
  contributedEnv: HostDaemonContributedEnvEntry[];
  fingerprint: string;
}

async function resolveCatalogLaunch(args: {
  hostId: string;
  providerId: string;
  bridgeLaunch: HostDaemonBridgeLaunch;
}): Promise<CatalogLaunch> {
  const { bridgeLaunch } = args;
  const contributedEnv = await resolveHostProviderEnv(
    args.hostId,
    args.providerId,
  );
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        args.providerId,
        bridgeLaunch.pluginId,
        bridgeLaunch.source,
        bridgeLaunch.providerOptions,
        bridgeLaunch.envPassthrough,
        contributedEnv.map((entry) => [entry.name, entry.value]),
      ]),
    )
    .digest("hex");
  return { bridgeLaunch, contributedEnv, fingerprint };
}

function parseStoredModels(json: string): AvailableModel[] | null {
  try {
    const parsed = storedModelListSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function entryMapKey(key: ProviderModelCatalogRowKey): string {
  return JSON.stringify([key.hostId, key.providerId, key.scopeKey]);
}

function keepDiscoveredReasoning(
  discovered: readonly AvailableModel[],
  models: AvailableModel[],
): AvailableModel[] {
  const known = new Map(
    discovered
      .filter((model) => model.reasoningDiscovery === "known")
      .map((model) => [model.model, model] as const),
  );
  return models.map((model) => {
    const source =
      model.reasoningDiscovery === "unknown"
        ? known.get(model.model)
        : undefined;
    return source === undefined
      ? model
      : {
          ...model,
          reasoningDiscovery: source.reasoningDiscovery,
          supportedReasoningEfforts: source.supportedReasoningEfforts,
          defaultReasoningEffort: source.defaultReasoningEffort,
        };
  });
}

function nextGood(
  entry: CatalogEntry,
  args: {
    fingerprint: string;
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
    fetchedAt: number;
  },
): CatalogGood {
  const previous =
    entry.good?.fingerprint === args.fingerprint
      ? [...entry.good.models, ...entry.good.selectedOnlyModels]
      : [];
  const models = keepDiscoveredReasoning(previous, args.models);
  const selectedOnlyModels = keepDiscoveredReasoning(
    previous,
    args.selectedOnlyModels,
  );
  return {
    fingerprint: args.fingerprint,
    models,
    selectedOnlyModels,
    modelsJson: JSON.stringify(models),
    selectedOnlyModelsJson: JSON.stringify(selectedOnlyModels),
    fetchedAt: args.fetchedAt,
  };
}

function currentState(entry: CatalogEntry, fingerprint: string) {
  const good = entry.good?.fingerprint === fingerprint ? entry.good : null;
  const failure =
    entry.failure?.fingerprint === fingerprint ? entry.failure : null;
  const servable =
    failure === null || failure.code === "timeout" || failure.code === "failed"
      ? good
      : null;
  return { good, failure, servable };
}

function pickerView(entry: CatalogEntry, fingerprint: string): string {
  const { failure, servable } = currentState(entry, fingerprint);
  if (servable !== null) {
    return `catalog:${servable.modelsJson}\0${servable.selectedOnlyModelsJson}`;
  }
  return failure === null
    ? "none"
    : `error:${failure.code}\0${failure.detail ?? ""}`;
}

function lacksRequiredModel(
  good: CatalogGood,
  requiredModel: string | null,
): boolean {
  if (requiredModel === null) {
    return good.models.length === 0;
  }
  return ![...good.models, ...good.selectedOnlyModels].some(
    (entry) => entry.model === requiredModel,
  );
}

function retainsDroppedModels(providerId: string): boolean {
  return providerId === "acp-opencode";
}

function catalogModelIdSet(
  models: readonly AvailableModel[],
  selectedOnlyModels: readonly AvailableModel[],
): Set<string> {
  const ids = new Set<string>();
  for (const model of models) {
    ids.add(model.model);
  }
  for (const model of selectedOnlyModels) {
    ids.add(model.model);
  }
  return ids;
}

function mergeRetainedModels(
  previous: CatalogGood,
  models: AvailableModel[],
  selectedOnlyModels: AvailableModel[],
): {
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
  droppedCount: number;
  addedCount: number;
} | null {
  const nextIds = catalogModelIdSet(models, selectedOnlyModels);
  const previousIds = catalogModelIdSet(
    previous.models,
    previous.selectedOnlyModels,
  );
  const droppedIds = new Set([...previousIds].filter((id) => !nextIds.has(id)));
  if (droppedIds.size === 0) {
    return null;
  }
  const previousDefault = [
    ...previous.models,
    ...previous.selectedOnlyModels,
  ].find((model) => model.isDefault)?.model;
  const defaultLingering =
    previousDefault !== undefined && droppedIds.has(previousDefault);
  const clearDefault = (model: AvailableModel): AvailableModel =>
    defaultLingering && model.isDefault
      ? { ...model, isDefault: false }
      : model;
  const mergedModels = models.map(clearDefault);
  const mergedSelectedOnlyModels = selectedOnlyModels.map(clearDefault);
  const seen = new Set(nextIds);
  for (const model of previous.models) {
    if (!droppedIds.has(model.model) || seen.has(model.model)) {
      continue;
    }
    seen.add(model.model);
    mergedModels.push(model);
  }
  for (const model of previous.selectedOnlyModels) {
    if (!droppedIds.has(model.model) || seen.has(model.model)) {
      continue;
    }
    seen.add(model.model);
    mergedSelectedOnlyModels.push(model);
  }
  return {
    models: mergedModels,
    selectedOnlyModels: mergedSelectedOnlyModels,
    droppedCount: droppedIds.size,
    addedCount: [...nextIds].filter((id) => !previousIds.has(id)).length,
  };
}

function evaluate(
  entry: CatalogEntry,
  fingerprint: string,
  access: ProviderModelCatalogAccess,
  now: number,
  refreshed: boolean,
): CatalogDecision {
  const { failure, servable } = currentState(entry, fingerprint);
  const active = failure !== null && now - failure.failedAt < FAILURE_TTL_MS;
  if (servable !== null) {
    const stale = !refreshed && !active && now - servable.fetchedAt >= FRESH_MS;
    if (
      stale &&
      access.kind === "validation" &&
      lacksRequiredModel(servable, access.requiredModel)
    ) {
      return { kind: "wait" };
    }
    return {
      kind: "serve",
      result: {
        kind: "catalog",
        models: servable.models,
        selectedOnlyModels: servable.selectedOnlyModels,
      },
      backgroundRefresh: stale,
    };
  }
  if (refreshed) {
    return {
      kind: "serve",
      result:
        failure === null
          ? { kind: "error", code: "failed", detail: entry.unavailableDetail }
          : { kind: "error", code: failure.code, detail: failure.detail },
      backgroundRefresh: false,
    };
  }
  if (access.kind === "validation" || failure === null) {
    return { kind: "wait" };
  }
  if (active || failure.code === "timeout") {
    return {
      kind: "serve",
      result: { kind: "error", code: failure.code, detail: failure.detail },
      backgroundRefresh: !active,
    };
  }
  return { kind: "wait" };
}

function markEntryStale(entry: CatalogEntry): void {
  entry.failure = null;
  entry.unavailableDetail = null;
  entry.selectedModels.clear();
  if (entry.good !== null) {
    entry.good.fetchedAt = 0;
  }
  if (entry.refresh !== null) {
    entry.refresh.markedStale = true;
  }
}

export function createProviderModelCatalogStore(options: {
  now: () => number;
  pushCoalesceMs: number;
  memoryEntryLimit: number;
}): ProviderModelCatalogStore {
  const entries = new Map<string, CatalogEntry>();
  const pendingPushByHost = new Map<string, ReturnType<typeof setTimeout>>();

  function loadStoredGood(
    deps: Pick<WorkSessionDeps, "db">,
    key: ProviderModelCatalogRowKey,
  ): CatalogGood | null {
    const row = getStoredProviderModelCatalog(deps.db, key);
    if (row === null) {
      return null;
    }
    const models = parseStoredModels(row.modelsJson);
    const selectedOnlyModels = parseStoredModels(row.selectedOnlyModelsJson);
    if (models === null || selectedOnlyModels === null) {
      return null;
    }
    return {
      fingerprint: row.fingerprint,
      models,
      selectedOnlyModels,
      modelsJson: row.modelsJson,
      selectedOnlyModelsJson: row.selectedOnlyModelsJson,
      fetchedAt: row.fetchedAt,
    };
  }

  function loadEntry(
    deps: Pick<WorkSessionDeps, "db">,
    key: ProviderModelCatalogRowKey,
  ): CatalogEntry {
    const mapKey = entryMapKey(key);
    const existing = entries.get(mapKey);
    if (existing !== undefined) {
      entries.delete(mapKey);
      entries.set(mapKey, existing);
      return existing;
    }
    const entry: CatalogEntry = {
      key,
      good: loadStoredGood(deps, key),
      failure: null,
      unavailableDetail: null,
      refresh: null,
      selectedModels: new Map(),
    };
    entries.set(mapKey, entry);
    for (const [victimKey, victim] of entries) {
      if (entries.size <= options.memoryEntryLimit) {
        break;
      }
      if (victim !== entry && victim.refresh === null) {
        victim.selectedModels.clear();
        entries.delete(victimKey);
      }
    }
    return entry;
  }

  function schedulePush(deps: WorkSessionDeps, hostId: string): void {
    if (pendingPushByHost.has(hostId)) {
      return;
    }
    const timer = setTimeout(() => {
      pendingPushByHost.delete(hostId);
      deps.hub.notifyHost(hostId, ["provider-model-catalog-changed"]);
    }, options.pushCoalesceMs);
    timer.unref?.();
    pendingPushByHost.set(hostId, timer);
  }

  function persistGood(
    deps: WorkSessionDeps,
    key: ProviderModelCatalogRowKey,
    good: CatalogGood,
  ): void {
    if (isServerMoveFrozen(deps.db)) {
      return;
    }
    try {
      const host = getHost(deps.db, key.hostId);
      if (
        host === null ||
        host.destroyedAt !== null ||
        host.type === "ephemeral"
      ) {
        return;
      }
      replaceStoredProviderModelCatalog(deps.db, {
        row: {
          ...key,
          fingerprint: good.fingerprint,
          modelsJson: good.modelsJson,
          selectedOnlyModelsJson: good.selectedOnlyModelsJson,
          fetchedAt: good.fetchedAt,
        },
        pruneWorkspaceRowsFetchedBefore:
          key.scopeKey === ""
            ? null
            : good.fetchedAt - WORKSPACE_ROW_RETENTION_MS,
      });
    } catch (error) {
      deps.logger.warn(
        {
          hostId: key.hostId,
          providerId: key.providerId,
          ...runtimeErrorLogFields(deps.config, error),
        },
        "Failed to persist provider model catalog",
      );
    }
  }

  function settle(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    refresh: CatalogRefresh,
    settlement: RefreshSettlement,
  ): void {
    const { hostId, providerId, scopeKey } = entry.key;
    const now = options.now();
    const log = (
      level: "info" | "warn" | "error",
      fields: Record<string, unknown>,
    ): void => {
      deps.logger[level](
        {
          hostId,
          providerId,
          scope: scopeKey === "" ? "host" : "workspace",
          durationMs: now - refresh.startedAt,
          ...fields,
        },
        "Provider model catalog refresh settled",
      );
    };
    if (entry.refresh !== refresh) {
      log("info", { outcome: "superseded", changed: false });
      return;
    }
    entry.refresh = null;
    const before = pickerView(entry, refresh.fingerprint);
    let level: "info" | "warn" | "error" = "info";
    let fields: Record<string, unknown>;
    if (settlement.ok) {
      const previousGood =
        entry.good?.fingerprint === refresh.fingerprint ? entry.good : null;
      const merged =
        previousGood !== null && retainsDroppedModels(providerId)
          ? mergeRetainedModels(
              previousGood,
              settlement.models,
              settlement.selectedOnlyModels,
            )
          : null;
      const models = merged?.models ?? settlement.models;
      const selectedOnlyModels =
        merged?.selectedOnlyModels ?? settlement.selectedOnlyModels;
      entry.good = nextGood(entry, {
        fingerprint: refresh.fingerprint,
        models,
        selectedOnlyModels,
        fetchedAt: refresh.markedStale ? 0 : now,
      });
      entry.failure = null;
      entry.unavailableDetail = null;
      persistGood(deps, entry.key, entry.good);
      const modelCount = models.length + selectedOnlyModels.length;
      fields =
        merged === null
          ? { outcome: "success", modelCount }
          : {
              outcome: "merged",
              droppedCount: merged.droppedCount,
              addedCount: merged.addedCount,
              modelCount,
            };
    } else {
      const { error } = settlement;
      const errorFields =
        error instanceof ApiError
          ? expectedFallbackErrorLogFields(error)
          : runtimeErrorLogFields(deps.config, error);
      if (
        isHostUnavailableApiError(error) ||
        refresh.sessionId !== deps.hub.getDaemonSessionIdForHost(hostId)
      ) {
        entry.unavailableDetail = toProviderModelCatalogFailureDetail(error);
        log("info", {
          outcome: "host_unavailable",
          changed: false,
          ...errorFields,
        });
        return;
      }
      const code =
        error instanceof ApiError &&
        (error.status === 502 || error.status === 504)
          ? toProviderModelCatalogFailureCode(error)
          : null;
      entry.failure = {
        fingerprint: refresh.fingerprint,
        code: code ?? "failed",
        detail: toProviderModelCatalogFailureDetail(error),
        failedAt: now,
      };
      entry.unavailableDetail = null;
      level = code === null ? "error" : "warn";
      fields = { outcome: code ?? "failed", ...errorFields };
    }
    const changed = before !== pickerView(entry, refresh.fingerprint);
    if (changed) {
      schedulePush(deps, hostId);
    }
    log(level, { ...fields, changed });
  }

  function startRefresh(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    launch: CatalogLaunch,
  ): Promise<void> {
    const { hostId, providerId, scopeKey } = entry.key;
    const refresh: CatalogRefresh = {
      fingerprint: launch.fingerprint,
      sessionId: deps.hub.getDaemonSessionIdForHost(hostId),
      startedAt: options.now(),
      markedStale: false,
      promise: Promise.resolve(),
    };
    entry.refresh = refresh;
    refresh.promise = callHostOnlineRpc(deps, {
      hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "provider.list_models",
        providerId,
        ...(scopeKey === "" ? {} : { cwd: scopeKey }),
        bridgeLaunch: launch.bridgeLaunch,
        contributedEnv: launch.contributedEnv,
      },
    }).then(
      (result) =>
        settle(deps, entry, refresh, {
          ok: true,
          models: result.models,
          selectedOnlyModels: result.selectedOnlyModels,
        }),
      (error: unknown) => settle(deps, entry, refresh, { ok: false, error }),
    );
    return refresh.promise;
  }

  function joinOrStartRefresh(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    launch: CatalogLaunch,
  ): Promise<void> {
    return entry.refresh?.fingerprint === launch.fingerprint
      ? entry.refresh.promise
      : startRefresh(deps, entry, launch);
  }

  async function refineSelectedModel(
    deps: WorkSessionDeps,
    entry: CatalogEntry,
    launch: CatalogLaunch,
    selectedModel: string,
  ): Promise<void> {
    const { fingerprint, bridgeLaunch, contributedEnv } = launch;
    const good = currentState(entry, fingerprint).servable;
    const model = [
      ...(good?.models ?? []),
      ...(good?.selectedOnlyModels ?? []),
    ].find((model) => model.model === selectedModel);
    if (model === undefined || model.reasoningDiscovery === "known") return;
    const existing = entry.selectedModels.get(selectedModel);
    if (
      existing?.fingerprint === fingerprint &&
      options.now() < existing.expiresAt
    ) {
      return existing.promise;
    }
    const refresh: CatalogRefresh & { expiresAt: number } = {
      expiresAt: Infinity,
      fingerprint,
      sessionId: deps.hub.getDaemonSessionIdForHost(entry.key.hostId),
      startedAt: options.now(),
      markedStale: false,
      promise: Promise.resolve(),
    };
    entry.selectedModels.set(selectedModel, refresh);
    refresh.promise = (async () => {
      let answered = false;
      try {
        const result = await callHostOnlineRpc(deps, {
          hostId: entry.key.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "provider.list_models",
            providerId: entry.key.providerId,
            bridgeLaunch,
            contributedEnv,
            selectedModel,
            ...(entry.key.scopeKey === "" ? {} : { cwd: entry.key.scopeKey }),
          },
        });
        if (
          entry.selectedModels.get(selectedModel) !== refresh ||
          refresh.markedStale ||
          refresh.sessionId !==
            deps.hub.getDaemonSessionIdForHost(entry.key.hostId) ||
          entry.good?.fingerprint !== fingerprint
        )
          return;
        answered = true;
        const discovered = [
          ...result.models,
          ...result.selectedOnlyModels,
        ].filter(
          (candidate) =>
            candidate.model === selectedModel &&
            candidate.reasoningDiscovery === "known",
        );
        const current = [
          ...entry.good.models,
          ...entry.good.selectedOnlyModels,
        ].find((candidate) => candidate.model === selectedModel);
        if (
          discovered.length === 0 ||
          current?.reasoningDiscovery !== "unknown"
        )
          return;
        const models = keepDiscoveredReasoning(discovered, entry.good.models);
        const selectedOnlyModels = keepDiscoveredReasoning(
          discovered,
          entry.good.selectedOnlyModels,
        );
        entry.good = {
          ...entry.good,
          models,
          selectedOnlyModels,
          modelsJson: JSON.stringify(models),
          selectedOnlyModelsJson: JSON.stringify(selectedOnlyModels),
        };
        persistGood(deps, entry.key, entry.good);
        schedulePush(deps, entry.key.hostId);
      } catch (error) {
        deps.logger.warn(
          {
            providerId: entry.key.providerId,
            selectedModel,
            ...runtimeErrorLogFields(deps.config, error),
          },
          "Selected model reasoning discovery failed",
        );
      } finally {
        refresh.expiresAt = answered
          ? Infinity
          : options.now() + FAILURE_TTL_MS;
      }
    })();
    return refresh.promise;
  }

  return {
    getCachedModel(deps, args) {
      const provider = deps.providerRegistry.get(args.providerId)?.info;
      if (provider === undefined) return null;
      const scopeKeys = providerModelCatalogDependsOnWorkspace(
        provider.capabilities.modelCatalogScope,
      )
        ? args.workspacePaths
        : [""];
      for (const scopeKey of scopeKeys) {
        const key = {
          hostId: args.hostId,
          providerId: args.providerId,
          scopeKey,
        };
        const good =
          entries.get(entryMapKey(key))?.good ?? loadStoredGood(deps, key);
        const model = [
          ...(good?.models ?? []),
          ...(good?.selectedOnlyModels ?? []),
        ].find((candidate) => candidate.model === args.model);
        if (model !== undefined) return model;
      }
      return null;
    },

    async remember(deps, args) {
      const launch = await resolveCatalogLaunch({
        hostId: args.hostId,
        providerId: args.provider.id,
        bridgeLaunch: requireBridgeLaunchForProviderId(deps, args.provider.id),
      });
      const entry = loadEntry(deps, {
        hostId: args.hostId,
        providerId: args.provider.id,
        scopeKey:
          args.cwd !== null &&
          providerModelCatalogDependsOnWorkspace(
            args.provider.capabilities.modelCatalogScope,
          )
            ? args.cwd
            : "",
      });
      const before = pickerView(entry, launch.fingerprint);
      entry.refresh = null;
      entry.failure = null;
      entry.unavailableDetail = null;
      entry.good = nextGood(entry, {
        fingerprint: launch.fingerprint,
        models: args.models,
        selectedOnlyModels: args.selectedOnlyModels,
        fetchedAt: options.now(),
      });
      persistGood(deps, entry.key, entry.good);
      if (before !== pickerView(entry, launch.fingerprint)) {
        schedulePush(deps, args.hostId);
      }
    },

    async read(deps, args) {
      const launch = await resolveCatalogLaunch({
        hostId: args.hostId,
        providerId: args.provider.id,
        bridgeLaunch: requireBridgeLaunchForProviderId(deps, args.provider.id),
      });
      const { fingerprint } = launch;
      const entry = loadEntry(deps, {
        hostId: args.hostId,
        providerId: args.provider.id,
        scopeKey:
          args.cwd !== null &&
          providerModelCatalogDependsOnWorkspace(
            args.provider.capabilities.modelCatalogScope,
          )
            ? args.cwd
            : "",
      });
      for (let refreshed = false; ; refreshed = true) {
        const decision = evaluate(
          entry,
          fingerprint,
          args.access,
          options.now(),
          refreshed,
        );
        if (decision.kind === "serve") {
          if (decision.backgroundRefresh) {
            void joinOrStartRefresh(deps, entry, launch);
          }
          if (decision.result.kind === "catalog" && args.access.selectedModel) {
            await refineSelectedModel(
              deps,
              entry,
              launch,
              args.access.selectedModel,
            );
            const latest = currentState(entry, fingerprint).servable;
            if (latest !== null)
              return {
                kind: "catalog",
                models: latest.models,
                selectedOnlyModels: latest.selectedOnlyModels,
              };
          }
          return decision.result;
        }
        await joinOrStartRefresh(deps, entry, launch);
      }
    },

    async refreshForPrewarm(deps, args) {
      const bridgeLaunch = resolveBridgeLaunchForProviderId(
        deps,
        args.provider.id,
      );
      if (bridgeLaunch === null) {
        return;
      }
      const launch = await resolveCatalogLaunch({
        hostId: args.hostId,
        providerId: args.provider.id,
        bridgeLaunch,
      });
      const { fingerprint } = launch;
      const entry = loadEntry(deps, {
        hostId: args.hostId,
        providerId: args.provider.id,
        scopeKey: "",
      });
      if (entry.refresh?.fingerprint === fingerprint) {
        return;
      }
      const { good, failure } = currentState(entry, fingerprint);
      const lastAttemptAt = Math.max(
        good?.fetchedAt ?? Number.NEGATIVE_INFINITY,
        failure?.failedAt ?? Number.NEGATIVE_INFINITY,
      );
      if (options.now() - lastAttemptAt < PREWARM_MIN_AGE_MS) {
        return;
      }
      await startRefresh(deps, entry, launch);
    },

    clearFailure(hostId, providerId) {
      for (const entry of entries.values()) {
        if (
          entry.key.hostId === hostId &&
          entry.key.providerId === providerId
        ) {
          entry.failure = null;
          entry.unavailableDetail = null;
        }
      }
    },

    markAllStale() {
      for (const entry of entries.values()) markEntryStale(entry);
    },

    markHostStale(hostId) {
      for (const entry of entries.values()) {
        if (entry.key.hostId === hostId) markEntryStale(entry);
      }
    },

    forgetHost(deps, hostId) {
      for (const [mapKey, entry] of entries) {
        if (entry.key.hostId === hostId) {
          entry.refresh = null;
          entry.selectedModels.clear();
          entries.delete(mapKey);
        }
      }
      const timer = pendingPushByHost.get(hostId);
      if (timer !== undefined) {
        clearTimeout(timer);
        pendingPushByHost.delete(hostId);
      }
      deleteStoredProviderModelCatalogsForHost(deps.db, hostId);
    },
  };
}
