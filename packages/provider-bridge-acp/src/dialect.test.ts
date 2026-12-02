import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ACP_DIALECT,
  GENERIC_ACP_DIALECT,
  GROK_ACP_DIALECT,
  OMP_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
  compactionOutcomeForEndTurn,
  grokContextUsageFromPromptResult,
  grokContextWindowSizeFromSessionModels,
  registerAcpDialect,
  resolveAcpDialect,
} from "./dialect.js";
import type { AcpToolCallUpdateEvent } from "./wire.js";

describe("resolveAcpDialect", () => {
  it("takes the dialect the registration named", () => {
    expect(
      resolveAcpDialect({ dialectId: "grok", command: "/opt/wrappers/agent" }),
    ).toBe(GROK_ACP_DIALECT);
    expect(resolveAcpDialect({ dialectId: "opencode", command: "node" })).toBe(
      OPENCODE_ACP_DIALECT,
    );
  });

  it("falls back to the launch executable's base name", () => {
    expect(resolveAcpDialect({ command: "grok" })).toBe(GROK_ACP_DIALECT);
    expect(resolveAcpDialect({ command: "/usr/local/bin/grok" })).toBe(
      GROK_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "cursor-agent" })).toBe(
      GENERIC_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/opt/homebrew/bin/omp" })).toBe(
      OMP_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/usr/local/bin/opencode" })).toBe(
      OPENCODE_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/Users/me/.local/bin/agy" })).toBe(
      ANTIGRAVITY_ACP_DIALECT,
    );
  });

  it("is generic for a dialect id it does not ship", () => {
    expect(resolveAcpDialect({ dialectId: "amp", command: "grok" })).toBe(
      GENERIC_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "amp" })).toBe(GENERIC_ACP_DIALECT);
  });
});

describe("registerAcpDialect", () => {
  it("makes a plugin's dialect the one its id resolves to, and lets a later registration replace it", () => {
    const first = { id: "amp-test", toolIdentity: () => ({ name: "first" }) };
    const second = { id: "amp-test", toolIdentity: () => ({ name: "second" }) };

    registerAcpDialect(first);
    expect(resolveAcpDialect({ dialectId: "amp-test", command: "node" })).toBe(
      first,
    );
    expect(resolveAcpDialect({ command: "amp-test" })).toBe(
      GENERIC_ACP_DIALECT,
    );

    registerAcpDialect(second);
    expect(resolveAcpDialect({ dialectId: "amp-test", command: "node" })).toBe(
      second,
    );
  });

  it("refuses an empty id and every id the bridge ships", () => {
    expect(() => registerAcpDialect({ id: " " })).toThrow("non-empty id");
    for (const id of ["acp", "grok", "omp", "opencode", "fx"]) {
      expect(() => registerAcpDialect({ id })).toThrow(
        `ACP dialect id "${id}" is reserved by a built-in dialect.`,
      );
    }
    expect(resolveAcpDialect({ dialectId: "grok", command: "node" })).toBe(
      GROK_ACP_DIALECT,
    );
  });
});

const toolCall = (fields: Partial<AcpToolCallUpdateEvent>) =>
  ({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    ...fields,
  }) as AcpToolCallUpdateEvent;

