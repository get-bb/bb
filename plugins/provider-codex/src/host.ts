import os from "node:os";
import { definePlugin } from "@get-bb/plugin/host";
import {
  completeCodexInference,
  transcribeCodexVoice,
} from "./ai/chatgpt-client.js";
import { readCodexAuthCredentials } from "./ai/codex-auth.js";
import { AiServiceFailure, toAiServiceFailure } from "./ai/failure.js";
import {
  CodexAi,
  type CodexAiStatus,
  type CodexAiTextResult,
} from "./ai/host-contract.js";
import { CodexNativeRoots, resolveCodexNativeRoots } from "./native-roots.js";

export { experimental_providerBridge } from "./bridge/bridge.js";

async function textResult(work: Promise<string>): Promise<CodexAiTextResult> {
  try {
    return { ok: true, text: await work };
  } catch (error) {
    return toAiServiceFailure(error);
  }
}

export default definePlugin({
  provides: [CodexAi, CodexNativeRoots],
  apply(ctx) {
    ctx.provide(CodexNativeRoots, {
      resolveNativeRoots: () =>
        resolveCodexNativeRoots({ homeDir: os.homedir(), env: process.env }),
    });
    ctx.provide(CodexAi, {
      complete: (input, call) =>
        textResult(completeCodexInference(input, call.signal)),
      transcribe: (input, call) =>
        textResult(transcribeCodexVoice(input, call.signal)),
      status: async (): Promise<CodexAiStatus> => {
        try {
          const credentials = await readCodexAuthCredentials(process.env);
          if (credentials.type === "chatgpt" && credentials.expired) {
            return {
              ready: false,
              message:
                "Your Codex session expired. Run `codex login` on the primary machine to sign in",
            };
          }
          return { ready: true };
        } catch (error) {
          return {
            ready: false,
            message:
              error instanceof AiServiceFailure &&
              error.detailCode !== "codex_auth_missing"
                ? error.message
                : "Run `codex login` on the primary machine to sign in",
          };
        }
      },
    });
  },
});
