import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Credential,
  Model,
  ModelThinkingLevel,
  ModelsStore,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
  clampThinkingLevel,
  createModels,
  getSupportedThinkingLevels,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai/models";
import type { ModelRef } from "@earendil-works/pi-durable";
import { askingLongestCache, type PayloadHook } from "./cache-lifetimes.js";
import type { CatalogRefreshResult } from "./catalog-refresh.js";
import {
  ECHO_CONTEXT_WINDOW,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import { accountPoolRequestOptions } from "./sign-ins/account-pool.js";
import {
  accountLabel,
  accountOptionId,
  accountProvider,
  providerOfAccount,
} from "./sign-ins/accounts.js";
import { reason } from "./sign-ins/flows.js";
import { partitionOfferedModels } from "./model-order.js";
import { nameOf } from "./sign-ins/providers.js";
import type { SignInStore } from "./sign-ins/store.js";

export const WHERE_TO_SIGN_IN = "Settings, Plugins, bb harness";

const NO_ENVIRONMENT = {
  env: async () => undefined,
  fileExists: async () => false,
};

const LEVELS_FROM_PI: Partial<Record<ModelThinkingLevel, string>> = {
  off: "none",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};
const LEVELS_TO_PI = new Map<string, ModelThinkingLevel>(
  Object.entries(LEVELS_FROM_PI).map(([pi, bb]) => [
    bb,
    pi as ModelThinkingLevel,
  ]),
);
const LEVEL_WORDS: Record<string, string> = {
  none: "No extended thinking",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
};
const REFUSED_SIGN_IN =
  /\b(?:401|403)\b|authenticat|unauthori[sz]ed|invalid[ _-]?(?:x-)?api[ _-]?key|invalid bearer|permission_error|oauth token/iu;

export interface AccountOption {
  id: string;
  label: string;
  type: "select";
  value: string;
  values: { id: string; label: string; description?: string }[];
}

export interface OfferedModel {
  id: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
  defaultReasoningEffort: string;
  isDefault: boolean;
  sessionOptions?: AccountOption[];
}

export interface ModelChoices {
  model?: string | undefined;
  reasoningLevel?: string | undefined;
  sessionOptions?: Readonly<Record<string, string | boolean>> | undefined;
}

export interface AgentSettings {
  model: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
}

export interface OfferedModelCatalog {
  models: OfferedModel[];
  selectedOnlyModels: OfferedModel[];
}

export interface AgentModels {
  readonly models: Models;
  list(): OfferedModel[];
  listCatalog(): OfferedModelCatalog;
  refreshCatalog(signal?: AbortSignal): Promise<CatalogRefreshResult>;
  refFor(model: string | null | undefined): ModelRef;
  settingsFor(options: ModelChoices, current?: ModelRef): AgentSettings;
  accountOptionsFor(model: ModelRef): AccountOption[];
  contextWindowOf(model: ModelRef): number | null;
  credentialFor(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<Credential | undefined>;
}

export interface AgentModelsArgs {
  echo: Models;
  offerEcho: () => boolean;
  providers: () => readonly Provider[];
  store: SignInStore;
  catalogs?: ModelsStore | undefined;
}

function windowWords(contextWindow: number): string {
  if (contextWindow >= 1_000_000) {
    const millions = contextWindow / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M context`;
  }
  return `${Math.round(contextWindow / 1_000)}K context`;
}

function failedMessage(model: Model<Api>, text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: text,
    timestamp: Date.now(),
  } as AssistantMessage;
}

export function notSignedInMessage(providerName: string): string {
  return `Not signed in to ${providerName}. Sign in under ${WHERE_TO_SIGN_IN}, then send the message again.`;
}

export function createAgentModels(args: AgentModelsArgs): AgentModels {
  const inner = createModels({
    credentials: args.store,
    authContext: NO_ENVIRONMENT,
    ...(args.catalogs === undefined ? {} : { modelsStore: args.catalogs }),
  });
  for (const provider of args.echo.getProviders()) {
    inner.setProvider(provider);
  }

  function sync(): void {
    const bases = new Map<string, Provider>();
    for (const provider of args.providers()) {
      bases.set(provider.id, provider);
      if (inner.getProvider(provider.id) === undefined) {
        inner.setProvider(provider);
      }
    }
    for (const accountId of Object.keys(args.store.records())) {
      const base = bases.get(providerOfAccount(accountId));
      if (base === undefined || accountId === base.id) {
        continue;
      }
      const index = args.store
        .accounts(base.id)
        .findIndex((account) => account.id === accountId);
      const label = accountLabel(
        args.store.accounts(base.id)[index]?.label,
        index,
      );
      const name = `${nameOf(base)} (${label})`;
      if (inner.getProvider(accountId)?.name !== name) {
        inner.setProvider(accountProvider(base, accountId, name));
      }
    }
  }

  function usableAccounts(provider: Provider) {
    return args.store
      .accounts(provider.id)
      .filter((account) =>
        account.type === "oauth"
          ? provider.auth.oauth !== undefined
          : provider.auth.apiKey !== undefined,
      );
  }

  function baseOf(providerId: string): Provider | undefined {
    return args
      .providers()
      .find((provider) => provider.id === providerOfAccount(providerId));
  }

  function defaultAccountOf(provider: Provider): string | undefined {
    const usable = usableAccounts(provider);
    const chosen = args.store.defaultAccount(provider.id);
    return usable.find((account) => account.id === chosen)?.id ?? usable[0]?.id;
  }

  function accountOption(
    provider: Provider,
    value: string,
  ): AccountOption | undefined {
    const usable = usableAccounts(provider);
    if (usable.length < 2) {
      return undefined;
    }
    const all = args.store.accounts(provider.id);
    const chosen = args.store.defaultAccount(provider.id);
    return {
      id: accountOptionId(provider.id),
      label: `${nameOf(provider)} account`,
      type: "select",
      value: usable.some((account) => account.id === value)
        ? value
        : (defaultAccountOf(provider) ?? value),
      values: usable.map((account) => ({
        id: account.id,
        label: accountLabel(
          account.label,
          all.findIndex((kept) => kept.id === account.id),
        ),
        ...(account.id === chosen
          ? { description: "The account new threads use" }
          : {}),
      })),
    };
  }

  function providerName(providerId: string): string {
    const provider = inner.getProvider(providerId);
    return provider === undefined ? providerId : nameOf(provider);
  }

  function withAdvice(model: Model<Api>, message: AssistantMessage) {
    const said = message.errorMessage;
    if (
      message.stopReason !== "error" ||
      said === undefined ||
      !REFUSED_SIGN_IN.test(said)
    ) {
      return message;
    }
    const name = providerName(model.provider);
    return {
      ...message,
      errorMessage: `${name} refused the request: ${said}\n\nIf the sign-in is no longer good, sign in to ${name} again under ${WHERE_TO_SIGN_IN}, then send the message again.`,
    };
  }

  async function before(
    model: Model<Api>,
    signal: AbortSignal | undefined,
  ): Promise<string | null> {
    sync();
    const name = providerName(model.provider);
    if (inner.getProvider(model.provider) === undefined) {
      return `This thread's model is from "${model.provider}", which this server no longer offers. Pick another model.`;
    }
    const kept = await args.store.read(model.provider);
    if (kept === undefined) {
      return notSignedInMessage(name);
    }
    try {
      const auth = await inner.getAuth(model, signal ? { signal } : {});
      if (auth === undefined) {
        return notSignedInMessage(name);
      }
    } catch (error) {
      if (signal?.aborted === true) {
        throw error;
      }
      await args.store.markRanOut(model.provider).catch(() => undefined);
      return `The sign-in to ${name} has run out and could not be renewed (${reason(error)}). Sign in to ${name} again under ${WHERE_TO_SIGN_IN}, then send the message again.`;
    }
    return null;
  }

  type StreamName = "stream" | "streamSimple";
  interface StreamOptions {
    signal?: AbortSignal;
    sessionId?: string;
    onPayload?: PayloadHook;
  }
  type InnerStream = (
    model: Model<Api>,
    context: never,
    options?: StreamOptions,
  ) => AsyncIterable<AssistantMessageEvent> & {
    result(): Promise<AssistantMessage>;
  };

  function guarded(name: StreamName) {
    const make = inner[name].bind(inner) as unknown as InnerStream;
    return (model: Model<Api>, context: never, options?: StreamOptions) => {
      if (model.provider === ECHO_PROVIDER) {
        return make(model, context, options);
      }
      const outer = createAssistantMessageEventStream();
      const fail = (text: string): void => {
        const message = failedMessage(model, text);
        outer.push({ type: "error", reason: "error", error: message });
        outer.end(message);
      };
      void (async () => {
        try {
          const problem = await before(model, options?.signal);
          if (problem !== null) {
            fail(problem);
            return;
          }
          const made = make(model, context, {
            ...options,
            ...accountPoolRequestOptions(model, options?.sessionId),
            onPayload: askingLongestCache(options?.onPayload),
          });
          for await (const event of made) {
            if (event.type === "error") {
              const error = withAdvice(model, event.error);
              outer.push({ ...event, error });
              outer.end(error);
              return;
            }
            outer.push(event);
          }
          outer.end(withAdvice(model, await made.result()));
        } catch (error) {
          if (options?.signal?.aborted === true) {
            const message = {
              ...failedMessage(model, ""),
              stopReason: "aborted" as const,
            };
            delete message.errorMessage;
            outer.push({ type: "error", reason: "aborted", error: message });
            outer.end(message);
            return;
          }
          fail(reason(error));
        }
      })();
      return outer;
    };
  }

  const streams: Record<string, unknown> = {
    stream: guarded("stream"),
    streamSimple: guarded("streamSimple"),
  };
  const models = new Proxy(inner, {
    get(target, key) {
      if (typeof key === "string" && key in streams) {
        return streams[key];
      }
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function"
        ? (value as (...asked: unknown[]) => unknown).bind(target)
        : value;
    },
  });

  function refFor(model: string | null | undefined): ModelRef {
    if (model === null || model === undefined || model === ECHO_MODEL_ID) {
      return { provider: ECHO_PROVIDER, modelId: ECHO_MODEL_ID };
    }
    const at = model.indexOf("/");
    return at <= 0
      ? { provider: ECHO_PROVIDER, modelId: model }
      : { provider: model.slice(0, at), modelId: model.slice(at + 1) };
  }

  function offered(model: Model<Api>, provider: Provider): OfferedModel {
    const levels = model.reasoning
      ? getSupportedThinkingLevels(model)
          .map((level) => LEVELS_FROM_PI[level])
          .filter((level): level is string => level !== undefined)
      : [];
    const efforts = levels.length === 0 ? ["none"] : levels;
    return {
      id: `${model.provider}/${model.id}`,
      displayName: model.name,
      description: `${nameOf(provider)}, ${windowWords(model.contextWindow)}`,
      supportedReasoningEfforts: efforts.map((level) => ({
        reasoningEffort: level,
        description: LEVEL_WORDS[level] ?? level,
      })),
      defaultReasoningEffort: efforts.includes("medium")
        ? "medium"
        : (efforts[0] ?? "none"),
      isDefault: false,
    };
  }

  function listCatalog(): OfferedModelCatalog {
    sync();
    const listed: OfferedModel[] = [];
    const selectedOnlyModels: OfferedModel[] = [];
    for (const provider of args.providers()) {
      const chosen = defaultAccountOf(provider);
      if (chosen === undefined) {
        continue;
      }
      const option = accountOption(provider, chosen);
      const { primary, selectedOnly } = partitionOfferedModels(
        provider.getModels(),
      );
      for (const model of primary) {
        listed.push({
          ...offered(model, provider),
          ...(option === undefined ? {} : { sessionOptions: [option] }),
        });
      }
      for (const model of selectedOnly) {
        selectedOnlyModels.push({
          ...offered(model, provider),
          ...(option === undefined ? {} : { sessionOptions: [option] }),
        });
      }
    }
    if (args.offerEcho()) {
      listed.push({
        id: ECHO_MODEL_ID,
        displayName: "Echo",
        description:
          "A scripted model for development that needs no sign-in: it repeats the message.",
        supportedReasoningEfforts: [
          { reasoningEffort: "medium", description: "Medium" },
        ],
        defaultReasoningEffort: "medium",
        isDefault: false,
      });
    }
    const first = listed[0];
    if (first !== undefined) {
      listed[0] = { ...first, isDefault: true };
    }
    return { models: listed, selectedOnlyModels };
  }

  return {
    models,

    list() {
      return listCatalog().models;
    },

    listCatalog,

    async refreshCatalog(signal) {
      sync();
      const before = JSON.stringify(listCatalog());
      const result = await inner.refresh({
        allowNetwork: true,
        ...(signal === undefined ? {} : { signal }),
      });
      return {
        changed: JSON.stringify(listCatalog()) !== before,
        errors: result.errors,
      };
    },

    refFor,

    settingsFor(options, current) {
      sync();
      const named = refFor(options.model);
      const base = baseOf(named.provider);
      let ref = named;
      if (base !== undefined && named.provider !== ECHO_PROVIDER) {
        const usable = new Set(
          usableAccounts(base).map((account) => account.id),
        );
        const picked = options.sessionOptions?.[accountOptionId(base.id)];
        const account =
          typeof picked === "string" && usable.has(picked)
            ? picked
            : current !== undefined &&
                providerOfAccount(current.provider) === base.id &&
                usable.has(current.provider)
              ? current.provider
              : defaultAccountOf(base);
        ref = { provider: account ?? base.id, modelId: named.modelId };
      }
      const model = inner.getModel(ref.provider, ref.modelId);
      const asked =
        options.reasoningLevel === undefined
          ? undefined
          : LEVELS_TO_PI.get(options.reasoningLevel);
      if (model === undefined || asked === undefined || !model.reasoning) {
        return { model: ref };
      }
      return { model: ref, thinkingLevel: clampThinkingLevel(model, asked) };
    },

    accountOptionsFor(ref) {
      sync();
      const options: AccountOption[] = [];
      for (const provider of args.providers()) {
        const option = accountOption(
          provider,
          providerOfAccount(ref.provider) === provider.id
            ? ref.provider
            : (defaultAccountOf(provider) ?? provider.id),
        );
        if (option !== undefined) {
          options.push(option);
        }
      }
      return options;
    },

    contextWindowOf(ref) {
      if (ref.provider === ECHO_PROVIDER) {
        return (
          inner.getModel(ref.provider, ref.modelId)?.contextWindow ??
          ECHO_CONTEXT_WINDOW
        );
      }
      sync();
      return inner.getModel(ref.provider, ref.modelId)?.contextWindow ?? null;
    },

    async credentialFor(providerId, signal) {
      sync();
      const base = baseOf(providerId);
      const accountId =
        base === undefined
          ? undefined
          : providerId === base.id
            ? defaultAccountOf(base)
            : providerId;
      if (
        accountId === undefined ||
        inner.getProvider(accountId) === undefined ||
        args.store.records()[accountId] === undefined
      ) {
        return undefined;
      }
      const auth = await inner.getAuth(accountId, signal ? { signal } : {});
      return auth === undefined ? undefined : args.store.read(accountId);
    },
  };
}
