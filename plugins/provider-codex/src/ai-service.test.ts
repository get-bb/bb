import { System, type AiServiceDeclaration } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import {
  createFakePluginHost,
  type ExperimentalFakeHostRpcCall,
} from "@get-bb/plugin/bb-only/testing";
import { startPlugin } from "@get-bb/plugin/bb-only/testing";
import { describe, expect, it } from "vitest";
import { createCodexAiService } from "./ai-service.js";
import { CodexAi, type CodexAiTextResult } from "./ai/host-contract.js";

async function setup(
  answer: (call: ExperimentalFakeHostRpcCall) => CodexAiTextResult,
) {
  const { bb, harness } = createFakePluginHost({
    sdk: { system: { config: async () => ({ primaryHostId: "host-1" }) } },
    experimental_callHostRpc: answer,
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
  if (service?.complete === undefined || service.transcribe === undefined) {
    throw new Error("Codex did not register a complete and transcribe service");
  }
  return {
    complete: service.complete,
    transcribe: service.transcribe,
    calls: harness.inspection.experimental_hostRpcCalls,
  };
}

function modelOf(call: ExperimentalFakeHostRpcCall): unknown {
  return (call.input as { model?: unknown }).model;
}

describe("Codex AI service", () => {
  it("retries with GPT-5.6 Luna after a rate limit", async () => {
    const codex = await setup((call) =>
      modelOf(call) === "gpt-6-luna"
        ? { ok: false, code: "rate_limited", message: "Slow down" }
        : { ok: true, text: "Fix login bug" },
    );
    const controller = new AbortController();
    const { signal } = controller;

    await expect(codex.complete("Write a title", { signal })).resolves.toBe(
      "Fix login bug",
    );
    expect(codex.calls.map(modelOf)).toEqual(["gpt-6-luna", "gpt-5.6-luna"]);
    expect(codex.calls.map((call) => call.input)).toEqual([
      { model: "gpt-6-luna", prompt: "Write a title", timeoutMs: 5_000 },
      { model: "gpt-5.6-luna", prompt: "Write a title", timeoutMs: 5_000 },
    ]);
    expect(codex.calls.some((call) => call.signal?.aborted)).toBe(false);
    controller.abort();
    expect(codex.calls.every((call) => call.signal?.aborted)).toBe(true);
  });

  it("stops at a failure another model cannot fix", async () => {
    const codex = await setup(() => ({
      ok: false,
      code: "auth_required",
      message: "Run codex login",
    }));

    await expect(
      codex.complete("Write a title", {
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("Run codex login");
    expect(codex.calls).toHaveLength(1);
  });

  it("does not try the next model once bb has cancelled", async () => {
    const controller = new AbortController();
    const codex = await setup(() => {
      controller.abort();
      return { ok: false, code: "service_unavailable", message: "Overloaded" };
    });

    await expect(
      codex.complete("Write a title", { signal: controller.signal }),
    ).rejects.toThrow("Overloaded");
    expect(codex.calls).toHaveLength(1);
  });

  it("refuses a recording over 20 MB before calling the host", async () => {
    const codex = await setup(() => ({ ok: true, text: "unused" }));
    const audio = new File(
      [new Uint8Array(20 * 1024 * 1024 + 1)],
      "long.webm",
      { type: "audio/webm" },
    );

    await expect(
      codex.transcribe(audio, {
        signal: new AbortController().signal,
        hint: null,
      }),
    ).rejects.toThrow("Recordings over 20 MB are too large to transcribe");
    expect(codex.calls).toEqual([]);
  });
});
