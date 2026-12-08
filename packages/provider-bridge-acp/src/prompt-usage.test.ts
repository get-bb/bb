import { describe, expect, it } from "vitest";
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
      breakdownFromPromptUsage(
        {
          inputTokens: 10019,
          outputTokens: 24,
          cachedReadTokens: 0,
          cachedWriteTokens: 0,
          thoughtTokens: 22,
          totalTokens: 10043,
        },
        "beside",
      ),
    ).toEqual({
      totalTokens: 10043,
      inputTokens: 10019,
      cachedInputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 24,
      reasoningOutputTokens: 22,
    });
    const cacheHit = {
      inputTokens: 2147,
      outputTokens: 7,
      cachedReadTokens: 10025,
      cachedWriteTokens: 0,
      thoughtTokens: 5,
      totalTokens: 12179,
    };
    const expected = {
      totalTokens: 12179,
      inputTokens: 2147,
      cachedInputTokens: 10025,
      cacheReadInputTokens: 10025,
      cacheWriteInputTokens: 0,
      outputTokens: 7,
      reasoningOutputTokens: 5,
    };
    expect(breakdownFromPromptUsage(cacheHit, "beside")).toEqual(expected);
    expect(breakdownFromPromptUsage(cacheHit)).toEqual(expected);
  });

  it("adds cache and thoughts back for Antigravity 1.4.5, whose total leaves cache out", () => {
    const usage = {
      inputTokens: 42,
      outputTokens: 3,
      totalTokens: 54,
      cachedReadTokens: 24,
      cachedWriteTokens: 0,
      thoughtTokens: 9,
    };
    expect(breakdownFromPromptUsage(usage, "beside")).toEqual({
      totalTokens: 78,
      inputTokens: 42,
      cachedInputTokens: 24,
      cacheReadInputTokens: 24,
      cacheWriteInputTokens: 0,
      outputTokens: 12,
      reasoningOutputTokens: 9,
    });
    expect(breakdownFromPromptUsage(usage)).toMatchObject({ inputTokens: 18 });
  });

  it("does not count thoughts twice when cache equals thoughts and output holds them", () => {
    expect(
      breakdownFromPromptUsage(
        {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 125,
          cachedReadTokens: 5,
          thoughtTokens: 5,
        },
        "beside",
      ),
    ).toMatchObject({ totalTokens: 125, outputTokens: 20 });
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
    expect(first.usage).toMatchObject({
      last: { inputTokens: 100 },
      total: { inputTokens: 100 },
    });
    const second = nextPromptTokenUsage(first.state, usage(30, 5));
    expect(second.usage).toMatchObject({
      last: { inputTokens: 30, outputTokens: 5, totalTokens: 35 },
      total: { inputTokens: 130, outputTokens: 15, totalTokens: 145 },
    });
    expect(second.state.reportsSessionTotals).toBe(false);
    expect(first.state.total.inputTokens).toBe(100);
  });

  it("keeps per-turn reports that grow with history as per turn", () => {
    const first = nextPromptTokenUsage(null, usage(10019, 24), "beside");
    const second = nextPromptTokenUsage(
      first.state,
      usage(12074, 20),
      "beside",
    );
    expect(second.usage?.total).toMatchObject({
      inputTokens: 22093,
      outputTokens: 44,
    });
  });

  it("treats a report equal to the running total as a session total", () => {
    const first = nextPromptTokenUsage(null, usage(100, 10));
    const repeat = nextPromptTokenUsage(first.state, usage(100, 10));
    expect(repeat.usage).toBeUndefined();
    expect(repeat.state).toEqual({
      total: first.state.total,
      reportsSessionTotals: true,
    });

    const grown = nextPromptTokenUsage(repeat.state, usage(250, 20));
    expect(grown.usage).toMatchObject({
      last: { inputTokens: 150, outputTokens: 10, totalTokens: 160 },
      total: { inputTokens: 250, outputTokens: 20, totalTokens: 270 },
    });
    expect(grown.state.reportsSessionTotals).toBe(true);
  });

  it("goes back to per turn when a report falls below the session total", () => {
    const first = nextPromptTokenUsage(null, usage(100, 10));
    const repeat = nextPromptTokenUsage(first.state, usage(100, 10));
    const smaller = nextPromptTokenUsage(repeat.state, usage(40, 4));
    expect(smaller.usage).toMatchObject({
      last: { inputTokens: 40, outputTokens: 4 },
      total: { inputTokens: 140, outputTokens: 14 },
    });
    expect(smaller.state.reportsSessionTotals).toBe(false);
  });
});
