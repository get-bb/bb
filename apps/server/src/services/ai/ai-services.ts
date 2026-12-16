import {
  defaultAiServiceSelections,
  type AiTask,
  type AiTextTask,
} from "@bb/domain";
import type { Client } from "@get-bb/plugin";
import type { AiServices as Contract } from "@get-bb/plugin/experimental";
import type { GraphProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import { experimental_BbHttpError as BbHttpError } from "@get-bb/plugin-sdk";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ApiError } from "../../errors.js";

type Api = Client<typeof Contract>;
type Declaration = Parameters<Api["register"]>[0];
export type AiReply = Awaited<ReturnType<Api["complete"]>>;
export type AiFailureReason = Extract<AiReply, { ok: false }>["reason"];

const UNAVAILABLE = "The AI services plugin is not running";

export interface AiServices {
  connect(provider: GraphProvider | undefined): void;
  declare(pluginId: string, declaration: Declaration): { dispose(): void };
  available(task: AiTask): boolean;
  complete(
    input: {
      task: AiTextTask;
      prompt: string;
      label: string;
      log?: Readonly<Record<string, string>>;
    },
    options?: { signal?: AbortSignal },
  ): Promise<AiReply>;
  list: Api["list"];
  select: Api["select"];
  test: Api["test"];
  transcribe: Api["transcribe"];
}

interface Offer {
  readonly pluginId: string;
  readonly declaration: Declaration;
  registered?: { dispose(): void };
}

async function answered<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof BbHttpError)) throw error;
    const message: unknown = Reflect.get(Object(error.body), "message");
    throw new ApiError(
      error.status as ContentfulStatusCode,
      error.code ?? "internal_error",
      typeof message === "string" ? message : error.message,
      error.status === 504,
    );
  }
}

export function createAiServices({ changed }: { changed(): void }): AiServices {
  const offers = new Set<Offer>();
  let active: { provider: GraphProvider; api: Api } | undefined;
  let lifetime = new AbortController();

  const clientFor = (provider: GraphProvider, plugin: string) =>
    provider.client({
      plugin,
      signal: lifetime.signal,
      order: "",
      live: () => !lifetime.signal.aborted,
      invoke: async (_label, run) => run(),
    }) as Api;
  const offer = (item: Offer) => {
    if (active)
      item.registered = clientFor(active.provider, item.pluginId).register(
        item.declaration,
      );
  };
  const api = () => {
    if (!active) throw new ApiError(501, "not_configured", UNAVAILABLE);
    return active.api;
  };

  return {
    connect(provider) {
      lifetime.abort();
      lifetime = new AbortController();
      active = provider && { provider, api: clientFor(provider, "bb") };
      if (provider)
        provider.listen(
          "changed",
          {
            plugin: "bb",
            signal: lifetime.signal,
            order: "",
            live: () => true,
            invoke: async (_label, run) => run(),
          },
          changed,
          undefined,
          lifetime.signal,
        );
      for (const item of offers) {
        item.registered = undefined;
        offer(item);
      }
      changed();
    },
    declare(pluginId, declaration) {
      const item: Offer = { pluginId, declaration };
      offers.add(item);
      offer(item);
      return {
        dispose() {
          if (offers.delete(item)) item.registered?.dispose();
        },
      };
    },
    available: (task) => active?.api.available(task) ?? false,
    complete: async (input, options) =>
      active
        ? active.api.complete(input, options)
        : {
            ok: false,
            reason: "unavailable",
            message: UNAVAILABLE,
            durationMs: 0,
          },
    list: async (options) =>
      active
        ? active.api.list(options)
        : { selections: { ...defaultAiServiceSelections }, services: [] },
    select: async (input) => answered(api().select(input)),
    test: async (input) => answered(api().test(input)),
    transcribe: async (input) => answered(api().transcribe(input)),
  };
}
