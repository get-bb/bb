import { getThread, setAiServiceSelection, threads } from "@bb/db";
import { eq } from "drizzle-orm";
import {
  encodeClientTurnRequestIdNumber,
  threadSchema,
  threadScope,
  turnScope,
  type PromptInput,
  type SystemMessageKind,
  type ThreadTurnInitiator,
  type TurnRequestTarget,
} from "@bb/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedStoredEvent,
  seedThread,
} from "../helpers/seed.js";
import {
  startTestServer,
  withTestHarness as withBaseHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { ThreadTitles } from "@get-bb/plugin/thread-actions";
import { installServiceReader } from "../helpers/service-reader.js";
import { registerFakeAiService } from "../helpers/ai-services.js";
import { storeAttachment } from "../../src/services/projects/attachments.js";

const completeTitle = vi.fn<(prompt: string) => Promise<string>>();

function withTitleService<T>(
  run: (harness: TestAppHarness) => Promise<T>,
): Promise<T> {
  return withBaseHarness({}, (harness) => {
    registerFakeAiService(harness.deps.aiServices, {
      id: "codex",
      pluginId: "provider-codex",
      builtin: true,
      complete: (prompt) => completeTitle(prompt),
    });
    return run(harness);
  });
}

function sentPrompt(): string {
  return completeTitle.mock.calls[0]?.[0] ?? "";
}

interface SeedTurnRequestArgs {
  initiator: ThreadTurnInitiator;
  input: PromptInput[];
  sequence: number;
  systemMessageKind?: SystemMessageKind;
  target: TurnRequestTarget;
  threadId: string;
}

function seedTurnRequest(
  harness: TestAppHarness,
  args: SeedTurnRequestArgs,
): void {
  seedEvent(harness.deps, {
    threadId: args.threadId,
    sequence: args.sequence,
    type: "client/turn/requested",
    scope: threadScope(),
    data: {
      direction: "outbound",
      requestId: encodeClientTurnRequestIdNumber({ value: args.sequence }),
      input: args.input,
      target: args.target,
      execution: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
        source: "client/turn/requested",
      },
      initiator: args.initiator,
      senderThreadId: null,
      ...(args.systemMessageKind === undefined
        ? {}
        : { systemMessageKind: args.systemMessageKind }),
      request: {
        method:
          args.target.kind === "thread-start" ? "thread/start" : "turn/start",
        params: {},
      },
      source: args.target.kind === "thread-start" ? "spawn" : "tell",
    },
  });
}

interface SeedAgentReplyArgs {
  parentToolCallId?: string;
  sequence: number;
  text: string;
  threadId: string;
  turnId: string;
}

function seedAgentReply(
  harness: TestAppHarness,
  args: SeedAgentReplyArgs,
): void {
  const itemId = `item-${args.sequence}`;
  seedStoredEvent(harness.deps, {
    threadId: args.threadId,
    sequence: args.sequence,
    type: "item/completed",
    scope: turnScope(args.turnId),
    itemId,
    itemKind: "agentMessage",
    parentToolCallId: args.parentToolCallId ?? null,
    providerThreadId: "provider-thread",
    data: {
      providerThreadId: "provider-thread",
      item: { type: "agentMessage", id: itemId, text: args.text },
    },
  });
}

function seedTitledThread(harness: TestAppHarness, title: string) {
  const { host } = seedHostSession(harness.deps, { id: "host-title" });
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/title-regeneration-project",
  });
  return seedThread(harness.deps, { projectId: project.id, title });
}

async function regenerate(harness: TestAppHarness, threadId: string) {
  return harness.app.request(`/api/v1/threads/${threadId}/title/regenerate`, {
    method: "POST",
  });
}

