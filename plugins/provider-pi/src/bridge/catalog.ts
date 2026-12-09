import {
  experimental_buildProviderCliEnv as buildProviderCliEnv,
  type AvailableModel,
} from "@get-bb/plugin-sdk/provider-bridge";
import { resolve } from "node:path";
import {
  createPiModelContextWindowResolverFrom,
  type PiModelContextWindowResolver,
} from "../delta-translation.js";
import { buildPiAvailableModels, type PiCatalogModel } from "../model-list.js";
import {
  PiRpcChild,
  PiRpcChildExitedError,
  PiRpcTimeoutError,
  type PiRpcChildExitInfo,
} from "./rpc-child.js";

const REFRESH_MODELS_TIMEOUT_MS = 5_000;

const EXTENDED_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

interface PiRpcModel {
  id: string;
  name?: string;
  provider: string;
  input?: unknown;
  reasoning?: boolean;
  contextWindow?: number;
  thinkingLevelMap?: Record<string, string | null | undefined>;
}

export function getSupportedThinkingLevels(
  model: Pick<PiRpcModel, "reasoning" | "thinkingLevelMap">,
): string[] {
  if (!model.reasoning) {
    return ["off"];
  }
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) {
      return false;
    }
    if (level === "xhigh" || level === "max") {
      return mapped !== undefined;
    }
    return true;
  });
}

function toCatalogModel(model: PiRpcModel): PiCatalogModel | undefined {
  if (
    typeof model.id !== "string" ||
    model.id.length === 0 ||
    typeof model.provider !== "string" ||
    model.provider.length === 0
  ) {
    return undefined;
  }
  return {
    id: model.id,
    input: Array.isArray(model.input)
      ? model.input.filter(
          (entry): entry is string => typeof entry === "string",
        )
      : [],
    name: typeof model.name === "string" ? model.name : model.id,
    provider: model.provider,
    reasoning: model.reasoning === true,
    supportedThinkingLevels: getSupportedThinkingLevels(model),
  };
}

