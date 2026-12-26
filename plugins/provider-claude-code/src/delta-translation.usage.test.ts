import { describe, expect, it } from "vitest";
import {
  TURN_1,
  createClaudeDeltaHarness,
  loadFixture,
  turnScope,
} from "./delta-test-harness.js";

describe("claude usage and fixture translation (delta path)", () => {
  it.each([
    [{}, {}],
    [{ cache_read_input_tokens: 0 }, { cacheReadInputTokens: 0 }],
    [{ cache_creation_input_tokens: 0 }, { cacheWriteInputTokens: 0 }],
    [{ cache_read_input_tokens: 31 }, { cacheReadInputTokens: 31 }],
    [{ cache_creation_input_tokens: 9 }, { cacheWriteInputTokens: 9 }],
  ])(
    "preserves independently omitted Claude cache counts %j",
    (counts, expected) => {
      const harness = createClaudeDeltaHarness();
      harness.translate(loadFixture("assistant-text.json"));
      const fixture = loadFixture("result-success.json");
      const events = harness.translate({
        ...fixture,
        usage: { input_tokens: 80, output_tokens: 20, ...counts },
        modelUsage: {},
      });
      const event = events.find(
        (event) => event.type === "thread/tokenUsage/updated",
      );
      expect(event).toBeDefined();
      expect(event?.tokenUsage.last).toMatchObject(expected);
      expect(
        Object.keys(event?.tokenUsage.last ?? {})
          .filter(
            (key) =>
              key === "cacheReadInputTokens" || key === "cacheWriteInputTokens",
          )
          .sort(),
      ).toEqual(Object.keys(expected).sort());
    },
  );

  it("reports the prompt cache TTL of the latest cache write across turns", () => {
    const harness = createClaudeDeltaHarness();
    const fixture = loadFixture("result-success.json");
    const turns: [unknown, number | undefined][] = [
      [undefined, undefined],
      [
        { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 9 },
        3_600_000,
      ],
      [
        { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
        3_600_000,
      ],
      [{ ephemeral_5m_input_tokens: 9, ephemeral_1h_input_tokens: 0 }, 300_000],
      ["malformed", 300_000],
    ];

    const reported = turns.map(([cacheCreation]) => {
      harness.translate(loadFixture("assistant-text.json"));
      const event = harness
        .translate({
          ...fixture,
          usage: {
            input_tokens: 80,
            output_tokens: 20,
            cache_creation_input_tokens: 9,
            cache_creation: cacheCreation,
          },
          modelUsage: {},
        })
        .find((event) => event.type === "thread/tokenUsage/updated");
      expect(event?.tokenUsage.last.inputTokens).toBe(80);
      return event?.tokenUsage.promptCacheTtlMs;
    });

    expect(reported).toEqual(turns.map(([, ttl]) => ttl));
  });

  describe("result token totals", () => {
    type Counts = [
      input: number,
      output: number,
      cacheRead: number,
      cacheWrite: number,
    ];
    const breakdown = ([input, output, read, write]: Counts) => ({
      totalTokens: input + output + read + write,
      inputTokens: input,
      outputTokens: output,
      cachedInputTokens: read + write,
      cacheReadInputTokens: read,
      cacheWriteInputTokens: write,
      reasoningOutputTokens: 0,
    });
    const translateResult = (
      harness: ReturnType<typeof createClaudeDeltaHarness>,
      usage: Counts,
      modelUsage: Record<string, Counts>,
    ) => {
      const threadId = "bb-thread-1";
      harness.translate(loadFixture("assistant-text.json"), { threadId });
      const event = harness
        .translate(
          {
            ...loadFixture("result-success.json"),
            usage: {
              input_tokens: usage[0],
              output_tokens: usage[1],
              cache_read_input_tokens: usage[2],
              cache_creation_input_tokens: usage[3],
            },
            modelUsage: Object.fromEntries(
              Object.entries(modelUsage).map(([model, counts]) => [
                model,
                {
                  inputTokens: counts[0],
                  outputTokens: counts[1],
                  cacheReadInputTokens: counts[2],
                  cacheCreationInputTokens: counts[3],
                  contextWindow: 200_000,
                },
              ]),
            ),
          },
          { threadId },
        )
        .find((candidate) => candidate.type === "thread/tokenUsage/updated");
      return {
        last: event?.tokenUsage.last,
        total: event?.tokenUsage.total,
      };
    };

    it("counts the tokens that subagents used on other models", () => {
      const harness = createClaudeDeltaHarness();

      expect(
        translateResult(harness, [4, 140, 59_520, 35_813], {
          "claude-haiku-5-5": [1_235, 33, 0, 962],
          "claude-sonnet-5-5": [4, 140, 59_520, 35_813],
        }),
      ).toEqual({
        last: breakdown([1_239, 173, 59_520, 36_775]),
        total: breakdown([1_239, 173, 59_520, 36_775]),
      });
      expect(
        translateResult(harness, [3, 28, 95_000, 300], {
          "claude-haiku-5-5": [1_235, 33, 0, 962],
          "claude-sonnet-5-5": [7, 168, 154_520, 36_113],
        }),
      ).toEqual({
        last: breakdown([3, 28, 95_000, 300]),
        total: breakdown([1_242, 201, 154_520, 37_075]),
      });
    });

    it("does not charge a resumed session's earlier tokens to its first turn", () => {
      const harness = createClaudeDeltaHarness();
      harness.translator.resumeTokenUsage("bb-thread-1");

      expect(
        translateResult(harness, [5, 50, 900, 40], {
          "claude-sonnet-5-5": [105, 1_050, 9_900, 1_040],
        }),
      ).toEqual({
        last: breakdown([5, 50, 900, 40]),
        total: breakdown([105, 1_050, 9_900, 1_040]),
      });
      expect(
        translateResult(harness, [1, 2, 3, 4], {
          "claude-haiku-5-5": [10, 20, 30, 40],
          "claude-sonnet-5-5": [106, 1_052, 9_903, 1_044],
        }),
      ).toEqual({
        last: breakdown([11, 22, 33, 44]),
        total: breakdown([116, 1_072, 9_933, 1_084]),
      });
    });

    it("keeps waiting for a resumed session's totals after a result without them", () => {
      const harness = createClaudeDeltaHarness();
      harness.translator.resumeTokenUsage("bb-thread-1");
      translateResult(harness, [1, 1, 1, 1], {});

      expect(
        translateResult(harness, [1, 2, 3, 4], {
          "claude-sonnet-5-5": [100, 200, 300, 400],
        }),
      ).toEqual({
        last: breakdown([1, 2, 3, 4]),
        total: breakdown([100, 200, 300, 400]),
      });
    });

    it("adds the turn's usage when a result carries no model counts", () => {
      const harness = createClaudeDeltaHarness();
      translateResult(harness, [1, 2, 3, 4], {
        "claude-sonnet-5-5": [10, 20, 30, 40],
      });

      expect(translateResult(harness, [1, 1, 1, 1], {})).toEqual({
        last: breakdown([1, 1, 1, 1]),
        total: breakdown([11, 21, 31, 41]),
      });
      expect(
        translateResult(harness, [1, 1, 1, 1], {
          "claude-sonnet-5-5": [12, 22, 32, 42],
        }),
      ).toEqual({
        last: breakdown([1, 1, 1, 1]),
        total: breakdown([12, 22, 32, 42]),
      });
    });

    it("adds background work that ended between two turns to the next report", () => {
      const harness = createClaudeDeltaHarness();
      const threadId = "bb-thread-1";
      const model = (counts: Counts) => ({ "claude-sonnet-5-5": counts });
      translateResult(harness, [10, 0, 0, 0], model([10, 0, 0, 0]));

      const suppressed = harness.translate(
        {
          ...loadFixture("result-success.json"),
          origin: { kind: "task-notification" },
          modelUsage: {
            "claude-sonnet-5-5": {
              inputTokens: 12,
              outputTokens: 0,
              cacheReadInputTokens: 0,
              cacheCreationInputTokens: 0,
              contextWindow: 200_000,
            },
          },
        },
        { threadId },
      );
      expect(suppressed).toEqual([]);

      expect(
        translateResult(harness, [1, 0, 0, 0], model([13, 0, 0, 0])),
      ).toEqual({
        last: breakdown([3, 0, 0, 0]),
        total: breakdown([13, 0, 0, 0]),
      });
    });

    it("starts over when Claude's counters restart", () => {
      const harness = createClaudeDeltaHarness();
      translateResult(harness, [10, 20, 30, 40], {
        "claude-sonnet-5-5": [10, 20, 30, 40],
      });

      expect(
        translateResult(harness, [1, 2, 3, 4], {
          "claude-sonnet-5-5": [1, 2, 3, 4],
        }),
      ).toEqual({
        last: breakdown([1, 2, 3, 4]),
        total: breakdown([1, 2, 3, 4]),
      });

      harness.translate(
        { type: "conversation_reset" },
        { threadId: "bb-thread-1" },
      );
      expect(
        translateResult(harness, [5, 5, 5, 5], {
          "claude-haiku-5-5": [2, 2, 2, 2],
          "claude-sonnet-5-5": [5, 5, 5, 5],
        }),
      ).toEqual({
        last: breakdown([7, 7, 7, 7]),
        total: breakdown([7, 7, 7, 7]),
      });
    });
  });

  it("emits context-window usage on a top-level assistant message", () => {
    const harness = createClaudeDeltaHarness();
    const threadId = "bb-thread-1";

    harness.translator.setClaudeModelContextWindowHint(
      threadId,
      "claude-opus-4-7[1m]",
    );
    const events = harness.translate(
      {
        type: "assistant",
        message: {
          type: "message",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 1,
            cache_read_input_tokens: 49_000,
            cache_creation_input_tokens: 999,
            output_tokens: 120,
          },
        },
      },
      { threadId },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 50_000,
          modelContextWindow: 1_000_000,
          estimated: true,
        },
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );
  });

  it("does not use nested assistant usage as the parent context window", () => {
    const harness = createClaudeDeltaHarness();
    const threadId = "bb-thread-1";

    harness.translator.setClaudeModelContextWindowHint(
      threadId,
      "claude-opus-4-7[1m]",
    );
    harness.translate(
      {
        type: "assistant",
        message: {
          type: "message",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 1,
            cache_read_input_tokens: 49_000,
            cache_creation_input_tokens: 999,
            output_tokens: 120,
          },
        },
      },
      { threadId },
    );

    const nestedEvents = harness.translate(
      {
        type: "assistant",
        message: {
          type: "message",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 1,
            cache_read_input_tokens: 4_000,
            cache_creation_input_tokens: 999,
            output_tokens: 20,
          },
        },
      },
      { threadId, parentToolCallId: "parent-tool-1" },
    );
    expect(nestedEvents).not.toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
      }),
    );

    const resultEvents = harness.translate(
      {
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 1,
          cache_read_input_tokens: 49_000,
          cache_creation_input_tokens: 999,
          output_tokens: 120,
        },
        session_id: "session-1",
      },
      { threadId },
    );

    expect(resultEvents).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 50_000,
          modelContextWindow: 1_000_000,
          estimated: true,
        },
      }),
    );
  });

  it("fixture: user-tool-result-generic produces toolCall completed", () => {
    const harness = createClaudeDeltaHarness();
    harness.translate(loadFixture("assistant-text.json"));

    const events = harness.translate(
      loadFixture("user-tool-result-generic.json"),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "toolCall",
          status: "completed",
        }),
      }),
    );
  });

  it("fixture: result-success produces request context usage, token usage, and turn/completed", () => {
    const harness = createClaudeDeltaHarness();
    harness.translate(loadFixture("assistant-text.json"));

    const events = harness.translate(loadFixture("result-success.json"));

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/tokenUsage/updated",
        tokenUsage: expect.objectContaining({
          total: expect.objectContaining({
            inputTokens: 8420,
            outputTokens: 1253,
          }),
          modelContextWindow: 200000,
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 2_723,
          modelContextWindow: 200000,
          estimated: true,
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("uses the latest Claude request context for context-window usage while keeping aggregate token usage", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate({
      type: "assistant",
      message: {
        type: "message",
        role: "assistant",
        content: [],
        usage: {
          input_tokens: 1,
          cache_read_input_tokens: 49_000,
          cache_creation_input_tokens: 999,
          output_tokens: 120,
        },
      },
    });
    harness.translate({
      type: "assistant",
      message: {
        type: "message",
        role: "assistant",
        content: [],
        usage: {
          input_tokens: 1,
          cache_read_input_tokens: 51_908,
          cache_creation_input_tokens: 300,
          output_tokens: 164,
        },
      },
    });

    const events = harness.translate({
      type: "result",
      subtype: "success",
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: "ok",
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: {
        input_tokens: 16,
        cache_read_input_tokens: 704_436,
        cache_creation_input_tokens: 0,
        output_tokens: 2_544,
      },
      modelUsage: {
        "claude-opus-4-7": {
          contextWindow: 1_000_000,
        },
      },
      session_id: "session-1",
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/tokenUsage/updated",
        tokenUsage: expect.objectContaining({
          last: expect.objectContaining({
            totalTokens: 706_996,
            inputTokens: 16,
            cachedInputTokens: 704_436,
            outputTokens: 2_544,
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 52_209,
          modelContextWindow: 1_000_000,
          estimated: true,
        },
      }),
    );
  });

  it("clears the latest Claude request context when a non-assistant event starts the next turn", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate(loadFixture("assistant-text.json"), {
      threadId: "bb-thread-1",
    });
    harness.translate(loadFixture("result-success.json"), {
      threadId: "bb-thread-1",
    });
    harness.translate(
      {
        type: "system",
        subtype: "status",
        status: "compacting",
        session_id: "session-1",
      },
      {
        threadId: "bb-thread-1",
      },
    );

    const events = harness.translate(
      {
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        session_id: "session-1",
      },
      {
        threadId: "bb-thread-1",
      },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: null,
          modelContextWindow: 200000,
          estimated: true,
        },
      }),
    );
  });

  it("falls back to a model-based context window when Claude omits modelUsage.contextWindow", () => {
    const harness = createClaudeDeltaHarness();

    harness.translator.setClaudeModelContextWindowHint(
      "bb-thread-1",
      "claude-opus-4-7[1m]",
    );
    harness.translate(loadFixture("assistant-text.json"), {
      threadId: "bb-thread-1",
    });

    const events = harness.translate(
      {
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        session_id: "session-1",
      },
      {
        threadId: "bb-thread-1",
      },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 2_723,
          modelContextWindow: 1_000_000,
          estimated: true,
        },
      }),
    );
  });

  it("keeps Claude context-window capacity unknown when no model hint exists", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate(loadFixture("assistant-text.json"), {
      threadId: "bb-thread-unknown",
    });

    const events = harness.translate(
      {
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        session_id: "session-1",
      },
      {
        threadId: "bb-thread-unknown",
      },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 2_723,
          modelContextWindow: null,
          estimated: true,
        },
      }),
    );
  });

  it("reuses the last known Claude context window when a later result omits modelUsage.contextWindow", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate(loadFixture("assistant-text.json"), {
      threadId: "bb-thread-1",
    });
    harness.translate(loadFixture("result-success.json"), {
      threadId: "bb-thread-1",
    });

    harness.translate(loadFixture("assistant-text.json"), {
      threadId: "bb-thread-1",
    });

    const events = harness.translate(
      {
        type: "result",
        subtype: "success",
        duration_ms: 1,
        duration_api_ms: 1,
        is_error: false,
        num_turns: 1,
        result: "ok",
        stop_reason: "end_turn",
        total_cost_usd: 0,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        session_id: "session-1",
      },
      {
        threadId: "bb-thread-1",
      },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        contextWindowUsage: {
          usedTokens: 2_723,
          modelContextWindow: 200000,
          estimated: true,
        },
      }),
    );
  });
});
