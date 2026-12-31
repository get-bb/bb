import { System, type AiServiceDeclaration } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { createFakePluginHost } from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { afterEach, expect, it, vi } from "vitest";
import { createCodexAiService } from "./ai-service.js";
import { transcribeCodexVoice } from "./ai/chatgpt-client.js";
import { CodexAi, codexAiTranscribeInputSchema } from "./ai/host-contract.js";

vi.mock("./ai/codex-auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ai/codex-auth.js")>()),
  readCodexAuthCredentials: async () => ({
    type: "chatgpt",
    accessToken: "synthetic-test-token",
    accountId: "synthetic-test-account",
    accountEmail: null,
    expired: false,
    planType: null,
    isFedrampAccount: false,
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("returns a transcript when the endpoint responds after 64 seconds", async () => {
  const responseMs = 64_000;
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance"],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_input, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Missing request cancellation signal");
      return new Promise<Response>((resolve, reject) => {
        const abort = () => {
          clearTimeout(responseTimer);
          reject(new DOMException("Request aborted", "AbortError"));
        };
        const responseTimer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve(Response.json({ text: "A completed voice note" }));
        }, responseMs);
        signal.addEventListener("abort", abort, { once: true });
      });
    }),
  );
  const { bb } = createFakePluginHost({
    sdk: { system: { config: async () => ({ primaryHostId: "host-1" }) } },
    experimental_callHostRpc: async (call) => ({
      ok: true,
      text: await transcribeCodexVoice(
        codexAiTranscribeInputSchema.parse(call.input),
        call.signal ?? new AbortController().signal,
      ),
    }),
  });
  let service: AiServiceDeclaration | undefined;
  await startPlugin(
    definePlugin({
      inject: [CodexAi, System],
      apply(ctx) {
        service = createCodexAiService(ctx);
      },
    }),
    { bb },
  );
  if (!service?.transcribe) throw new Error("Missing voice service");

  const result = service
    .transcribe(
      new File(["synthetic audio"], "note.webm", { type: "audio/webm" }),
      { signal: new AbortController().signal, hint: null },
    )
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(responseMs);
  await expect(result).resolves.toBe("A completed voice note");
});
