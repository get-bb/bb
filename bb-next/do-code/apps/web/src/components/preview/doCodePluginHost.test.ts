import { describe, expect, it, vi } from "vite-plus/test";

import { answerDoCodeHost, isOpenableLink, type DoCodeHostActions } from "./doCodePluginHost";

const actions = () => ({
  openThread: vi.fn<DoCodeHostActions["openThread"]>(),
  openLink: vi.fn<DoCodeHostActions["openLink"]>(),
  threads: vi.fn<DoCodeHostActions["threads"]>(() => [
    { id: "t1", title: "One", status: "idle" as const, updatedAt: "2026-10-23T10:00:00.000Z" },
  ]),
  refreshBadge: vi.fn<DoCodeHostActions["refreshBadge"]>(),
  reply: vi.fn<DoCodeHostActions["reply"]>(async () => {}),
});

describe("bb.host, as the app answers it", () => {
  it("opens a thread, at a message where one is named", () => {
    const app = actions();
    expect(answerDoCodeHost("thread.open", { threadId: "t1" }, app)).toEqual({
      ok: true,
      value: { ok: true },
    });
    expect(app.openThread).toHaveBeenLastCalledWith("t1", null);
    answerDoCodeHost("thread.open", { threadId: "t1", messageId: "m9" }, app);
    expect(app.openThread).toHaveBeenLastCalledWith("t1", "m9");
  });

  it("refuses to open a thread it is not told", () => {
    const app = actions();
    for (const payload of [null, {}, { threadId: "" }, { threadId: 3 }, { threadId: "t1", messageId: 4 }]) {
      expect(answerDoCodeHost("thread.open", payload, app)).toMatchObject({ ok: false });
    }
    expect(app.openThread).not.toHaveBeenCalled();
  });

  it("opens an https link, and nothing else", () => {
    const app = actions();
    expect(answerDoCodeHost("link.open", { url: "https://github.com/a/b/pull/1" }, app)).toEqual({
      ok: true,
      value: { ok: true },
    });
    expect(app.openLink).toHaveBeenCalledWith("https://github.com/a/b/pull/1");
    for (const url of [
      "http://example.com",
      "javascript:alert(1)",
      "data:text/html,hi",
      "/settings",
      "//evil.example",
      "",
      42,
    ]) {
      expect(answerDoCodeHost("link.open", { url }, app)).toMatchObject({ ok: false });
    }
    expect(app.openLink).toHaveBeenCalledTimes(1);
    expect(isOpenableLink("HTTPS://EXAMPLE.COM")).toBe(true);
  });

  it("lists the threads on screen, and asks the badge again", () => {
    const app = actions();
    expect(answerDoCodeHost("threads.list", null, app)).toEqual({
      ok: true,
      value: [{ id: "t1", title: "One", status: "idle", updatedAt: "2026-10-23T10:00:00.000Z" }],
    });
    expect(answerDoCodeHost("badge.refresh", undefined, app)).toEqual({ ok: true, value: { ok: true } });
    expect(app.refreshBadge).toHaveBeenCalledTimes(1);
  });

  it("sends a message in a thread as the person", async () => {
    const app = actions();
    await expect(
      answerDoCodeHost("thread.reply", { threadId: "t1", text: "Yes, deploy it" }, app),
    ).resolves.toEqual({ ok: true, value: { ok: true } });
    expect(app.reply).toHaveBeenCalledWith("t1", "Yes, deploy it");
    for (const payload of [null, { threadId: "t1" }, { threadId: "", text: "hi" }, { threadId: "t1", text: "  " }]) {
      expect(answerDoCodeHost("thread.reply", payload, app)).toMatchObject({ ok: false });
    }
    app.reply.mockRejectedValueOnce(new Error("You cannot write in that thread"));
    await expect(
      answerDoCodeHost("thread.reply", { threadId: "t2", text: "hi" }, app),
    ).resolves.toEqual({ ok: false, error: "You cannot write in that thread" });
    expect(app.reply).toHaveBeenCalledTimes(2);
  });

  it("refuses any other name", () => {
    expect(answerDoCodeHost("thread.new", { text: "hi" }, actions())).toEqual({
      ok: false,
      error: 'The app does not answer "thread.new"',
    });
  });
});