export interface PiCatalog {
  listModels(): Promise<{
    models: AvailableModel[];
    selectedOnlyModels: AvailableModel[];
  }>;
  rawModels(): Promise<PiRpcModel[]>;
  probe(): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

const catalogsByKey = new Map<string, Promise<PiCatalog>>();

function catalogKey(
  cwd: string,
  envVars: Readonly<Record<string, string>>,
): string {
  return JSON.stringify([
    resolve(cwd),
    Object.entries(envVars).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  ]);
}

function catalogCliEnv(
  envVars: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const env = buildProviderCliEnv(envVars);
  delete env.PI_BB_TOOLS_FILE;
  return env;
}

async function spawnCatalog(
  cwd: string,
  extensionPath: string,
  envVars: Readonly<Record<string, string>>,
  touch: () => void,
): Promise<PiCatalog> {
  interface CatalogChildGeneration {
    child: PiRpcChild;
    ready: Promise<Record<string, unknown>>;
    served: boolean;
    refreshing: Promise<void> | null;
    channelRequest(method: string, timeoutMs: number): Promise<unknown>;
    getModelScope():
      | { scopedModelIds: string[]; defaultModelId?: string }
      | undefined;
  }

  let generation: CatalogChildGeneration | null = null;
  const spawnGeneration = (): CatalogChildGeneration => {
    let modelScope:
      | { scopedModelIds: string[]; defaultModelId?: string }
      | undefined;
    let settleModelScopeRequest: (() => void) | undefined;
    const pendingReplies = new Map<
      string,
      { resolve: (result: unknown) => void; reject: (error: Error) => void }
    >();
    let nextReplyId = 0;
    let exitInfo: PiRpcChildExitInfo | null = null;
    const acceptModelScope = (value: Record<string, unknown>): void => {
      const scopedModelIds = Array.isArray(value.scopedModelIds)
        ? value.scopedModelIds.filter(
            (id): id is string => typeof id === "string",
          )
        : [];
      modelScope = {
        scopedModelIds,
        defaultModelId:
          typeof value.defaultModelId === "string"
            ? value.defaultModelId
            : undefined,
      };
    };
    const child = new PiRpcChild({
      cwd,
      env: catalogCliEnv(envVars),
      args: ["--mode", "rpc", "--no-session", "--extension", extensionPath],
      onEvent: () => {},
      onChannelMessage: (message) => {
        if (message.kind === "model-scope") {
          acceptModelScope(message);
          return;
        }
        if (
          message.kind === "reply" &&
          message.id === "catalog-model-scope" &&
          typeof message.result === "object" &&
          message.result !== null
        ) {
          acceptModelScope(message.result as Record<string, unknown>);
          settleModelScopeRequest?.();
          settleModelScopeRequest = undefined;
        }
        if (message.kind !== "reply" || typeof message.id !== "string") {
          return;
        }
        const pending = pendingReplies.get(message.id);
        if (pending === undefined) {
          return;
        }
        pendingReplies.delete(message.id);
        if (typeof message.error === "string") {
          pending.reject(new Error(message.error));
        } else {
          pending.resolve(message.result);
        }
      },
      onExit: (info) => {
        exitInfo = info;
        for (const [, pending] of pendingReplies) {
          pending.reject(new PiRpcChildExitedError(info));
        }
        pendingReplies.clear();
      },
      recordThreadId: null,
    });
    const channelRequest = (
      method: string,
      timeoutMs: number,
    ): Promise<unknown> => {
      if (exitInfo !== null) {
        return Promise.reject(new PiRpcChildExitedError(exitInfo));
      }
      nextReplyId += 1;
      const id = `catalog-${nextReplyId}`;
      return new Promise((resolveReply, rejectReply) => {
        const timeout = setTimeout(() => {
          pendingReplies.delete(id);
          rejectReply(
            new PiRpcTimeoutError(`pi did not answer ${method} in time`),
          );
        }, timeoutMs);
        timeout.unref?.();
        pendingReplies.set(id, {
          resolve: (result) => {
            clearTimeout(timeout);
            resolveReply(result);
          },
          reject: (error) => {
            clearTimeout(timeout);
            rejectReply(error);
          },
        });
        child.sendChannel({ kind: "request", id, method });
      });
    };
    const ready = (async (): Promise<Record<string, unknown>> => {
      try {
        const data = await child.requestOk({ type: "get_state" });
        await new Promise<void>((resolveScope) => {
          const timeout = setTimeout(resolveScope, 2_000);
          timeout.unref?.();
          settleModelScopeRequest = () => {
            clearTimeout(timeout);
            resolveScope();
          };
          child.sendChannel({
            kind: "request",
            id: "catalog-model-scope",
            method: "model-scope",
          });
        });
        return typeof data === "object" && data !== null
          ? (data as Record<string, unknown>)
          : {};
      } catch (error) {
        child.kill();
        await child.waitForExit();
        throw error;
      }
    })();
    return {
      child,
      ready,
      served: false,
      refreshing: null,
      channelRequest,
      getModelScope: () => modelScope,
    };
  };
  const activeGeneration = (): CatalogChildGeneration => {
    if (generation === null || generation.child.exited) {
      generation = spawnGeneration();
    }
    return generation;
  };
  const refreshModels = async (
    active: CatalogChildGeneration,
  ): Promise<void> => {
    let reason: string;
    try {
      const reply = (await active.channelRequest(
        "refresh-models",
        REFRESH_MODELS_TIMEOUT_MS,
      )) as { refreshed?: unknown; reason?: unknown } | null | undefined;
      if (reply?.refreshed === true) {
        return;
      }
      reason =
        typeof reply?.reason === "string" ? reply.reason : "not refreshed";
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    process.stderr.write(
      `pi bridge: restarting the model catalog child: ${reason}\n`,
    );
    active.child.kill();
    throw new PiRpcChildExitedError(await active.child.waitForExit());
  };
  const ensureFreshModels = (active: CatalogChildGeneration): Promise<void> => {
    if (!active.served) {
      return Promise.resolve();
    }
    active.refreshing ??= refreshModels(active).finally(() => {
      active.refreshing = null;
    });
    return active.refreshing;
  };
  const fetchRawFrom = async (
    active: CatalogChildGeneration,
  ): Promise<PiRpcModel[]> => {
    await active.ready;
    await ensureFreshModels(active);
    const data = (await active.child.requestOk({
      type: "get_available_models",
    })) as { models?: unknown[] } | undefined;
    active.served = true;
    touch();
    return (data?.models ?? []).filter(
      (entry): entry is PiRpcModel =>
        typeof entry === "object" && entry !== null,
    );
  };
  const fetchGeneration = async (): Promise<{
    active: CatalogChildGeneration;
    raw: PiRpcModel[];
  }> => {
    const first = activeGeneration();
    try {
      return { active: first, raw: await fetchRawFrom(first) };
    } catch (error) {
      if (!(error instanceof PiRpcChildExitedError)) {
        throw error;
      }
      const active = activeGeneration();
      return { active, raw: await fetchRawFrom(active) };
    }
  };
  const fetchRaw = async (): Promise<PiRpcModel[]> =>
    (await fetchGeneration()).raw;
  const probe = async (): Promise<Record<string, unknown>> =>
    activeGeneration().ready;
  await probe();
  return {
    async listModels() {
      const { active, raw } = await fetchGeneration();
      const models: PiCatalogModel[] = [];
      for (const model of raw) {
        const catalogModel = toCatalogModel(model);
        if (catalogModel) {
          models.push(catalogModel);
        } else {
          process.stderr.write(
            `pi bridge: skipped an incomplete model from provider "${String(model.provider)}"\n`,
          );
        }
      }
      const modelScope = active.getModelScope();
      return buildPiAvailableModels({
        models,
        scopedModelIds: modelScope?.scopedModelIds,
        preferredDefaultId: modelScope?.defaultModelId,
      });
    },
    rawModels: fetchRaw,
    probe,
    async close() {
      const activeChild = generation?.child;
      if (activeChild === undefined) return;
      activeChild.kill();
      await activeChild.waitForExit();
    },
  };
}

function catalogIdleMs(): number {
  const configured = Number(process.env.BB_PI_CATALOG_IDLE_MS);
  return Number.isFinite(configured) && configured > 0
    ? configured
    : 5 * 60_000;
}
const catalogIdleTimers = new Map<string, ReturnType<typeof setTimeout>>();

function touchCatalog(key: string): void {
  const existing = catalogIdleTimers.get(key);
  if (existing) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    catalogIdleTimers.delete(key);
    const catalog = catalogsByKey.get(key);
    catalogsByKey.delete(key);
    void catalog?.then((entry) => entry.close()).catch(() => undefined);
  }, catalogIdleMs());
  timer.unref?.();
  catalogIdleTimers.set(key, timer);
}

