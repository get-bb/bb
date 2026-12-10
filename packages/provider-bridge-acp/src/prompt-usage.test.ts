import type { ThreadEventTokenUsageBreakdown } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { grokPromptUsageFromResult } from "./dialect.js";
import {
  breakdownFromPromptUsage,
  nextPromptTokenUsage,
  promptUsageFromResult,
} from "./prompt-usage.js";

describe("promptUsageFromResult", () => {
  it("reads usage from a prompt result and ignores results without it", () => {
    expect(promptUsageFromResult({ stopReason: "end_turn" })).toBeUndefined();
    expect(
      promptUsageFromResult({ stopReason: "end_turn", usage: null }),
    ).toBeUndefined();
    expect(
      promptUsageFromResult({
        stopReason: "end_turn",
        usage: { inputTokens: -1 },
      }),
    ).toBeUndefined();
    expect(
      promptUsageFromResult({
        stopReason: "end_turn",
        usage: { totalTokens: 3, inputTokens: 2, outputTokens: 1 },
      }),
    ).toMatchObject({ totalTokens: 3, inputTokens: 2, outputTokens: 1 });
  });
});

describe("breakdownFromPromptUsage", () => {
  it("takes cache out of input when the agent counts it inside (Copilot CLI 1.0.106)", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 22869,
        outputTokens: 4,
        totalTokens: 22873,
        thoughtTokens: 0,
        cachedReadTokens: 0,
        cachedWriteTokens: 22865,
      }),
    ).toEqual({
      totalTokens: 22873,
      inputTokens: 4,
      cachedInputTokens: 22865,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 22865,
      outputTokens: 4,
      reasoningOutputTokens: 0,
    });
  });

  it("keeps input as sent when cache is counted beside it (OpenCode 2.2.4)", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 208,
        outputTokens: 273,
        totalTokens: 36558,
        cachedReadTokens: 36077,
      }),
    ).toEqual({
      totalTokens: 36558,
      inputTokens: 208,
      cachedInputTokens: 36077,
      cacheReadInputTokens: 36077,
      cacheWriteInputTokens: 0,
      outputTokens: 273,
      reasoningOutputTokens: 0,
    });
  });

  it("keeps input as sent with cache reads and writes beside it (claude-agent-acp 0.99.1)", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 2,
        outputTokens: 4,
        cachedReadTokens: 11268,
        cachedWriteTokens: 23034,
        totalTokens: 34308,
      }),
    ).toMatchObject({
      inputTokens: 2,
      cacheReadInputTokens: 11268,
      cacheWriteInputTokens: 23034,
      cachedInputTokens: 34302,
    });
  });

  it("keeps thought tokens as part of output, not added to the total (codex-acp 2.5.0)", () => {
    expect(
      breakdownFromPromptUsage({
        totalTokens: 10827,
        inputTokens: 10773,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        outputTokens: 54,
        thoughtTokens: 40,
      }),
    ).toEqual({
      totalTokens: 10827,
      inputTokens: 10773,
      cachedInputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 54,
      reasoningOutputTokens: 40,
    });
  });

  it("adds thought tokens to output when the total counts them separately (OpenCode 2.2.4)", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 8806,
        outputTokens: 57,
        totalTokens: 9162,
        thoughtTokens: 43,
        cachedReadTokens: 256,
      }),
    ).toEqual({
      totalTokens: 9162,
      inputTokens: 8806,
      cachedInputTokens: 256,
      cacheReadInputTokens: 256,
      cacheWriteInputTokens: 0,
      outputTokens: 100,
      reasoningOutputTokens: 43,
    });
  });

  it("recognizes cache beside input when the total also counts thought tokens", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 200,
        outputTokens: 50,
        totalTokens: 1260,
        thoughtTokens: 10,
        cachedReadTokens: 1000,
      }),
    ).toMatchObject({
      inputTokens: 200,
      outputTokens: 60,
      reasoningOutputTokens: 10,
    });
  });

  it("does not subtract cache that is larger than input when the total fits neither convention", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 999,
        cachedReadTokens: 100,
      }),
    ).toMatchObject({ inputTokens: 10, cacheReadInputTokens: 100 });
  });

  it("reads Antigravity 1.5.16 usage, which counts thoughts inside output (live probe)", () => {
    expect(
      breakdownFromPromptUsage({
        inputTokens: 10019,
        outputTokens: 24,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        thoughtTokens: 22,
        totalTokens: 10043,
      }),
    ).toEqual({
      totalTokens: 10043,
      inputTokens: 10019,
      cachedInputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 24,
      reasoningOutputTokens: 22,
    });
    expect(
      breakdownFromPromptUsage({
        inputTokens: 2147,
        outputTokens: 7,
        cachedReadTokens: 10025,
        cachedWriteTokens: 0,
        thoughtTokens: 5,
        totalTokens: 12179,
      }),
    ).toEqual({
      totalTokens: 12179,
      inputTokens: 2147,
      cachedInputTokens: 10025,
      cacheReadInputTokens: 10025,
      cacheWriteInputTokens: 0,
      outputTokens: 7,
      reasoningOutputTokens: 5,
    });
  });
});

