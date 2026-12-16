import { catalogClient, type Client } from "@bb/ai-services-plugin";
import type { AiTask } from "@bb/domain";
import type { AiResult } from "@get-bb/plugin/ai-services";
import type { SetAiServiceSelectionRequest } from "@bb/server-contract";
import { aiHost, type AiDeps } from "./ai-host.js";

export const AI_CORE_CONSUMER = "@bb/ai-client";
type TextInput = Parameters<Client["complete"]>[0];
type VoiceInput = Parameters<Client["transcribe"]>[0];

export interface AiBinding {
  client: Client;
  signal: AbortSignal;
}

function selected(deps: AiDeps) {
  const binding = deps.aiServices.current();
  return binding?.client ?? catalogClient(aiHost(deps));
}

export function buildAiServicesView(deps: AiDeps) {
  return selected(deps).list();
}

export function updateAiServiceSelection(
  deps: AiDeps,
  input: SetAiServiceSelectionRequest,
) {
  return selected(deps).select(input);
}

export function isAiTaskAvailable(deps: AiDeps, task: AiTask) {
  return selected(deps).available(task);
}

async function execute(
  deps: AiDeps,
  call: (client: Client) => Promise<AiResult>,
): Promise<AiResult> {
  const binding = deps.aiServices.current();
  if (!binding) return call(catalogClient(aiHost(deps)));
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

export function runTextAiTask(deps: AiDeps, args: TextInput) {
  return execute(deps, (client) => client.complete(args));
}

export function runVoiceAiTask(deps: AiDeps, args: VoiceInput) {
  return execute(deps, (client) => client.transcribe(args));
}
