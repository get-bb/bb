import type { LoggedWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { isAiTaskAvailable, runVoiceAiTask } from "./ai-routing.js";

interface TranscribeVoiceInputArgs {
  file: File;
  prompt?: string;
  signal: AbortSignal;
}

export function resolveVoiceTranscriptionEnabled(
  deps: LoggedWorkSessionDeps,
): boolean {
  return isAiTaskAvailable(deps, "voice");
}

export async function transcribeVoiceInput(
  deps: LoggedWorkSessionDeps,
  args: TranscribeVoiceInputArgs,
): Promise<string> {
  const outcome = await runVoiceAiTask(deps, args);
  if (outcome.ok) {
    return outcome.value;
  }
  switch (outcome.reason) {
    case "off":
    case "unavailable":
      throw new ApiError(501, "not_configured", outcome.message);
    case "timeout":
      throw new ApiError(
        504,
        "transcription_timeout",
        "Voice transcription timed out",
        true,
      );
    case "failed":
      throw new ApiError(502, "provider_rpc_error", outcome.message);
    case "cancelled":
      throw new ApiError(400, "cancelled", "Voice transcription was cancelled");
  }
}
