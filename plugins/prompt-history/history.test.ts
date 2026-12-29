import type { PromptInput } from "@bb/domain";
import { ThreadWrites, type MessageSent } from "@get-bb/plugin/bb-only/tables";
import { Threads, PromptHistory } from "@get-bb/plugin";
import { fakeService } from "@get-bb/plugin/testing";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { testDatabase } from "@get-bb/plugin/testing/tables";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "./server.js";
import { MAX_ENTRY_BYTES } from "./store.js";
import { entries } from "./table.js";

const text = (value: string): PromptInput => ({
  type: "text",
  text: value,
  mentions: [],
});
const texts = (list: readonly { input: readonly PromptInput[] }[]) =>
  list.map(({ input }) =>
    input
      .map((block) => (block.type === "text" ? block.text : block.type))
      .join(),
  );

async function setup() {
  const database = testDatabase("bb--prompt-history", {
    adopted: ["prompt_history_entries"],
  });
  const writes = fakeService(ThreadWrites);
  const waiting = vi.fn(async (_threadId: string): Promise<object[]> => []);
  const { bb, harness } = createFakePluginHost({
    pluginId: "prompt-history",
  });
  const started = await startPlugin(plugin, {
    bb,
    services: [
      database.service,
      writes,
      fakeService(Threads, { queue: { list: waiting } } as never),
    ],
  });
  cleanups.push(async () => {
    await started.stop();
    database.close();
  });
  let sequence = 0;
  const send = async (
    value: string | PromptInput[],
    more: Partial<MessageSent> = {},
  ) => {
    vi.setSystemTime(Date.now() + 1000);
    await writes.emit("messageSent", {
      threadId: "thr_1",
      projectId: "proj_1",
      parentThreadId: null,
      sequence: ++sequence,
      opening: false,
      initiator: "user",
      input: typeof value === "string" ? [text(value)] : value,
      hostId: null,
      ...more,
    });
    return sequence;
  };
  for (const id of ["thr_1", "thr_2"])
    database.addThread(id, { projectId: "proj_1", hostId: "host_1" });
  database.addThread("thr_far", { projectId: "proj_2" });
  return {
    database,
    people: harness.experimental_people,
    history: started.service(PromptHistory),
    rewind: (from: number, to: number) =>
      writes.emit("rewound", { threadId: "thr_1", from, to }),
    send,
    waiting,
  };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

describe("what it remembers", () => {
  it("keeps what threads started with by project, and the rest by thread", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { history, send } = await setup();
    await send("start one", { opening: true });
    await send("more");
    await send("start two", { opening: true, threadId: "thr_2" });
    await send("elsewhere", {
      opening: true,
      threadId: "thr_far",
      projectId: "proj_2",
    });
    expect(texts(await history.ofProject("proj_1"))).toEqual([
      "start two",
      "start one",
    ]);
    expect(texts(await history.ofThread("thr_1"))).toEqual(["more"]);
    expect(await history.ofThread("thr_missing")).toEqual([]);
    expect(texts((await history.list()).entries)).toEqual([
      "elsewhere",
      "start two",
      "more",
      "start one",
    ]);
  });

  it("gives each person only what they wrote themselves", async () => {
    const { history, people, send } = await setup();
    const ann = people.add("Ann", { proj_1: "editor" });
    await send("mine", { userId: people.owner.id });
    await send("hers", { userId: ann.id });
    const all = async () => texts((await history.list({})).entries);
    expect(await all()).toEqual(["mine"]);
    expect(await people.as(ann, all)).toEqual(["hers"]);
  });

  it("leaves out agents, child threads and hidden context", async () => {
    const { history, send } = await setup();
    await send("from an agent", { initiator: "agent" });
    await send("a child", { opening: true, parentThreadId: "thr_2" });
    await send([]);
    await send([{ ...text("only for the agent"), visibility: "agent-only" }]);
    await send([
      { ...text("hidden"), visibility: "agent-only" },
      text("shown"),
    ]);
    expect(texts((await history.list()).entries)).toEqual(["shown"]);
  });

  it("forgets an edited message and what followed, but not the replacement", async () => {
    const { history, rewind, send } = await setup();
    const first = await send("first");
    const second = await send("second");
    const third = await send("third");
    await rewind(second, third);
    await send("second again");
    expect(first).toBe(1);
    expect(texts(await history.ofThread("thr_1"))).toEqual([
      "second again",
      "first",
    ]);
  });
});

