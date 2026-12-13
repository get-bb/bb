import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPLETED_TURN_DISPLAY,
  THREAD_CONTEXT_CLEAR_OPERATION,
  THREAD_PROVIDER_SWITCH_OPERATION,
  type PromptInput,
} from "@bb/domain";
import { buildProviderSwitchSeed } from "../../../src/services/threads/thread-provider-switch.js";
import {
  appendRows,
  withTestThread,
  type RowSpec,
  type TestThread,
} from "../../helpers/timeline-cache-fixture.js";

function turn(index: number, userText: string, reply: string): RowSpec[] {
  const turnId = `turn-${index}`;
  const requestId = `creq_${"abcdefghijkmnpqrstuvwxyz"[index]!.padStart(10, "a")}`;
  return [
    {
      type: "client/turn/requested",
      data: {
        direction: "outbound",
        requestId,
        source: "tell",
        initiator: "user",
        senderThreadId: null,
        input: [{ type: "text", text: userText }],
        target: { kind: "new-turn" },
        request: { method: "turn/start", params: {} },
        execution: {
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "full",
          source: "client/turn/requested",
          serviceTier: "default",
        },
      },
    },
    { type: "turn/started", turnId, data: {} },
    {
      type: "turn/input/accepted",
      turnId,
      data: { clientRequestId: requestId },
    },
    {
      type: "item/completed",
      turnId,
      itemId: `message-${turnId}`,
      itemKind: "agentMessage",
      data: {
        item: { id: `message-${turnId}`, type: "agentMessage", text: reply },
      },
    },
    { type: "turn/completed", turnId, data: { status: "completed" } },
  ];
}

function operation(name: string, metadata?: Record<string, string>): RowSpec {
  return {
    type: "system/operation",
    data: {
      operation: name,
      operationId: `op-${name}`,
      status: "completed",
      message: name,
      ...(metadata ? { metadata } : {}),
    },
  };
}

function providerSwitch(from: string, to: string): RowSpec {
  return operation(THREAD_PROVIDER_SWITCH_OPERATION, {
    fromProviderId: from.toLowerCase(),
    fromProviderName: from,
    toProviderId: to.toLowerCase(),
    toProviderName: to,
    model: "model",
  });
}

function seedText(testThread: TestThread): string | null {
  const seed = buildProviderSwitchSeed(
    testThread.db,
    testThread.thread,
    DEFAULT_COMPLETED_TURN_DISPLAY,
  );
  if (seed === null) return null;
  expect(seed).toHaveLength(1);
  const [item] = seed as [PromptInput];
  expect(item).toMatchObject({ type: "text", visibility: "agent-only" });
  return item.type === "text" ? item.text : null;
}

describe("provider switch seed", () => {
  it("hands the new provider the conversation since the last clear, labelled by the agent that wrote each reply", () => {
    withTestThread((testThread) => {
      appendRows(testThread, [
        ...turn(0, "Forgotten task", "Forgotten reply"),
        operation(THREAD_CONTEXT_CLEAR_OPERATION),
        ...turn(1, "Remember ALBATROSS", "Noted ALBATROSS"),
        providerSwitch("Claude", "Codex"),
        ...turn(2, "What was it?", "It was ALBATROSS"),
        providerSwitch("Codex", "Claude"),
      ]);

      const text = seedText(testThread);

      expect(text).toContain("you (Claude, taking over from Codex)");
      expect(text).not.toContain("Forgotten");
      const order = [
        "[User, seq",
        "Remember ALBATROSS",
        "[Claude, seq",
        "Noted ALBATROSS",
        "--- switched from Claude to Codex ---",
        "What was it?",
        "[Codex, seq",
        "It was ALBATROSS",
      ].map((needle) => text!.indexOf(needle));
      expect(order.every((index) => index >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    });
  });

  it("is absent once the new provider has started a turn, and after a later clear", () => {
    withTestThread((testThread) => {
      appendRows(testThread, [
        ...turn(0, "Remember ALBATROSS", "Noted"),
        providerSwitch("Claude", "Codex"),
      ]);
      expect(seedText(testThread)).not.toBeNull();

      appendRows(testThread, turn(1, "Next", "Reply"));
      expect(seedText(testThread)).toBeNull();

      appendRows(testThread, [
        providerSwitch("Codex", "Claude"),
        operation(THREAD_CONTEXT_CLEAR_OPERATION),
      ]);
      expect(seedText(testThread)).toBeNull();
    });
  });

  it("keeps the original task and the newest messages when the history is over budget", () => {
    withTestThread((testThread) => {
      const filler = "x".repeat(5_000);
      appendRows(testThread, [
        ...turn(0, "ORIGINAL TASK", filler),
        ...Array.from({ length: 20 }, (_, index) =>
          turn(index + 1, `middle ${index} ${filler}`, filler),
        ).flat(),
        ...turn(21, "NEWEST QUESTION", "newest reply"),
        providerSwitch("Claude", "Codex"),
      ]);

      const text = seedText(testThread)!;

      expect(text).toContain("ORIGINAL TASK");
      expect(text).toContain("NEWEST QUESTION");
      expect(text).toMatch(/\[… \d+ messages left out …\]/);
      expect(text).not.toContain("middle 0 ");
      expect(text.length).toBeLessThan(70_000);
    });
  });
});
