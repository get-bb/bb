import type { PromptInput } from "@bb/domain";
import { describe, expect, it, vi } from "vitest";
import {
  collectInvokedPromptCommands,
  createTitles,
  shouldGenerateThreadTitle,
} from "./titles.js";

function textInput(text: string): PromptInput {
  return {
    type: "text",
    text,
    mentions: [],
  };
}

function skillInput(name: string, rest = ""): PromptInput {
  const command = `/${name}`;
  return {
    type: "text",
    text: `${command}${rest}`,
    mentions: [
      {
        start: 0,
        end: command.length,
        resource: {
          kind: "command",
          trigger: "/",
          name,
          source: "skill",
          origin: "user",
          label: name,
          argumentHint: null,
        },
      },
    ],
  };
}

describe("thread titles", () => {
  it("does not generate titles for inputs shorter than five words", () => {
    expect(shouldGenerateThreadTitle([textInput("fix")])).toBe(false);
    expect(shouldGenerateThreadTitle([textInput("fix bug")])).toBe(false);
    expect(shouldGenerateThreadTitle([textInput("fix the bug")])).toBe(false);
    expect(shouldGenerateThreadTitle([textInput("fix the login bug")])).toBe(
      false,
    );
  });

  it("counts words across text input parts and ignores attachments", () => {
    const input: PromptInput[] = [
      textInput("fix the flaky"),
      {
        type: "localFile",
        path: "/tmp/error.log",
      },
      textInput("login bug"),
    ];

    expect(shouldGenerateThreadTitle(input)).toBe(true);
  });

  it("generates titles for scripts that do not separate words with spaces", () => {
    expect(
      shouldGenerateThreadTitle([
        textInput(
          "请帮我调查为什么侧边栏的线程行在分叉之后会显示错误的环境标记并且提出一个带有测试的修复方案",
        ),
      ]),
    ).toBe(true);
    expect(
      shouldGenerateThreadTitle([
        textInput(
          "サイドバーのスレッド行がフォーク後に誤った環境バッジを表示する理由を調査してください",
        ),
      ]),
    ).toBe(true);
  });

  it("still skips short unspaced inputs", () => {
    expect(shouldGenerateThreadTitle([textInput("修复这个错误")])).toBe(false);
    expect(shouldGenerateThreadTitle([textInput("バグを直して")])).toBe(false);
  });

  it("generates titles for invoked skills regardless of prompt length", () => {
    expect(shouldGenerateThreadTitle([skillInput("sync-repo")])).toBe(true);
    expect(
      shouldGenerateThreadTitle([skillInput("sync-repo", " then deploy")]),
    ).toBe(true);
  });

  it("collects each invoked command once, in prompt order", () => {
    expect(
      collectInvokedPromptCommands([
        skillInput("sync-repo"),
        textInput("then"),
        skillInput("review-diff"),
        skillInput("sync-repo"),
      ]),
    ).toEqual([
      { name: "sync-repo", trigger: "/" },
      { name: "review-diff", trigger: "/" },
    ]);
  });

  it("asks nobody when the message needs no title", async () => {
    const complete = vi.fn();
    const titles = createTitles(() => ({ complete }));
    for (const [text, reason] of [
      ["", "no-text"],
      ["fix bug", "too-short"],
    ] as const)
      expect(
        await titles.suggest({ threadId: "thr_1", input: [textInput(text)] }),
      ).toMatchObject({ ok: false, reason });
    expect(complete).not.toHaveBeenCalled();
  });

  it("says so when AI services are off", async () => {
    expect(
      await createTitles(() => undefined).suggest({
        threadId: "thr_1",
        input: [textInput("fix the flaky login bug")],
      }),
    ).toMatchObject({ ok: false, reason: "off" });
  });

  it("asks for a new title of a thread that a short message started", async () => {
    const complete = vi.fn(async (_input: { prompt: string }) => ({
      ok: true as const,
      text: " Fix the login bug ",
      service: { pluginId: "ai", serviceId: "ai", displayName: "AI" },
      durationMs: 1,
    }));
    const suggested = await createTitles(() => ({ complete })).suggest({
      threadId: "thr_1",
      input: [textInput("fix bug")],
      later: {
        currentTitle: "Bug",
        followUps: [[textInput("the one on the login page")], [textInput(" ")]],
        agentReplies: ["Found it"],
      },
    });
    expect(suggested).toEqual({ ok: true, title: "Fix the login bug" });
    const { prompt } = complete.mock.calls[0]![0];
    expect(prompt).toContain("Task:\nfix bug");
    expect(prompt).toContain("\n- the one on the login page\n");
    expect(prompt).toContain("\n- Found it\n");
    expect(prompt).toContain('currently titled "Bug"');
  });
});
