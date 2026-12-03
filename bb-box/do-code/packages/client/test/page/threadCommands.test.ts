// The composer's commands as the page makes them (threadCommands.ts): what each calls on the
// gateway, in what order, with what the page holds of the thread.
import type { ThreadSummary } from "@do-code/protocol";
import { describe, expect, it } from "vitest";
import { createThreadCommands, type ThreadCommandsDeps } from "../../src/page/threadCommands.ts";
import { summaryOf } from "./harness.ts";

const T = "thr_1";
const image = { mimeType: "image/png", data: "iVBORw0KGgo=" };

/** The page as the commands see it, with what each part was asked. */
const page = (
  rows: ThreadSummary[] = [summaryOf({ id: T, model: "echo/echo-1", thinking: "low" })],
) => {
  const held = new Map(rows.map((row) => [row.id, row]));
  const said: string[] = [];
  const calls: { op: string; input: Record<string, unknown>; keepalive: boolean }[] = [];
  let gate: Promise<void> = Promise.resolve();
  const deps: ThreadCommandsDeps = {
    ready: () => gate,
    summary: (threadId) => held.get(threadId),
    put: (summary) => {
      said.push(
        `put ${summary.id} ${summary.facts?.lastUserMessageAt === undefined ? "" : "written"}`,
      );
      held.set(summary.id, summary);
    },
    refresh: async (threadId) => void said.push(`refresh ${threadId}`),
    launching: (threadId, messageId) => void said.push(`launching ${threadId} ${messageId}`),
    attached: async (attachments) => {
      said.push(`attached ${attachments.length}`);
      return { images: [image], sent: async () => void said.push("sent") };
    },
    place: (threadId, what) => {
      said.push(`place ${threadId} ${JSON.stringify(what)}`);
      return { workspaceId: "ws_team" };
    },
    say: (threadId, what, hidden) =>
      void said.push(`say ${threadId} ${JSON.stringify(what)} ${hidden}`),
    call: async (call, options) => {
      calls.push({ ...call, keepalive: options?.keepalive === true });
      said.push(call.op);
      if (call.op === "threads.create")
        held.set(String(call.input.id), summaryOf({ id: String(call.input.id) }));
      return { ok: true };
    },
  };
  return {
    deps,
    said,
    calls,
    hold: (until: Promise<void>) => void (gate = until),
    commands: createThreadCommands(deps),
  };
};
const message = {
  threadId: T,
  messageId: "msg_1",
  text: "hello",
  attachments: [],
  delivery: "auto" as const,
};

describe("a message", () => {
  it("for the thread's own model is one send, kept alive, and then the row is read again", async () => {
    const { commands, said, calls } = page();
    await commands.send({ ...message, model: { model: "echo/echo-1", thinking: "low" } });
    expect(said).toEqual(["threads.send", `refresh ${T}`]);
    expect(calls[0]).toMatchObject({
      op: "threads.send",
      keepalive: true,
      input: { threadId: T, text: "hello", messageId: "msg_1", delivery: "auto" },
    });
    expect(calls[0]!.input.requestId).toEqual(expect.any(String));
  });

  it("for another model configures the thread first", async () => {
    const { commands, said } = page();
    await commands.send({ ...message, delivery: "steer", model: { model: "acme/thinker" } });
    expect(said).toEqual(["threads.configure", "threads.send", `refresh ${T}`]);
  });

  it("takes the pictures uploaded for it, and lets go of them once it is sent", async () => {
    const { commands, said, calls } = page();
    await commands.send({
      ...message,
      attachments: [
        { type: "image", id: "upl_1", name: "a.png", mimeType: "image/png", sizeBytes: 9 },
      ],
    });
    expect(said).toEqual(["attached 1", "threads.send", "sent", `refresh ${T}`]);
    expect(calls[0]!.input.images).toEqual([image]);
  });

  it("of blanks is refused, and nothing is called", async () => {
    const { commands, calls } = page();
    await expect(commands.send({ ...message, text: " " })).rejects.toThrow(
      "A message needs some text.",
    );
    expect(calls).toEqual([]);
  });

  it("not answered when the page goes is sent then, alone and kept alive, under the same request", async () => {
    const { commands, calls, hold } = page();
    let open = () => {};
    hold(new Promise<void>((resolve) => (open = resolve)));
    const sending = commands.send({ ...message, model: { model: "acme/thinker" } });
    commands.flush();
    expect(calls).toEqual([
      {
        op: "threads.send",
        keepalive: true,
        input: expect.objectContaining({ threadId: T, text: "hello", messageId: "msg_1" }),
      },
    ]);
    const flushed = calls[0]!.input.requestId;
    open();
    await sending;
    expect(calls.map((call) => call.op)).toEqual([
      "threads.send",
      "threads.configure",
      "threads.send",
    ]);
    expect(calls[2]!.input.requestId).toBe(flushed);
    // Once answered it is not sent again.
    commands.flush();
    expect(calls).toHaveLength(3);
  });

  it("with attachments is not sent when the page goes: it needs its pictures", async () => {
    const { commands, calls, hold } = page();
    hold(new Promise<void>(() => {}));
    void commands.send({
      ...message,
      attachments: [
        { type: "image", id: "upl_1", name: "a.png", mimeType: "image/png", sizeBytes: 9 },
      ],
    });
    commands.flush();
    expect(calls).toEqual([]);
  });
});