describe("what it shows", () => {
  it("puts waiting messages with the sent ones, and drops repeats", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 10_000 });
    const { history, send, waiting } = await setup();
    await send("same");
    await send("same");
    await send("last");
    waiting.mockResolvedValue([
      { id: "qmsg_1", createdAt: Date.now(), content: [text("waits")] },
      { id: "qmsg_2", createdAt: 1, content: [text("same")] },
    ]);
    const shown = await history.ofThread("thr_1");
    expect(texts(shown)).toEqual(["waits", "last", "same"]);
    expect(shown[0]!.id).toBe("queued-message:qmsg_1");
    expect(await history.ofThread("thr_1", { limit: 1 })).toHaveLength(1);
  });

  it("says which machine or project a file is on", async () => {
    const { history, send, waiting } = await setup();
    const file: PromptInput = { type: "localFile", path: "/tmp/a.txt" };
    const image: PromptInput = {
      type: "localImage",
      path: "attachments/b.png",
    };
    await send([file, image]);
    await send([file], { threadId: "thr_far", projectId: "proj_2" });
    await send([file], {
      threadId: "thr_far",
      projectId: "proj_2",
      hostId: "host_2",
    });
    waiting.mockResolvedValue([
      { id: "qmsg_1", createdAt: 9e15, content: [file, image] },
    ]);
    const here = [
      { ...file, hostId: "host_1" },
      { ...image, sourceProjectId: "proj_1" },
    ];
    expect((await history.ofThread("thr_1")).map(({ input }) => input)).toEqual(
      [here],
    );
    const inputs = (await history.list()).entries.map(({ input }) => input);
    expect(inputs).toHaveLength(3);
    expect(inputs).toEqual(
      expect.arrayContaining([here, [file], [{ ...file, hostId: "host_2" }]]),
    );
  });

  it("hides the start of a deleted thread from its project", async () => {
    const { database, history, send } = await setup();
    await send("start", { opening: true });
    const { threads } = await import("@get-bb/plugin/bb-only/tables");
    database.db.update(threads).set({ deletedAt: 1 }).run();
    expect(await history.ofProject("proj_1")).toEqual([]);
    expect(texts((await history.list()).entries)).toEqual(["start"]);
  });

  it("skips rows that it cannot read or that are too long", async () => {
    const { database, history, send } = await setup();
    await send("good");
    await send("x".repeat(MAX_ENTRY_BYTES));
    const row = {
      projectId: "proj_1",
      threadId: "thr_1",
      scope: "thread" as const,
      createdAt: 1,
    };
    database.db
      .insert(entries)
      .values([
        { ...row, id: "a", sequence: 90, input: "not json" },
        { ...row, id: "b", sequence: 91, input: '[{"type":"other"}]' },
      ])
      .run();
    expect(texts(await history.ofThread("thr_1"))).toEqual(["good"]);
    expect(texts((await history.list()).entries)).toEqual(["good"]);
  });

  it("goes through everything one page at a time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { database, history, send } = await setup();
    for (const value of ["a", "b", "c", "d", "e"]) await send(value);
    database.db.update(entries).set({ createdAt: 7 }).run();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await history.list({ limit: "2", cursor });
      seen.push(...texts(page.entries));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(["e", "d", "c", "b", "a"]);
    await expect(history.list({ cursor: "nope" })).rejects.toThrow(
      "Invalid prompt history cursor",
    );
    await expect(history.list({ limit: 0 })).rejects.toThrow("positive");
  });
});