export function getPiCatalog(
  cwd: string,
  extensionPath: string,
  envVars: Readonly<Record<string, string>>,
): Promise<PiCatalog> {
  const key = catalogKey(cwd, envVars);
  const existing = catalogsByKey.get(key);
  if (existing) {
    return existing;
  }
  const created = spawnCatalog(resolve(cwd), extensionPath, envVars, () =>
    touchCatalog(key),
  ).catch((error: unknown) => {
    catalogsByKey.delete(key);
    throw error;
  });
  catalogsByKey.set(key, created);
  return created;
}

export async function closeAllPiCatalogs(): Promise<void> {
  for (const [, timer] of catalogIdleTimers) {
    clearTimeout(timer);
  }
  catalogIdleTimers.clear();
  const catalogs = [...catalogsByKey.values()];
  catalogsByKey.clear();
  await Promise.all(
    catalogs.map((catalog) =>
      catalog.then((entry) => entry.close()).catch(() => undefined),
    ),
  );
}

export function createLiveContextWindowResolver(): {
  resolve: PiModelContextWindowResolver;
  learn(models: readonly PiRpcModel[]): void;
} {
  const known = new Map<string, PiRpcModel>();
  let resolver = createPiModelContextWindowResolverFrom([]);
  return {
    resolve: (lastAssistant) => resolver(lastAssistant),
    learn(models) {
      let changed = false;
      for (const model of models) {
        if (typeof model.contextWindow !== "number") {
          continue;
        }
        const key = `${model.provider}\0${model.id}`;
        if (!known.has(key)) {
          known.set(key, model);
          changed = true;
        }
      }
      if (changed) {
        resolver = createPiModelContextWindowResolverFrom(
          [...known.values()].map((model) => ({
            id: model.id,
            provider: model.provider,
            contextWindow: model.contextWindow,
          })),
        );
      }
    },
  };
}
