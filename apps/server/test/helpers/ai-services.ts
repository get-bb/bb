import type {
  PluginAiCompleteOptions,
  PluginAiServiceStatus,
  PluginAiTranscribeOptions,
} from "@get-bb/plugin-sdk";
import { createProvider } from "@get-bb/plugin-sdk/internal/graph-runtime";
import type { GraphService } from "@get-bb/plugin-sdk/internal/graph-contract";
import { AiServices as Contract } from "@get-bb/plugin/experimental";
import { createAiServices as createPluginServices } from "bb-plugin-bb--ai-services/services";
import {
  createAiServices,
  type AiServices,
} from "../../src/services/ai/ai-services.js";

export interface FakeCompleteCall {
  prompt: string;
  options: PluginAiCompleteOptions;
}

export interface FakeTranscribeCall {
  audio: File;
  options: PluginAiTranscribeOptions;
}

export interface RegisterFakeAiServiceArgs {
  id?: string;
  displayName?: string;
  pluginId?: string;
  complete?:
    | ((prompt: string, options: PluginAiCompleteOptions) => Promise<string>)
    | null;
  transcribe?:
    | ((audio: File, options: PluginAiTranscribeOptions) => Promise<string>)
    | null;
  status?: (() => Promise<PluginAiServiceStatus>) | null;
}

export function createTestAiServices(changed: () => void): AiServices {
  const aiServices = createAiServices({ changed });
  const { signal } = new AbortController();
  const { provider, provided } = createProvider(
    Contract as unknown as GraphService,
    createPluginServices({
      log: { info: () => {}, warn: () => {} },
      stored: undefined,
      save: async () => {},
      changed: () => void provided.emit("changed", undefined),
    }),
    {
      plugin: "bb--ai-services",
      signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: async (_label, run) => run(),
      invalidate: () => {},
      publish: () => {},
    },
  );
  aiServices.connect(provider);
  return aiServices;
}

export function registerFakeAiService(
  aiServices: Pick<AiServices, "declare">,
  args: RegisterFakeAiServiceArgs = {},
): {
  completeCalls: FakeCompleteCall[];
  transcribeCalls: FakeTranscribeCall[];
  dispose(): void;
} {
  const completeCalls: FakeCompleteCall[] = [];
  const transcribeCalls: FakeTranscribeCall[] = [];
  const { complete, transcribe, status } = args;
  const registration = aiServices.declare(args.pluginId ?? "fake-ai-plugin", {
    id: args.id ?? "fake-ai",
    displayName: args.displayName ?? "Fake AI",
    ...(complete === null
      ? {}
      : {
          complete: async (prompt, options) => {
            completeCalls.push({ prompt, options });
            return complete ? complete(prompt, options) : "Fake reply";
          },
        }),
    ...(transcribe === null
      ? {}
      : {
          transcribe: async (audio, options) => {
            transcribeCalls.push({ audio, options });
            return transcribe ? transcribe(audio, options) : "fake transcript";
          },
        }),
    ...(status ? { status } : {}),
  });
  return { completeCalls, transcribeCalls, dispose: registration.dispose };
}