describe("omp command results", () => {
  const result = (fields: Partial<AcpToolCallUpdateEvent>) =>
    OMP_ACP_DIALECT.commandResult?.(
      toolCall({
        kind: "execute",
        status: "completed",
        rawInput: { command: "command" },
        ...fields,
      }),
    );

  it("preserves omp's reported non-zero exit code", () => {
    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [
            {
              type: "text",
              text: "bad\n\nWall time: 0.50 seconds\n\nCommand exited with code 7",
            },
          ],
          details: { exitCode: 7, wallTimeMs: 500 },
        },
      }),
    ).toEqual({ exitCode: 7, output: "bad" });
  });

  it("does not remove suffix text that its structured details do not prove", () => {
    const output =
      "literal\n\nWall time: 1.24 seconds\n\nCommand exited with code 8";
    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [{ type: "text", text: output }],
          details: { exitCode: 7, wallTimeMs: 1_250 },
        },
      }),
    ).toEqual({ exitCode: 7, output });
  });

  it("does not infer zero for a timeout or signal", () => {
    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [
            {
              type: "text",
              text: "partial\n\nWall time: 1.00 seconds\n\n[Command timed out after 1 seconds]",
            },
          ],
          details: { timedOut: true, wallTimeMs: 1_000 },
        },
      }),
    ).toEqual({
      output:
        "partial\n\nWall time: 1.00 seconds\n\n[Command timed out after 1 seconds]",
    });

    expect(
      result({
        rawOutput: {
          content: [
            { type: "text", text: "killed\n\nWall time: 0.25 seconds" },
          ],
          details: { signal: "SIGTERM", wallTimeMs: 250 },
        },
      }),
    ).toEqual({ output: "killed" });
  });

  it.each<Partial<AcpToolCallUpdateEvent>>([
    {
      kind: "other",
      rawOutput: {
        content: [{ type: "text", text: "hello\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
      },
    },
    {
      rawInput: { cells: [{ code: "1 + 1" }] },
      rawOutput: {
        content: [{ type: "text", text: "2\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
      },
    },
    {
      rawOutput: {
        content: [{ type: "text", text: "hello" }],
        details: { timeoutSeconds: 10 },
      },
    },
    {
      rawOutput: {
        content: [{ type: "text", text: "hello\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
        exit_code: 9,
      },
    },
  ])(
    "leaves a result without the foreground Bash proof to generic ACP",
    (fields) => {
      expect(result(fields)).toBeUndefined();
    },
  );
});

describe("OpenCode command results", () => {
  const normalize = (rawOutput: unknown) => {
    const event = toolCall({ rawOutput });
    return OPENCODE_ACP_DIALECT.normalizeCommandEvent?.(event, event).rawOutput;
  };

  it("normalizes the recorded output and metadata envelope", () => {
    expect(
      normalize({
        output: "ok\n",
        metadata: { exit: 0, output: "ok\n", truncated: false },
      }),
    ).toEqual({
      output: "ok\n",
      metadata: { exit: 0, output: "ok\n", truncated: false },
      stdout: "ok\n",
      exitCode: 0,
    });
  });

  it("falls back to metadata.output when top-level output is not text", () => {
    expect(
      normalize({
        output: [{ type: "text", text: "structured" }],
        metadata: { exit: 17, output: "failed\n", truncated: false },
      }),
    ).toEqual({
      output: [{ type: "text", text: "structured" }],
      metadata: { exit: 17, output: "failed\n", truncated: false },
      stdout: "failed\n",
      exitCode: 17,
    });
  });

  it("does not replace shared ACP result shapes", () => {
    const rawOutput = {
      exit_code: 7,
      stdout: "stdout\n",
      stderr: "stderr\n",
      output_for_prompt: "prompt output\n",
      output: "OpenCode output\n",
      metadata: { exit: 0, output: "OpenCode metadata output\n" },
    };
    expect(normalize(rawOutput)).toEqual(rawOutput);
  });
});

describe("grok sub-agents", () => {
  it("leaves every other grok tool to the shared classifier", () => {
    expect(
      GROK_ACP_DIALECT.classifyToolCall?.(
        toolCall({
          title: "run_terminal_command",
          _meta: { "x.ai/tool": { name: "run_terminal_command" } },
        }),
      ),
    ).toBeUndefined();
  });
});

describe("grok model support", () => {
  const support = (models: unknown) =>
    GROK_ACP_DIALECT.modelSupportFromSessionModels?.(models);

  it("reads every model's reasoning ladder and speed option from session/new", () => {
    const byModel = support({
      currentModelId: "grok-4.7",
      availableModels: [
        { modelId: "default", name: "Auto", _meta: { totalContextTokens: 1 } },
        {
          modelId: "grok-4.7",
          _meta: {
            supportsReasoningEffort: true,
            reasoningEfforts: [
              { id: "low", value: "low", label: "Low", default: false },
              { id: "high", value: "high", label: "High", default: true },
              { id: "xhigh", value: "xhigh", label: "Extra High" },
            ],
            reasoningEffort: "high",
            modelOptions: [
              {
                id: "fast",
                kind: "boolean",
                values: [{ value: "false" }, { value: "true" }],
              },
            ],
          },
        },
        {
          modelId: "claude-opus-5-5",
          _meta: {
            supportsReasoningEffort: true,
            reasoningEfforts: [
              { value: "medium", label: "Medium", default: true },
              { value: "max", label: "Max" },
            ],
          },
        },
        { modelId: "no-meta" },
      ],
    });
    expect(byModel?.get("default")).toEqual({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [],
      defaultReasoningEffort: "medium",
      supportedServiceTiers: [],
    });
    expect(byModel?.get("grok-4.7")).toEqual({
      reasoningDiscovery: "known",
      supportedReasoningEfforts: [
        { reasoningEffort: "low", label: "Low", description: "Low" },
        { reasoningEffort: "high", label: "High", description: "High" },
        {
          reasoningEffort: "xhigh",
          label: "Extra High",
          description: "Extra High",
        },
      ],
      defaultReasoningEffort: "high",
      supportedServiceTiers: [{ id: "fast" }],
    });
    expect(byModel?.get("claude-opus-5-5")).toMatchObject({
      defaultReasoningEffort: "medium",
      supportedServiceTiers: [],
    });
    expect(byModel?.has("no-meta")).toBe(false);
  });

  it("knows nothing from a models block it cannot read", () => {
    expect(support(undefined)?.size).toBe(0);
    expect(support({ availableModels: "nope" })?.size).toBe(0);
  });
});

describe("grok dialect", () => {
  const identity = (meta: unknown) =>
    GROK_ACP_DIALECT.toolIdentity?.({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      _meta: meta,
    } as Parameters<NonNullable<typeof GROK_ACP_DIALECT.toolIdentity>>[0]);

  it("reads the tool name and kind from x.ai/tool", () => {
    expect(
      identity({
        "x.ai/tool": {
          version: 1,
          name: "run_terminal_command",
          kind: "execute",
          namespace: "grok_build",
        },
      }),
    ).toEqual({ name: "run_terminal_command", kind: "execute" });
  });

  it("reads Grok Build's own web and tool-search kinds as ACP kinds", () => {
    expect(
      identity({ "x.ai/tool": { name: "web_fetch", kind: "web_fetch" } }),
    ).toEqual({ name: "web_fetch", kind: "fetch" });
    expect(
      identity({ "x.ai/tool": { name: "web_search", kind: "web_search" } }),
    ).toEqual({ name: "web_search", kind: "search" });
  });

  it("ignores a kind outside the ACP vocabulary and a missing _meta", () => {
    expect(
      identity({ "x.ai/tool": { name: "deploy_thing", kind: "deploy" } }),
    ).toEqual({ name: "deploy_thing" });
    expect(identity(undefined)).toBeUndefined();
    expect(identity({ "other.vendor/tool": { name: "x" } })).toBeUndefined();
  });
});

describe("grok session context _meta", () => {
  it("reads the current model's advertised window size", () => {
    expect(
      grokContextWindowSizeFromSessionModels({
        currentModelId: "grok-4.6",
        availableModels: [
          {
            modelId: "grok-4.6",
            name: "Grok 4.6",
            _meta: { totalContextTokens: 500_000 },
          },
          {
            modelId: "grok-4.5",
            name: "Grok 4.5",
            _meta: { totalContextTokens: 256_000 },
          },
        ],
      }),
    ).toBe(500_000);
  });

  it("skips a model without a window and ignores empty catalogs", () => {
    expect(
      grokContextWindowSizeFromSessionModels({
        currentModelId: "grok-4.6",
        availableModels: [
          { modelId: "grok-4.6", name: "Grok 4.6" },
          {
            modelId: "grok-4.5",
            name: "Grok 4.5",
            _meta: { totalContextTokens: 256_000 },
          },
        ],
      }),
    ).toBe(256_000);
    expect(grokContextWindowSizeFromSessionModels(undefined)).toBeUndefined();
    expect(
      grokContextWindowSizeFromSessionModels({ availableModels: [] }),
    ).toBeUndefined();
  });

  it("prefers prompt usage inputTokens for the occupied window", () => {
    expect(
      grokContextUsageFromPromptResult({
        stopReason: "end_turn",
        _meta: {
          totalTokens: 17_538,
          inputTokens: 17_504,
          usage: { inputTokens: 17_504, totalTokens: 17_531 },
        },
      }),
    ).toEqual({ used: 17_504 });
    expect(
      grokContextUsageFromPromptResult({
        stopReason: "end_turn",
        _meta: { totalTokens: 12 },
      }),
    ).toEqual({ used: 12 });
    expect(
      grokContextUsageFromPromptResult({ stopReason: "end_turn" }),
    ).toBeUndefined();
  });
});

describe("ANTIGRAVITY_ACP_DIALECT.classifyReplyFailure", () => {
  const nowMs = 1_700_000_000_000;
  const warning = "\u26a0";

  it.each([
    [
      `\n${warning} Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h6m59s.\n`,
      true,
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h6m59s.",
      ((3 * 60 + 6) * 60 + 59) * 1_000,
    ],
    [
      `Re-running the failed job now.\n${warning} Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h4m54s.\n`,
      false,
      "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h4m54s.",
      ((3 * 60 + 4) * 60 + 54) * 1_000,
    ],
    [
      `${warning}\ufe0f Individual quota reached. Resets in 45m.`,
      false,
      "Individual quota reached. Resets in 45m.",
      45 * 60_000,
    ],
    [
      "Individual quota reached. Resets in 3h.",
      true,
      "Individual quota reached. Resets in 3h.",
      3 * 3_600_000,
    ],
    [
      "Individual quota reached for gemini-2.5-pro. Resets in 3h20m",
      true,
      "Individual quota reached for gemini-2.5-pro. Resets in 3h20m",
      (3 * 60 + 20) * 60_000,
    ],
    [
      "Individual quota reached \u2014 Resets in 2h 15m 30s",
      true,
      "Individual quota reached \u2014 Resets in 2h 15m 30s",
      ((2 * 60 + 15) * 60 + 30) * 1_000,
    ],
    [
      "Individual quota reached\nResets in 1d 2h",
      true,
      "Individual quota reached\nResets in 1d 2h",
      26 * 3_600_000,
    ],
    [
      "Individual quota reached. Resets in 1.5h.",
      true,
      "Individual quota reached. Resets in 1.5h.",
      1.5 * 3_600_000,
    ],
    [
      "Individual quota reached. Resets in 3 hours, 10 minutes.",
      true,
      "Individual quota reached. Resets in 3 hours, 10 minutes.",
      (3 * 60 + 10) * 60_000,
    ],
  ])("parses %s", (text, standalone, expectedDetail, expectedOffsetMs) => {
    const classified = ANTIGRAVITY_ACP_DIALECT.classifyReplyFailure?.(
      { text, standalone },
      nowMs,
    );
    expect(classified).toEqual({
      message: "Individual quota reached",
      detail: expectedDetail,
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: null,
      },
      rateLimits: {
        providerId: "antigravity",
        status: "blocked",
        kind: "subscription-window",
        windows: [
          {
            providerKey: "individual_quota",
            label: "Individual quota",
            status: "blocked",
            resetsAtMs: nowMs + expectedOffsetMs,
          },
        ],
        reachedReason: "rate_limit_reached",
        overageStatus: null,
        overageReason: null,
      },
    });
  });

  it("ignores prose, mid-reply quotes, code fences, and non-standalone unprefixed replies", () => {
    for (const reply of [
      { text: "", standalone: true },
      {
        text: "Individual quota reached means your quota is used up.",
        standalone: true,
      },
      {
        text: `agy prints ${warning} Individual quota reached. Resets in 3h.`,
        standalone: true,
      },
      {
        text: `${warning} Individual quota reached. Resets in 3h.\nThat was the notice agy printed yesterday.\n`,
        standalone: true,
      },
      {
        text: `> ${warning} Individual quota reached. Resets in 3h.`,
        standalone: true,
      },
      {
        text: `\`\`\`text\n${warning} Individual quota reached. Resets in 3h.\n\`\`\``,
        standalone: true,
      },
      {
        text: "Individual quota reached. Resets in 3h.\n\nHere is what to do next.",
        standalone: true,
      },
      {
        text: "Individual quota reached. Resets in 3h.",
        standalone: false,
      },
    ]) {
      expect(
        ANTIGRAVITY_ACP_DIALECT.classifyReplyFailure?.(reply, nowMs),
      ).toBeUndefined();
    }
  });

  it("fails Antigravity compaction when agy answers /compact with the quota notice", () => {
    const notice = `\n${warning} Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h6m59s.\n`;
    expect(
      compactionOutcomeForEndTurn(ANTIGRAVITY_ACP_DIALECT, notice),
    ).toEqual({
      status: "failed",
      error:
        "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h6m59s.",
    });
    expect(
      compactionOutcomeForEndTurn(
        ANTIGRAVITY_ACP_DIALECT,
        "Compacted the conversation summary.",
      ),
    ).toEqual({ status: "completed" });
  });
});
