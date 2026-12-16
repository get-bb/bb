import type { AiTask } from "@bb/domain";
import type { ServiceClient } from "@get-bb/plugin";
import type { AiServices, AiResult } from "@get-bb/plugin/ai-services";
import type { SetAiServiceSelectionRequest } from "@bb/server-contract";
import type { LoggedWorkSessionDeps } from "../../types.js";
import {
  catalogTaskAvailable,
  runCatalogTextTask,
  runCatalogVoiceTask,
  type AiTaskOutcome,
  type AiTaskDeps,
} from "./ai-tasks.js";
import { readAiCatalog, selectCatalogModel } from "./ai-selection.js";

export const AI_CORE_CONSUMER = "@bb/ai-client";
type Deps = AiTaskDeps & {
  hub: Pick<LoggedWorkSessionDeps["hub"], "notifySystem">;
};
type TextInput = Parameters<typeof runCatalogTextTask>[1];
type VoiceInput = Parameters<typeof runCatalogVoiceTask>[1];
type Client = Omit<
  ServiceClient<typeof AiServices>,
  "complete" | "transcribe"
> & {
  complete(input: TextInput): Promise<AiResult>;
  transcribe(input: VoiceInput): Promise<AiResult>;
};
export interface AiBinding {
  client: Client;
  signal: AbortSignal;
}

function result(outcome: AiTaskOutcome<string>): AiResult {
  if (!outcome.ok) return outcome;
  const { pluginId, id, displayName } = outcome.service;
  return {
    ok: true,
    service: { pluginId, id, displayName },
    value: outcome.value,
    durationMs: outcome.durationMs,
  };
}

export function catalogClient(deps: Deps): Client {
  return {
    list: () => readAiCatalog(deps),
    select: (input) => selectCatalogModel(deps, input),
    available: (task) => catalogTaskAvailable(deps, task),
    complete: async (input) => result(await runCatalogTextTask(deps, input)),
    transcribe: async (input) => result(await runCatalogVoiceTask(deps, input)),
  };
}

function selected(deps: Deps) {
  const binding = deps.aiServices.current();
  return binding?.client ?? catalogClient(deps);
}

export function buildAiServicesView(deps: Deps) {
  return selected(deps).list();
}

export function updateAiServiceSelection(
  deps: Deps,
  input: SetAiServiceSelectionRequest,
) {
  return selected(deps).select(input);
}

export function isAiTaskAvailable(deps: Deps, task: AiTask) {
  return selected(deps).available(task);
}

async function execute(
  deps: Deps,
  call: (client: Client) => Promise<AiResult>,
): Promise<AiResult> {
  const binding = deps.aiServices.current();
  if (!binding) return call(catalogClient(deps));
  const start = Date.now();
  try {
    return await call(binding.client);
  } catch (error) {
    if (!binding.signal.aborted) throw error;
    return {
      ok: false,
      reason: "cancelled",
      message: "The request was cancelled",
      durationMs: Date.now() - start,
    };
  }
}

export function runTextAiTask(deps: Deps, args: TextInput) {
  return execute(deps, (client) => client.complete(args));
}

export function runVoiceAiTask(deps: Deps, args: VoiceInput) {
  return execute(deps, (client) => client.transcribe(args));
}
