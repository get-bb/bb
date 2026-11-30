import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ACP_DIALECT,
  CURSOR_ACP_DIALECT,
  GENERIC_ACP_DIALECT,
  GROK_ACP_DIALECT,
  OMP_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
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
    expect(resolveAcpDialect({ dialectId: "cursor", command: "node" })).toBe(
      CURSOR_ACP_DIALECT,
    );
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
      CURSOR_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/opt/homebrew/bin/omp" })).toBe(
      OMP_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/usr/local/bin/opencode" })).toBe(
      OPENCODE_ACP_DIALECT,
    );
  });

  it("is generic for a dialect id it does not ship", () => {
    expect(
      resolveAcpDialect({ dialectId: "amp", command: "cursor-agent" }),
    ).toBe(GENERIC_ACP_DIALECT);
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
    for (const id of [
      "acp",
      "antigravity",
      "cursor",
      "grok",
      "omp",
      "opencode",
    ]) {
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

describe("cursor sub-agents", () => {
  it("acknowledges cursor/task and reports the sub-agent it names", () => {
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/task", {
        toolCallId: "call-1",
        description: "Read README first line",
        prompt: "Read the file README.md…",
        subagentType: { custom: { unspecified: {} } },
        model: "default",
        agentId: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
        durationMs: 4764,
      }),
    ).toEqual({
      result: {},
      delegation: {
        toolCallId: "call-1",
        childRef: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
        label: "Read README first line",
        detail: "model default",
      },
    });
  });

  it("still acknowledges a cursor/task it cannot read, and claims nothing else", () => {
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/task", { nope: true }),
    ).toEqual({ result: {} });
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/other", {}),
    ).toBeUndefined();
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

describe("antigravity dialect", () => {
  const NOW_MS = 1_000_000;

  it("is the dialect for the agy command", () => {
    expect(resolveAcpDialect({ command: "/home/me/.local/bin/agy" })).toBe(
      ANTIGRAVITY_ACP_DIALECT,
    );
  });

  it.each([
    ["Resets in 45s.", 45_000],
    ["Resets in 2m.", 120_000],
    ["Resets in 1d2h.", 26 * 3_600_000],
    ["Resets in 3h6m59s.", ((3 * 60 + 6) * 60 + 59) * 1_000],
  ])("reads the reset from %s", (reset, delayMs) => {
    const failure = ANTIGRAVITY_ACP_DIALECT.replyFailure?.(
      `⚠ Individual quota reached. Please upgrade your subscription to increase your limits. ${reset}\n`,
      NOW_MS,
    );

    expect(failure?.rateLimits.windows[0]?.resetsAtMs).toBe(NOW_MS + delayMs);
  });

  it("reports the quota without a reset time when the notice gives none", () => {
    const failure = ANTIGRAVITY_ACP_DIALECT.replyFailure?.(
      "⚠ Individual quota reached.",
      NOW_MS,
    );

    expect(failure?.errorInfo.category).toBe("rate-limit");
    expect(failure?.rateLimits.windows[0]?.resetsAtMs).toBeNull();
  });

  it("ignores replies that do not end with the notice", () => {
    expect(
      ANTIGRAVITY_ACP_DIALECT.replyFailure?.("All tests passed.\n", NOW_MS),
    ).toBeUndefined();
    expect(
      ANTIGRAVITY_ACP_DIALECT.replyFailure?.(
        "agy prints ⚠ Individual quota reached. Resets in 3h.",
        NOW_MS,
      ),
    ).toBeUndefined();
  });
});
