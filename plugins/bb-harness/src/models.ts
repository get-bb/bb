import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Credential,
  Model,
  ModelThinkingLevel,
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
import {
  ECHO_CONTEXT_WINDOW,
  ECHO_MODEL_ID,
  ECHO_PROVIDER,
} from "./echo-model.js";
import { accountPoolRequestOptions } from "./sign-ins/account-pool.js";
import { reason } from "./sign-ins/flows.js";
import { inOfferedOrder, nameOf } from "./sign-ins/providers.js";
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

export interface OfferedModel {
  id: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
  defaultReasoningEffort: string;
  isDefault: boolean;
}

export interface AgentSettings {
  model: ModelRef;
  thinkingLevel?: ModelThinkingLevel;
}

export interface AgentModels {
  readonly models: Models;
  list(): OfferedModel[];
  refFor(model: string | null | undefined): ModelRef;
  settingsFor(options: {
    model?: string | undefined;
    reasoningLevel?: string | undefined;
  }): AgentSettings;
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
  });
  for (const provider of args.echo.getProviders()) {
    inner.setProvider(provider);
  }

  function sync(): void {
    for (const provider of args.providers()) {
      if (inner.getProvider(provider.id) === undefined) {
        inner.setProvider(provider);
      }
    }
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

  return {
    models,

    list() {
      sync();
      const records = args.store.records();
      const listed: OfferedModel[] = [];
      for (const provider of args.providers()) {
        const record = records[provider.id];
        if (record === undefined) {
          continue;
        }
        const handled =
          record.type === "oauth" ? provider.auth.oauth : provider.auth.apiKey;
        if (handled === undefined) {
          continue;
        }
        for (const model of inOfferedOrder(provider.getModels())) {
          listed.push(offered(model, provider));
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
      return listed;
    },

    refFor,

    settingsFor(options) {
      sync();
      const ref = refFor(options.model);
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
      if (
        inner.getProvider(providerId) === undefined ||
        args.store.records()[providerId] === undefined
      ) {
        return undefined;
      }
      const auth = await inner.getAuth(providerId, signal ? { signal } : {});
      return auth === undefined ? undefined : args.store.read(providerId);
    },
  };
}
