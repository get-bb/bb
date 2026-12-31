import { describe, expect, it, vi } from "vitest";
import { Interactions, People, Storage, Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import {
  createFakePluginHost,
  startPlugin,
  type FakePluginHost,
} from "@get-bb/plugin/bb-only/testing";
import { makeThreadResponse } from "@get-bb/plugin/testing";
import { registerAsyncQuestions } from "./async-questions.js";
import { CODEX_ASYNC_QUESTION_RENDERER_ID } from "./async-question-form.js";

const THREAD_ID = "thr_async";

function questionRow(seq: number, title = "Choose a, b, or c.") {
  return {
    id: `event-${seq}`,
    threadId: THREAD_ID,
    seq,
    createdAt: seq,
    scope: { kind: "thread" },
    type: "thread/extensionState/updated",
    data: {
      kind: "provider-codex/async-question",
      payload: {
        itemId: `call-${seq}`,
        questions: [{ title, options: ["a", "b", "c"] }],
      },
    },
  };
}

async function createHost(
  rows: ReturnType<typeof questionRow>[],
): Promise<FakePluginHost> {
  const host = createFakePluginHost({ pluginId: "provider-codex" });
  host.harness.sdk.stub(
    "threads.events.list",
    async (args: { afterSeq: string }) =>
      rows.filter((row) => row.seq > Number(args.afterSeq)),
  );
  host.harness.sdk.stub("threads.send", async () => ({}));
  await startPlugin(
    definePlugin({
      inject: [Interactions, People, Storage, Threads],
      apply: registerAsyncQuestions,
    }),
    { bb: host.bb },
  );
  return host;
}

async function notify(host: FakePluginHost, providerId = "codex") {
  await host.harness.emitThreadEvent("experimental_thread.events", {
    thread: makeThreadResponse({ id: THREAD_ID, providerId }),
    sequence: 10,
  });
}

describe("Codex async questions", () => {
  it("asks once in the thread and sends the answer as a message", async () => {
    const host = await createHost([questionRow(5)]);

    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const pending = host.harness.pendingInteractions[0]!;
    expect(pending).toMatchObject({
      threadId: THREAD_ID,
      rendererId: CODEX_ASYNC_QUESTION_RENDERER_ID,
      presentation: {
        label: { pending: "Asking a question", completed: "Asked a question" },
      },
      payload: {
        questions: [{ title: "Choose a, b, or c.", options: ["a", "b", "c"] }],
      },
    });

    await notify(host);
    host.harness.submitInteraction(pending.id, {
      answers: { "question-1": { selected: ["option-2"] } },
    });

    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.send")).toEqual([
        [
          {
            threadId: THREAD_ID,
            mode: "auto",
            input: [
              {
                type: "text",
                text: "> Choose a, b, or c.\n\nb",
                mentions: [],
              },
            ],
          },
        ],
      ]),
    );
    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.events.list")).toHaveLength(2),
    );
    expect(host.harness.sdk.callsTo("threads.events.list")[1]?.[0]).toEqual(
      expect.objectContaining({ afterSeq: "5" }),
    );
    expect(host.harness.pendingInteractions).toHaveLength(0);
    expect(await pending.describeSubmission?.({ answers: {} })).toEqual({
      title: "Answered",
    });
  });

  it("sends the answer as the person who gave it", async () => {
    const host = await createHost([questionRow(5)]);
    const people = host.harness.experimental_people;
    const senders: (string | undefined)[] = [];
    host.harness.sdk.stub("threads.send", async () => {
      senders.push((await host.bb.internal_DO_NOT_USE_people.me())?.name);
      return {};
    });
    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const { id } = host.harness.pendingInteractions[0]!;
    await people.as(people.add("Sam"), async () =>
      host.harness.submitInteraction(id, {
        answers: { "question-1": { selected: ["option-1"] } },
      }),
    );
    await vi.waitFor(() => expect(senders).toEqual(["Sam"]));
  });

  it("shortens a question title too long for the card heading and keeps the full question (#4264)", async () => {
    const title = `${"Which of these should I pick? ".repeat(8)}Choose a, b, or c.`;
    const host = await createHost([questionRow(5, title)]);

    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    const pending = host.harness.pendingInteractions[0]!;
    expect(pending.title.length).toBeLessThanOrEqual(160);
    expect(pending.title.endsWith("…")).toBe(true);
    expect(title.startsWith(pending.title.slice(0, -1))).toBe(true);
    expect(pending.payload).toEqual({
      questions: [{ title, options: ["a", "b", "c"] }],
    });
  });

  it("opens every question without waiting for earlier answers", async () => {
    const host = await createHost([questionRow(5), questionRow(6)]);

    await notify(host);

    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(2),
    );
  });

  it("does not send anything when the question is dismissed", async () => {
    const host = await createHost([questionRow(5)]);

    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    host.harness.cancelInteraction(host.harness.pendingInteractions[0]!.id);

    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(0),
    );
    expect(host.harness.sdk.callsTo("threads.send")).toEqual([]);
  });

  it("writes the cursor only when a new event row moved it", async () => {
    const rows: ReturnType<typeof questionRow>[] = [];
    const host = await createHost(rows);
    const kvSet = vi.spyOn(host.bb.storage.kv, "set");

    await notify(host);
    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.events.list")).toHaveLength(2),
    );
    expect(kvSet).not.toHaveBeenCalled();

    rows.push(questionRow(7));
    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.pendingInteractions).toHaveLength(1),
    );
    await notify(host);
    await vi.waitFor(() =>
      expect(host.harness.sdk.callsTo("threads.events.list")).toHaveLength(4),
    );
    expect(kvSet.mock.calls).toEqual([["async-question-cursor:thr_async", 7]]);
    expect(host.harness.sdk.callsTo("threads.events.list")[3]?.[0]).toEqual(
      expect.objectContaining({ afterSeq: "7" }),
    );
  });

  it("ignores threads from other providers", async () => {
    const host = await createHost([questionRow(5)]);

    await notify(host, "claude-code");

    expect(host.harness.sdk.callsTo("threads.events.list")).toEqual([]);
  });
});