it("uses the selected title provider once and keeps an earlier title on failure or opt-out", async () => {
  const server = await startTestServer();
  try {
    const { id } = seedTitledThread(server, "Original");
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "title-only",
      ThreadTitles,
      (c) => c.regenerate(id),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("update");
    const sdk = server.pluginService.getApi("title-only")!.sdk.threads;
    const generate = vi.spyOn(sdk, "experimental_regenerateTitle");
    const completion = vi
      .fn<(prompt: string) => Promise<string>>()
      .mockResolvedValueOnce("Restore task links")
      .mockRejectedValueOnce(Error("Title provider unavailable"));
    const model = registerFakeAiService(server.deps.aiServices, {
      id: "title-test",
      builtin: true,
      complete: completion,
    });
    await expect(
      Reflect.apply(client.regenerate, null, [id, { title: "Override" }]),
    ).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    await expect(client.regenerate(id)).rejects.toMatchObject({ status: 409 });
    expect(completion).not.toHaveBeenCalled();
    seedTurnRequest(server, {
      threadId: id,
      sequence: 1,
      initiator: "user",
      target: { kind: "thread-start" },
      input: [
        {
          type: "text",
          text: "Hidden runner detail",
          mentions: [],
          visibility: "agent-only",
        },
        ...textInput("Repair task links"),
      ],
    });
    const result = await client.regenerate(id);
    expect(result.title).toBe("Restore task links");
    expect(result).toEqual(await sdk.get({ threadId: id }));
    expect(completion).toHaveBeenCalledTimes(1);
    expect(model.completeCalls[0]?.prompt).toContain("Repair task links");
    expect(model.completeCalls[0]?.prompt).not.toContain(
      "Hidden runner detail",
    );
    await expect(client.regenerate(id)).rejects.toMatchObject({ status: 502 });
    expect(getThread(server.db, id)?.title).toBe(result.title);
    setAiServiceSelection(server.db, "thread-title", { mode: "off" });
    await expect(client.regenerate(id)).rejects.toMatchObject({ status: 501 });
    expect(completion).toHaveBeenCalledTimes(2);
    expect(getThread(server.db, id)?.title).toBe(result.title);
    model.dispose();
    await server.pluginService.setEnabled("title-only", false);
    expect(() => client.regenerate(id)).toThrow();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("thread title regeneration", () => {
  beforeEach(() => {
    completeTitle.mockReset();
  });

  it("replaces the title using the task, the user's later messages, and the agent's final replies", async () => {
    completeTitle.mockResolvedValue("排查线程标题生成英文的原因");
    await withTitleService(async (harness) => {
      const thread = seedTitledThread(
        harness,
        "Verify BB cloud Chinese support",
      );
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 1,
        initiator: "user",
        target: { kind: "thread-start" },
        input: [
          {
            type: "text",
            text: "Agent-only setup context",
            mentions: [],
            visibility: "agent-only",
          },
          ...textInput("确认一下bb cloud服务是否支持中文"),
        ],
      });
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 2,
        initiator: "agent",
        target: { kind: "new-turn" },
        input: textInput("Message from another thread"),
      });
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 3,
        initiator: "system",
        systemMessageKind: "child-completed",
        target: { kind: "new-turn" },
        input: textInput("A child thread completed"),
      });
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 4,
        initiator: "user",
        target: { kind: "new-turn" },
        input: textInput(
          "请重点检查线程标题为什么生成英文，并验证怎样才能生成中文标题。",
        ),
      });
      seedAgentReply(harness, {
        threadId: thread.id,
        turnId: "turn-1",
        sequence: 5,
        text: "Checking the title prompt",
      });
      seedAgentReply(harness, {
        threadId: thread.id,
        turnId: "turn-1",
        sequence: 6,
        text: "标题提示把语言规则放在了任务前面",
      });
      seedAgentReply(harness, {
        threadId: thread.id,
        turnId: "turn-2",
        sequence: 7,
        text: "Subagent finding",
        parentToolCallId: "tool-call-1",
      });

      const response = await regenerate(harness, thread.id);

      expect(response.status).toBe(200);
      expect(threadSchema.parse(await readJson(response)).title).toBe(
        "排查线程标题生成英文的原因",
      );
      expect(getThread(harness.db, thread.id)?.title).toBe(
        "排查线程标题生成英文的原因",
      );
      const prompt = sentPrompt();
      expect(prompt).toContain("Task:\n确认一下bb cloud服务是否支持中文");
      expect(prompt).toContain(
        "- 请重点检查线程标题为什么生成英文，并验证怎样才能生成中文标题。",
      );
      expect(prompt).toContain("- 标题提示把语言规则放在了任务前面");
      expect(prompt).toContain(
        'The thread is currently titled "Verify BB cloud Chinese support".',
      );
      expect(prompt).not.toContain("Checking the title prompt");
      expect(prompt).not.toContain("Subagent finding");
      expect(prompt).not.toContain("Agent-only setup context");
      expect(prompt).not.toContain("Message from another thread");
      expect(prompt).not.toContain("A child thread completed");
    });
  });

  it("reads a pasted text task and follow-up", async () => {
    completeTitle.mockResolvedValue("Fix Burn Cursor token counts");
    await withTitleService(async (harness) => {
      const thread = seedTitledThread(harness, "Thread thr_t3hu");
      const pasted = (text: string) =>
        storeAttachment(
          harness.deps.db,
          harness.deps.config.dataDir,
          thread.projectId,
          new File([text], "Pasted text.txt", { type: "text/plain" }),
        );
      const task = await pasted(
        "Fix how the Burn plugin counts Cursor tokens.\n\n## Goal\nMatch the billed usage.",
      );
      const followUp = await pasted("Also check the AI Usage plugin totals.");
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 1,
        initiator: "user",
        target: { kind: "thread-start" },
        input: [{ type: "localFile", path: task.path, name: task.name }],
      });
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 2,
        initiator: "user",
        target: { kind: "new-turn" },
        input: [
          ...textInput("And this:"),
          { type: "localFile", path: followUp.path, name: followUp.name },
        ],
      });

      expect((await regenerate(harness, thread.id)).status).toBe(200);

      const prompt = sentPrompt();
      expect(prompt).toContain(
        "Task:\nFix how the Burn plugin counts Cursor tokens. ## Goal Match the billed usage.",
      );
      expect(prompt).toContain(
        "- And this: Also check the AI Usage plugin totals.",
      );
      expect(getThread(harness.db, thread.id)?.title).toBe(
        "Fix Burn Cursor token counts",
      );
    });
  });

  it("keeps the original task, the latest messages, and the latest replies of a long thread", async () => {
    completeTitle.mockResolvedValue("Ship the release checklist");
    await withTitleService(async (harness) => {
      const thread = seedTitledThread(harness, "Draft the release notes");
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 1,
        initiator: "user",
        target: { kind: "thread-start" },
        input: textInput("Draft the release notes for version two"),
      });
      for (let index = 1; index <= 12; index += 1) {
        seedTurnRequest(harness, {
          threadId: thread.id,
          sequence: index + 1,
          initiator: "user",
          target: { kind: "new-turn" },
          input: textInput(`Follow-up number ${index} for the release`),
        });
      }
      for (let index = 1; index <= 40; index += 1) {
        seedAgentReply(harness, {
          threadId: thread.id,
          turnId: `turn-${index}`,
          sequence: index + 100,
          text: `Reply number ${index} about the release`,
        });
      }

      expect((await regenerate(harness, thread.id)).status).toBe(200);

      const prompt = sentPrompt();
      expect(prompt).toContain(
        "Task:\nDraft the release notes for version two",
      );
      expect(prompt).toContain(
        "- Follow-up number 5 for the release\n- Follow-up number 6",
      );
      expect(prompt).toContain("- Follow-up number 12 for the release");
      expect(prompt).not.toContain("Follow-up number 4 ");
      expect(prompt).toContain(
        "- Reply number 9 about the release\n- Reply number 10",
      );
      expect(prompt).toContain("- Reply number 40 about the release");
      expect(prompt).not.toContain("Reply number 8 ");
    });
  });

  it("leaves the thread untouched when the generated title matches the current one", async () => {
    completeTitle.mockResolvedValue("Investigate the flaky upload test");
    await withTitleService(async (harness) => {
      const thread = seedTitledThread(
        harness,
        "Investigate the flaky upload test",
      );
      harness.db
        .update(threads)
        .set({ updatedAt: 1 })
        .where(eq(threads.id, thread.id))
        .run();
      seedTurnRequest(harness, {
        threadId: thread.id,
        sequence: 1,
        initiator: "user",
        target: { kind: "thread-start" },
        input: textInput("Investigate the flaky upload test in CI"),
      });

      const response = await regenerate(harness, thread.id);

      expect(response.status).toBe(200);
      expect(getThread(harness.db, thread.id)?.updatedAt).toBe(1);
    });
  });

  it.each([
    {
      name: "the title service fails",
      arrange: () => {
        completeTitle.mockRejectedValue(new Error("model overloaded"));
      },
      status: 502,
      message: "model overloaded",
    },
    {
      name: "the title service returns nothing",
      arrange: () => {
        completeTitle.mockResolvedValue("  ");
      },
      status: 502,
      message: "returned an empty",
    },
    {
      name: "thread titles are turned off",
      arrange: (harness: TestAppHarness) => {
        setAiServiceSelection(harness.db, "thread-title", { mode: "off" });
      },
      status: 501,
      message: "Turned off in Settings → AI services",
    },
  ])(
    "keeps the current title and explains why when $name",
    async ({ arrange, status, message }) => {
      await withTitleService(async (harness) => {
        arrange(harness);
        const thread = seedTitledThread(harness, "My chosen title");
        seedTurnRequest(harness, {
          threadId: thread.id,
          sequence: 1,
          initiator: "user",
          target: { kind: "thread-start" },
          input: textInput("Investigate the flaky upload test"),
        });

        const response = await regenerate(harness, thread.id);

        expect(response.status).toBe(status);
        const body = (await readJson(response)) as { message: string };
        expect(body.message).toContain("the current title was kept");
        expect(body.message).toContain(message);
        expect(getThread(harness.db, thread.id)?.title).toBe("My chosen title");
      });
    },
  );

  it("refuses a thread without a task message", async () => {
    await withTitleService(async (harness) => {
      const thread = seedTitledThread(harness, "Empty thread");

      const response = await regenerate(harness, thread.id);

      expect(response.status).toBe(409);
      expect(completeTitle).not.toHaveBeenCalled();
      expect(getThread(harness.db, thread.id)?.title).toBe("Empty thread");
    });
  });
});