describe("nextPromptTokenUsage", () => {
  const usage = (input: number, output: number) => ({
    inputTokens: input,
    outputTokens: output,
    totalTokens: input + output,
  });

  it("sums per-turn usage into a running total", () => {
    const first = nextPromptTokenUsage(null, usage(100, 10));
    expect(first).toMatchObject({
      last: { inputTokens: 100 },
      total: { inputTokens: 100 },
    });
    expect(nextPromptTokenUsage(first.total, usage(30, 5))).toMatchObject({
      last: { inputTokens: 30, outputTokens: 5, totalTokens: 35 },
      total: { inputTokens: 130, outputTokens: 15, totalTokens: 145 },
    });
    expect(first.total.inputTokens).toBe(100);
  });
});

describe("grokPromptUsageFromResult", () => {
  const grokResult = (usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedReadTokens: number;
    reasoningTokens: number;
  }) => ({
    stopReason: "end_turn",
    _meta: {
      usage: {
        ...usage,
        cacheCreationTokens: 0,
        modelCalls: 1,
        numTurns: 1,
      },
    },
  });
  const results = [
    grokResult({
      inputTokens: 25_293,
      outputTokens: 31,
      totalTokens: 25_324,
      cachedReadTokens: 1_664,
      reasoningTokens: 30,
    }),
    grokResult({
      inputTokens: 25_483,
      outputTokens: 31,
      totalTokens: 25_514,
      cachedReadTokens: 25_216,
      reasoningTokens: 30,
    }),
    grokResult({
      inputTokens: 25_542,
      outputTokens: 29,
      totalTokens: 25_571,
      cachedReadTokens: 25_472,
      reasoningTokens: 28,
    }),
  ];

  it("reads _meta.usage, which the top-level reader does not see", () => {
    expect(promptUsageFromResult(results[0])).toBeUndefined();
    expect(grokPromptUsageFromResult(results[0])).toEqual({
      inputTokens: 25_293,
      outputTokens: 31,
      totalTokens: 25_324,
      cachedReadTokens: 1_664,
      cachedWriteTokens: 0,
      thoughtTokens: 30,
    });
  });

  it("ignores results without a complete _meta.usage", () => {
    expect(grokPromptUsageFromResult({ stopReason: "end_turn" })).toBe(
      undefined,
    );
    expect(
      grokPromptUsageFromResult({
        stopReason: "end_turn",
        _meta: { usage: { inputTokens: 17_504, totalTokens: 17_531 } },
      }),
    ).toBeUndefined();
    expect(grokPromptUsageFromResult(null)).toBeUndefined();
  });

  it("maps three recorded Grok Build 1.0.106 turns to the session total grok usage reports (live probe)", () => {
    let total: ThreadEventTokenUsageBreakdown | null = null;
    const lasts: ThreadEventTokenUsageBreakdown[] = [];
    for (const result of results) {
      const usage = grokPromptUsageFromResult(result);
      expect(usage).toBeDefined();
      const next = nextPromptTokenUsage(total, usage!);
      total = next.total;
      lasts.push(next.last);
    }
    expect(lasts).toEqual([
      {
        totalTokens: 25_324,
        inputTokens: 23_629,
        cachedInputTokens: 1_664,
        cacheReadInputTokens: 1_664,
        cacheWriteInputTokens: 0,
        outputTokens: 31,
        reasoningOutputTokens: 30,
      },
      {
        totalTokens: 25_514,
        inputTokens: 267,
        cachedInputTokens: 25_216,
        cacheReadInputTokens: 25_216,
        cacheWriteInputTokens: 0,
        outputTokens: 31,
        reasoningOutputTokens: 30,
      },
      {
        totalTokens: 25_571,
        inputTokens: 70,
        cachedInputTokens: 25_472,
        cacheReadInputTokens: 25_472,
        cacheWriteInputTokens: 0,
        outputTokens: 29,
        reasoningOutputTokens: 28,
      },
    ]);
    expect(total).toEqual({
      totalTokens: 76_409,
      inputTokens: 23_966,
      cachedInputTokens: 52_352,
      cacheReadInputTokens: 52_352,
      cacheWriteInputTokens: 0,
      outputTokens: 91,
      reasoningOutputTokens: 88,
    });
  });
});