describe("a new thread", () => {
  it("is launched where its tab said, its first message said written before its row says so", async () => {
    const { commands, said, calls } = page([]);
    await commands.launch({
      threadId: "thr_new",
      messageId: "msg_1",
      text: "hi",
      attachments: [],
      model: { model: "echo/echo-1" },
      interactionMode: "plan",
      where: { repository: "acme/app" },
    });
    expect(said).toEqual([
      "launching thr_new msg_1",
      `place thr_new {"messageId":"msg_1"}`,
      "threads.create",
      "threads.send",
      "refresh thr_new",
      "put thr_new written",
    ]);
    expect(calls[0]!.input).toEqual({
      id: "thr_new",
      model: "echo/echo-1",
      requestId: expect.any(String),
      interactionMode: "plan",
      workspaceId: "ws_team",
    });
    expect(calls[1]!.input).toEqual({
      threadId: "thr_new",
      text: "hi",
      messageId: "msg_1",
      where: { repository: "acme/app" },
      requestId: `${String(calls[0]!.input.requestId)}:initial-message`,
      delivery: "auto",
    });
  });

  it("for Implement is made where the command was said to put it", async () => {
    const { commands, said, calls } = page([]);
    await commands.create({
      threadId: "thr_plan",
      model: { model: "echo/echo-1", thinking: "high" },
      interactionMode: "default",
    });
    expect(said).toEqual([`place thr_plan {"command":true}`, "threads.create", "refresh thr_plan"]);
    expect(calls[0]!.input).toMatchObject({
      id: "thr_plan",
      thinking: "high",
      workspaceId: "ws_team",
    });
  });
});

describe("the thread's settings and queue", () => {
  it("are one call each, and then the row is read again", async () => {
    const { commands, said, calls } = page();
    await commands.configure({ threadId: T, model: { model: "acme/thinker", thinking: "high" } });
    await commands.configure({ threadId: T, interactionMode: "plan" });
    await commands.queueEdit({ threadId: T, queuedId: "q", text: "new" });
    await commands.queueReorder({ threadId: T, queuedId: "q", beforeId: null });
    await commands.queueRemove({ threadId: T, queuedId: "q" });
    await commands.queuePromote({ threadId: T, queuedId: "q" });
    await commands.queueResume({ threadId: T });
    expect(said.filter((one) => !one.startsWith("refresh"))).toEqual([
      "threads.configure",
      "threads.configure",
      "threads.queueEdit",
      "threads.queueReorder",
      "threads.queueRemove",
      "threads.queuePromote",
      "threads.queueResume",
    ]);
    expect(said.filter((one) => one.startsWith("refresh"))).toHaveLength(7);
    expect(calls[1]!.input).toEqual({ threadId: T, interactionMode: "plan" });
    await expect(commands.queueEdit({ threadId: T, queuedId: "q", text: "" })).rejects.toThrow(
      "A queued message needs some text.",
    );
  });
});
